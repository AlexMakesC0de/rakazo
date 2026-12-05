import { ACTIVE_RUN_STATUSES } from "@rakazo/core";
import { expireComputerExecutionLeases } from "../computers/computers.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { appendEventInTransaction, transientRunEventsWhere } from "../threads/events.js";
import { cancelRunsInTransaction } from "./cancel-runs.js";

/** OpenSRE's rule: three repair runs after a person's last commit, then wait for a new one. */
export const ROUTINE_REPAIR_RUNS_MAX = 3;
const KEPT_MS = 30 * 24 * 60 * 60_000;

export type RoutineEventRunKey = { routineId: string; repository: string; pullRequest: number };

export type RoutineEventRunInput = RoutineEventRunKey & {
  spaceId: string;
  headSha: string;
  rerunNumber: number;
  botCommit: boolean;
};

/**
 * Decides, in the send's transaction (after the thread lock, so one bot's deliveries take turns),
 * whether a failed-CI delivery starts a repair: not twice for one failing commit and run attempt,
 * not a fourth time in a row after the last person's commit. A started one cancels the routine's
 * repair of an older head of the pull request that is still under way.
 */
export async function claimRoutineEventRun(
  tx: Prisma.TransactionClient,
  input: RoutineEventRunInput,
  runId: string | null,
  now = new Date(),
): Promise<"started" | "duplicate" | "stopped"> {
  const key = {
    routineId: input.routineId,
    repository: input.repository,
    pullRequest: input.pullRequest,
  };
  const same = await tx.routineEventRun.findFirst({
    where: { ...key, headSha: input.headSha, rerunNumber: input.rerunNumber },
    select: { id: true },
  });
  if (same) return "duplicate";
  // A person's new commit starts a fresh streak; a bot's commit or a rerun counts toward it.
  if (input.botCommit || input.rerunNumber > 1) {
    const recent = await tx.routineEventRun.findMany({
      where: key,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { botCommit: true, rerunNumber: true },
      take: ROUTINE_REPAIR_RUNS_MAX,
    });
    // Runs since the last fresh person commit, that commit's own run included.
    const person = recent.findIndex((row) => !row.botCommit && row.rerunNumber === 1);
    const streak = person === -1 ? recent.length : person + 1;
    if (streak >= ROUTINE_REPAIR_RUNS_MAX) return "stopped";
  }
  await cancelOlderRepairs(tx, key, input.headSha, now);
  await tx.routineEventRun.create({
    data: {
      spaceId: input.spaceId,
      ...key,
      headSha: input.headSha,
      rerunNumber: input.rerunNumber,
      botCommit: input.botCommit,
      runId,
    },
  });
  await tx.routineEventRun.deleteMany({
    where: { routineId: input.routineId, createdAt: { lt: new Date(now.getTime() - KEPT_MS) } },
  });
  return "started";
}

/** A newer commit wins: its repair replaces one still running on an older head. */
async function cancelOlderRepairs(
  tx: Prisma.TransactionClient,
  key: RoutineEventRunKey,
  headSha: string,
  now: Date,
) {
  const older = await tx.routineEventRun.findMany({
    where: { ...key, headSha: { not: headSha }, runId: { not: null } },
    select: { runId: true },
  });
  const runIds = older.flatMap((row) => (row.runId ? [row.runId] : []));
  if (runIds.length === 0) return;
  const runs = await tx.run.findMany({
    where: { id: { in: runIds }, status: { in: [...ACTIVE_RUN_STATUSES] } },
    select: {
      id: true,
      taskId: true,
      userId: true,
      spaceId: true,
      botId: true,
      threadId: true,
      status: true,
      leaseExpiresAt: true,
    },
  });
  const cancelled = await cancelRunsInTransaction(tx, runs, now);
  if (cancelled.length === 0) return;
  // A live worker releases its computer once it sees the cancellation; a waiting run has none.
  const idle = cancelled
    .filter(
      (run) =>
        (run.status !== "leased" && run.status !== "running") ||
        !run.leaseExpiresAt ||
        run.leaseExpiresAt <= now,
    )
    .map((run) => run.id);
  if (idle.length) await expireComputerExecutionLeases(tx, { runId: { in: idle } });
  for (const run of cancelled) {
    await appendEventInTransaction(tx, {
      spaceId: run.spaceId,
      threadId: run.threadId,
      botId: run.botId,
      type: "run.cancelled",
      runId: run.id,
      payload: { reason: "superseded" },
    });
  }
  await tx.event.deleteMany({
    where: { runId: { in: cancelled.map((run) => run.id) }, ...transientRunEventsWhere() },
  });
}

/**
 * Marks that the chat was told repairs for a pull request stopped. True for the one caller that
 * marked it, so concurrent deliveries post one note.
 */
export async function noteRoutineRepairsStopped(
  prisma: Pick<PrismaClient, "routineEventRun">,
  key: RoutineEventRunKey,
): Promise<boolean> {
  const newest = await prisma.routineEventRun.findFirst({
    where: key,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true },
  });
  if (!newest) return false;
  const { count } = await prisma.routineEventRun.updateMany({
    where: { id: newest.id, stopNotedAt: null },
    data: { stopNotedAt: new Date() },
  });
  return count === 1;
}
