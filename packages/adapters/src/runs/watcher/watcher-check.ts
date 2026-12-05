import type { JobPublisher } from "@rakazo/adapter-kit";
import type { MessageBlock, PlanStep } from "@rakazo/contracts";
import type { WatcherDecision, WatcherPeer } from "@rakazo/core";
import {
  ACTIVE_RUN_STATUSES,
  BACKGROUND_HELPER_TRIGGER,
  decideWatcher,
  nudgeAllowed,
  WATCHER_NUDGE_TRIGGER,
  watcherNudgeText,
  watcherRootLine,
} from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  isUniqueViolation,
  latestTaskListState,
  loadOpenTaskList,
  spaceTakesWork,
  storedMessageBlocks,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { automated } from "../../messaging/automated-messages.prompt.js";
import { PENDING_PURCHASE_STATUSES } from "../../payments/purchase-service.js";
import { isLoopGuardStopText } from "../turn/tool-loop.js";
import { wakeRun } from "../wakeups/wake-run.js";
import { watcherNudgeNonce } from "./watcher-origin.js";

export type WatcherDeps = {
  prisma: PrismaClient;
  jobs: Pick<JobPublisher, "enqueue">;
  events: Pick<ThreadEvents, "notify" | "publishSpaceChange">;
};

export type WatcherOutcome =
  | { status: "nudged"; runId: string }
  | { status: "skipped"; runId?: undefined };

const SKIPPED = { status: "skipped" } as const;
const DAY_MS = 24 * 60 * 60_000;
const ACTIVE = [...ACTIVE_RUN_STATUSES];

const textOf = (row: { id: string; blocks: unknown }) =>
  storedMessageBlocks(row)
    .flatMap((block) => (block.kind === "text" ? [block.text] : []))
    .join("\n");

type Stalled = {
  id: string;
  spaceId: string;
  botId: string;
  threadId: string;
  userId: string;
  status: string;
  trigger: string;
  error: string | null;
  rootMessageId: string | null;
  createdAt: Date;
};

/**
 * The unstick watcher's check of one ended run: read what is known, decide (see decideWatcher),
 * and send at most one nudge. Makes no model call.
 */
export async function checkStalledRun(
  deps: WatcherDeps,
  runId: string,
  now = new Date(),
): Promise<WatcherOutcome> {
  const stalled = await deps.prisma.run.findUnique({
    where: { id: runId },
    select: {
      id: true,
      spaceId: true,
      botId: true,
      threadId: true,
      userId: true,
      status: true,
      trigger: true,
      error: true,
      rootMessageId: true,
      createdAt: true,
    },
  });
  if (
    !stalled?.rootMessageId ||
    (stalled.status !== "completed" && stalled.status !== "failed") ||
    stalled.trigger === BACKGROUND_HELPER_TRIGGER
  )
    return SKIPPED;
  const status = stalled.status as "completed" | "failed";
  const root = stalled.rootMessageId;
  const { prisma } = deps;
  const [bot, rootMessage, newer, busyRun, purchase, list, finalMessage] = await Promise.all([
    prisma.bot.findUnique({ where: { id: stalled.botId }, select: { archivedAt: true } }),
    prisma.message.findUnique({
      where: { id: root },
      select: { id: true, createdAt: true, blocks: true },
    }),
    newerRun(prisma, stalled),
    prisma.run.findFirst({
      where: { botId: stalled.botId, threadId: stalled.threadId, status: { in: ACTIVE } },
      select: { id: true },
    }),
    prisma.purchase.findFirst({
      where: {
        botId: stalled.botId,
        threadId: stalled.threadId,
        status: { in: [...PENDING_PURCHASE_STATUSES] },
      },
      select: { id: true },
    }),
    loadOpenTaskList(prisma, stalled.botId, stalled.threadId),
    prisma.message.findFirst({
      where: { runId: stalled.id, role: "bot" },
      orderBy: { seq: "desc" },
      select: { id: true, blocks: true },
    }),
  ]);
  const steps = list?.steps ?? null;
  const decision = decideWatcher({
    stalled: {
      status,
      error: stalled.error,
      loopGuardStop: finalMessage ? isLoopGuardStopText(textOf(finalMessage).trim()) : false,
    },
    rootCreatedAt: rootMessage?.createdAt ?? null,
    botArchived: !bot || Boolean(bot.archivedAt),
    newerRun: Boolean(newer),
    busy: Boolean(busyRun || purchase),
    steps,
    peers: await loadPeers(
      prisma,
      stalled.spaceId,
      list ? await rootsServed(prisma, stalled, root, list.createdAt) : [root],
      steps,
    ),
    now,
  });
  if (!decision || !rootMessage) return SKIPPED;
  const peerName = decision.peerBotId
    ? (await prisma.bot.findUnique({ where: { id: decision.peerBotId }, select: { name: true } }))
        ?.name
    : undefined;
  const text = automated(
    watcherNudgeText({
      action: decision.action,
      rootLine: watcherRootLine(textOf(rootMessage)),
      step: decision.step?.content,
      peerName,
    }),
  );
  return deliverNudge(deps, { ...stalled, rootMessageId: root }, decision, text, now);
}

/** A newer run of the bot with this root, or in this chat (Deviation 2 in the plan). */
function newerRun(prisma: PrismaClient, stalled: Stalled) {
  return prisma.run.findFirst({
    where: {
      botId: stalled.botId,
      id: { not: stalled.id },
      createdAt: { gt: stalled.createdAt },
      OR: [{ rootMessageId: stalled.rootMessageId }, { threadId: stalled.threadId }],
    },
    select: { id: true },
  });
}

/**
 * Every root the open list has served: a later run carries the list to its own root, while the bot
 * it waits on keeps working under the root it was asked with. The run that started the list began
 * before the list was written, so the roots are counted from that run.
 */
async function rootsServed(
  prisma: PrismaClient,
  stalled: Stalled,
  root: string,
  listCreatedAt: Date,
): Promise<string[]> {
  const where = { botId: stalled.botId, threadId: stalled.threadId };
  const starter = await prisma.run.findFirst({
    where: { ...where, createdAt: { lte: listCreatedAt } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  const runs = await prisma.run.findMany({
    where: {
      ...where,
      createdAt: { gte: starter?.createdAt ?? listCreatedAt },
      rootMessageId: { not: null },
    },
    distinct: ["rootMessageId"],
    select: { rootMessageId: true },
  });
  return [
    ...new Set([root, ...runs.flatMap((run) => (run.rootMessageId ? [run.rootMessageId] : []))]),
  ];
}

async function loadPeers(
  prisma: PrismaClient,
  spaceId: string,
  roots: readonly string[],
  steps: readonly PlanStep[] | null,
): Promise<Map<string, WatcherPeer>> {
  const rootMessageId = { in: [...roots] };
  const ids = new Set(
    (steps ?? []).flatMap((step) => (step.waitingOn?.kind === "bot" ? [step.waitingOn.botId] : [])),
  );
  const peers = new Map<string, WatcherPeer>();
  for (const id of ids) {
    const [bot, latest, active, listState] = await Promise.all([
      prisma.bot.findFirst({ where: { id, spaceId }, select: { archivedAt: true } }),
      prisma.run.findFirst({
        where: { botId: id, rootMessageId },
        orderBy: { createdAt: "desc" },
        select: { status: true },
      }),
      prisma.run.findFirst({
        where: { botId: id, rootMessageId, status: { in: ACTIVE } },
        select: { id: true },
      }),
      latestTaskListState(prisma, id, roots),
    ]);
    peers.set(id, {
      ranForRoot: Boolean(latest),
      activeForRoot: Boolean(active),
      listState,
      latestStatus: latest?.status ?? null,
      archived: !bot || Boolean(bot.archivedAt),
    });
  }
  return peers;
}

async function deliverNudge(
  deps: WatcherDeps,
  stalled: Stalled & { rootMessageId: string },
  decision: WatcherDecision,
  text: string,
  now: Date,
): Promise<WatcherOutcome> {
  const blocks: MessageBlock[] = [{ kind: "meta", text }];
  let committed: { runId: string; seq: number } | null;
  try {
    committed = await deps.prisma.$transaction(async (tx) => {
      // Thread row first, as a send does, so a message that is starting a run is seen below.
      await tx.$queryRaw`SELECT id FROM threads WHERE id = ${stalled.threadId} FOR UPDATE`;
      if (!(await spaceTakesWork(tx, stalled.spaceId))) return null;
      // Two checks for one bot must not both pass the caps.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`watcher:${stalled.botId}`}, 0))`;
      const past = await tx.watcherNudge.findMany({
        where: {
          botId: stalled.botId,
          OR: [
            { rootMessageId: stalled.rootMessageId },
            { createdAt: { gt: new Date(now.getTime() - DAY_MS) } },
          ],
        },
        select: { rootMessageId: true, progressKey: true, createdAt: true },
      });
      if (!nudgeAllowed(past, stalled.rootMessageId, decision.progressKey, now)) return null;
      // A message or a run that started since the facts were read wins.
      const moved = await tx.run.findFirst({
        where: {
          botId: stalled.botId,
          id: { not: stalled.id },
          OR: [
            { createdAt: { gt: stalled.createdAt }, rootMessageId: stalled.rootMessageId },
            { createdAt: { gt: stalled.createdAt }, threadId: stalled.threadId },
            { threadId: stalled.threadId, status: { in: ACTIVE } },
          ],
        },
        select: { id: true },
      });
      if (moved) return null;
      await tx.watcherNudge.create({
        data: {
          spaceId: stalled.spaceId,
          botId: stalled.botId,
          rootMessageId: stalled.rootMessageId,
          stalledRunId: stalled.id,
          action: decision.action,
          progressKey: decision.progressKey,
        },
      });
      const message = await createThreadMessageInTransaction(tx, {
        threadId: stalled.threadId,
        botId: stalled.botId,
        role: "system",
        blocks,
      });
      const task = await tx.task.create({
        data: {
          spaceId: stalled.spaceId,
          botId: stalled.botId,
          threadId: stalled.threadId,
          userId: stalled.userId,
          prompt: text,
          status: "queued",
        },
      });
      const run = await tx.run.create({
        data: {
          spaceId: stalled.spaceId,
          botId: stalled.botId,
          threadId: stalled.threadId,
          taskId: task.id,
          userId: stalled.userId,
          status: "queued",
          trigger: WATCHER_NUDGE_TRIGGER,
          sourceMessageId: message.id,
          rootMessageId: stalled.rootMessageId,
          clientNonce: watcherNudgeNonce(stalled.id),
        },
        select: { id: true },
      });
      const event = await appendEventInTransaction(tx, {
        spaceId: stalled.spaceId,
        threadId: stalled.threadId,
        botId: stalled.botId,
        type: "thread.message.created",
        payload: { messageId: message.id, role: "system", blocks },
      });
      return { runId: run.id, seq: event.seq };
    }, THREAD_LOCK_TRANSACTION_OPTIONS);
  } catch (error) {
    // A retried job for the same stalled run lost the race on watcher_nudges.stalledRunId.
    if (isUniqueViolation(error)) return SKIPPED;
    throw error;
  }
  if (!committed) return SKIPPED;
  await bestEffort("watcher nudge notify", deps.events.notify(stalled.threadId, committed.seq));
  await wakeRun(deps.jobs, committed.runId);
  await bestEffort(
    "watcher runs change",
    deps.events.publishSpaceChange?.(stalled.spaceId, "runs"),
  );
  return { status: "nudged", runId: committed.runId };
}
