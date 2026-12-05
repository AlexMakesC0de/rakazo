import type { InboundSource } from "@rakazo/adapters";
import { postRoutineWatchMessage } from "@rakazo/adapters";
import { botCommitEmail } from "@rakazo/core";
import type { SendUserMessageInput } from "@rakazo/db";
import {
  claimRoutineEventRun,
  noteRoutineRepairsStopped,
  ROUTINE_REPAIR_RUNS_MAX,
  SendClaimLostError,
} from "@rakazo/db";
import type { FailedCiDelivery } from "./github-webhook.js";
import type { InboundTarget, WebhookDeps } from "./webhook-inbound.js";
import { deliverWebhookEvent } from "./webhook-inbound.js";

/** What an inbound delivery reads of each routine it starts. */
export const INBOUND_ROUTINE_SELECT = {
  id: true,
  name: true,
  prompt: true,
  modelProvider: true,
  modelId: true,
  thinkingLevel: true,
  gitEventFilter: true,
  runFirst: true,
} as const;

export type InboundRoutine = {
  id: string;
  name: string;
  prompt: string;
  modelProvider: string | null;
  modelId: string | null;
  thinkingLevel: string | null;
  gitEventFilter: string;
  runFirst: string | null;
};

/** A routine that runs a command first or repairs CI gets its own message and run. */
export function deliveredAlone(routine: Pick<InboundRoutine, "gitEventFilter" | "runFirst">) {
  return Boolean(routine.runFirst) || routine.gitEventFilter === "failed_ci";
}

/**
 * Starts the routines an event matched: the others together in one message, as before, and each
 * that runs first or repairs CI in its own, beside whatever the chat is doing, so a busy chat
 * never turns it into held text with no run. Answers with the first delivery that started a run.
 */
export async function deliverRoutineEvent(
  deps: Pick<WebhookDeps, "events" | "jobs">,
  target: InboundTarget,
  input: {
    prompt: string;
    routines: InboundRoutine[];
    source: InboundSource;
    idempotencyKey?: string;
    eventEnv: Record<string, string>;
    /** Claims a routine's delivery in the transaction that starts its run. */
    claim?: (routine: InboundRoutine) => SendUserMessageInput["claim"];
  },
) {
  const delivered: Array<Awaited<ReturnType<typeof deliverWebhookEvent>>> = [];
  const bundled = input.routines.filter((routine) => !deliveredAlone(routine));
  if (bundled.length > 0)
    delivered.push(
      await deliverWebhookEvent(deps, target, {
        prompt: input.prompt,
        routines: bundled,
        source: input.source,
        ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
      }),
    );
  for (const routine of input.routines.filter(deliveredAlone)) {
    const claim = input.claim?.(routine);
    try {
      delivered.push(
        await deliverWebhookEvent(deps, target, {
          prompt: input.prompt,
          routines: [routine],
          source: input.source,
          ...(input.idempotencyKey === undefined
            ? {}
            : { idempotencyKey: `routine:${routine.id}:${input.idempotencyKey}` }),
          allowParallelRun: true,
          ...(claim ? { claim } : {}),
          own: {
            routineId: routine.id,
            inbound: {
              routineId: routine.id,
              ...(routine.runFirst ? { runFirst: routine.runFirst } : {}),
              eventEnv: input.eventEnv,
            },
          },
        }),
      );
    } catch (error) {
      // Another delivery already owns this repair; the sender gets "ignored", not an error.
      if (!(error instanceof SendClaimLostError)) throw error;
    }
  }
  return (
    delivered.find((sent) => sent.runId) ??
    delivered[0] ?? { ok: true as const, ignored: true as const }
  );
}

export function repairsStoppedNote(pullRequest: number): string {
  return `Repairs for pull request #${pullRequest} stopped after ${ROUTINE_REPAIR_RUNS_MAX} tries. A new commit starts them again.`;
}

/**
 * The repair limits for one failed-CI delivery: a claim per failed-CI routine, and afterwards one
 * note in the chat for each routine the limit stopped.
 */
export function repairLimits(
  deps: Pick<WebhookDeps, "prisma" | "events">,
  target: InboundTarget,
  failed: FailedCiDelivery,
) {
  const pullRequest = failed.pullRequests[0]!;
  const stopped = new Set<string>();
  return {
    claim(routine: InboundRoutine): SendUserMessageInput["claim"] {
      if (routine.gitEventFilter !== "failed_ci") return undefined;
      return async (tx, sent) => {
        const outcome = await claimRoutineEventRun(
          tx,
          {
            spaceId: target.bot.spaceId,
            routineId: routine.id,
            repository: failed.repository,
            pullRequest,
            headSha: failed.headSha,
            rerunNumber: failed.rerunNumber,
            botCommit: failed.headCommitEmail === botCommitEmail(target.bot.id),
          },
          sent.runId,
        );
        if (outcome === "stopped") stopped.add(routine.id);
        return outcome === "started";
      };
    },
    async noteStops() {
      for (const routineId of stopped) {
        const key = { routineId, repository: failed.repository, pullRequest };
        if (!(await noteRoutineRepairsStopped(deps.prisma, key))) continue;
        await postRoutineWatchMessage(deps, {
          spaceId: target.bot.spaceId,
          threadId: target.threadId,
          botId: target.bot.id,
          role: "system",
          text: repairsStoppedNote(pullRequest),
        });
      }
    },
  };
}
