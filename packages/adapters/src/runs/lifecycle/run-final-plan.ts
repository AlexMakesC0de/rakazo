import type { MessageBlock, PlanStep } from "@rakazo/contracts";
import { isBackgroundRunTrigger } from "@rakazo/core";
import { appendEventInTransaction, appendMessageBlock, RunHistoryWriteError } from "@rakazo/db";
import type { RunContext } from "../assembly/run-context.js";
import { isUserProgressClientNonce } from "./user-progress.js";

/** The task list a finished run keeps in the transcript, if any. */
function finalPlan(ctx: RunContext, groupSilentEnd: boolean): PlanStep[] | undefined {
  const { plan } = ctx.state.reply;
  if (!plan?.length || ctx.state.handedOff || groupSilentEnd) return undefined;
  if (isBackgroundRunTrigger(ctx.run.trigger)) return undefined;
  return plan;
}

/**
 * The reply keeps the run's task list under its text, with the marks it ended on, so the box stays
 * in the transcript after the live one goes. A handed-off stage, a silent group member and a
 * background run show none. An empty reply gets none: see attachPlanToMidTurnMessage.
 */
export function withFinalPlan(
  ctx: RunContext,
  blocks: MessageBlock[],
  groupSilentEnd: boolean,
): MessageBlock[] {
  const plan = blocks.length > 0 ? finalPlan(ctx, groupSilentEnd) : undefined;
  return plan ? [...blocks, { kind: "plan", steps: plan }] : blocks;
}

/**
 * A run whose words all went out mid-turn saves no reply, and a message holding only a list would
 * blank the chat's preview and mark it unread with nothing to read. So its last interim message
 * carries the list instead; its update replaces the live list. A run that sent nothing keeps none.
 */
export async function attachPlanToMidTurnMessage(
  ctx: RunContext,
  blocks: readonly MessageBlock[],
  groupSilentEnd: boolean,
): Promise<void> {
  if (blocks.length > 0) return;
  const plan = finalPlan(ctx, groupSilentEnd);
  if (!plan) return;
  const { deps, run, runId, bot, thread } = ctx;
  const sent = await deps.prisma.message.findMany({
    where: { runId, role: "bot" },
    orderBy: { seq: "desc" },
    select: { id: true, blocks: true, clientNonce: true },
  });
  const last = sent.find((message) => isUserProgressClientNonce(message.clientNonce));
  const next = last && appendMessageBlock(last, { kind: "plan", steps: plan });
  if (!last || !next) return;
  let seq: number;
  try {
    seq = await deps.prisma.$transaction(async (tx) => {
      await tx.message.update({ where: { id: last.id }, data: { blocks: next.stored } });
      const event = await appendEventInTransaction(tx, {
        spaceId: run.spaceId,
        threadId: thread.id,
        botId: bot.id,
        type: "thread.message.updated",
        runId,
        lease: { owner: ctx.workerId, fence: ctx.fence },
        payload: { messageId: last.id, role: "bot", blocks: next.blocks },
      });
      return event.seq;
    });
  } catch (error) {
    // A Stop or a newer attempt took the run first: the row stays as it was, and finalizing
    // decides what this attempt still may write.
    if (error instanceof RunHistoryWriteError) return;
    throw error;
  }
  await deps.events.notify(thread.id, seq);
}
