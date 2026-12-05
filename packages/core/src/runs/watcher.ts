import type { PlanStep } from "@rakazo/contracts";
import { normalizeRunError } from "./run-error.js";

/** When the check runs after a run ends, by how it ended. The SQL trigger uses the same values. */
export const WATCHER_CHECK_DELAY_MS = { completed: 10 * 60_000, failed: 15 * 60_000 } as const;
/** Work for a message older than this is left alone. */
export const WATCHER_ROOT_MAX_AGE_MS = 3 * 24 * 60 * 60_000;
export const WATCHER_MAX_NUDGES_PER_ROOT = 2;
export const WATCHER_MAX_NUDGES_PER_DAY = 3;
const DAY_MS = 24 * 60 * 60_000;

export type WatcherAction =
  | "peer_never_received"
  | "peer_finished"
  | "unfinished_plan"
  | "failed_no_retry";

/**
 * What the watcher knows about a bot that a blocked step waits on, for every root the open list
 * served ("the root" below).
 */
export type WatcherPeer = {
  /** It had at least one run with this root. */
  ranForRoot: boolean;
  /** One of its runs with this root is queued, working or waiting on the user. */
  activeForRoot: boolean;
  /** Its latest task list with this root, in any chat. */
  listState: "open" | "done" | "cleared" | null;
  /** The status of its latest run with this root. */
  latestStatus: string | null;
  archived: boolean;
};

export type WatcherFacts = {
  stalled: { status: "completed" | "failed"; error: string | null; loopGuardStop: boolean };
  /** When the root message was written; null when it is gone. */
  rootCreatedAt: Date | null;
  botArchived: boolean;
  /** The bot has a newer run with this root, or a newer run in this chat. */
  newerRun: boolean;
  /** A run of the bot in this chat is queued, working or waiting, or a purchase waits. */
  busy: boolean;
  /** The bot's open list in this chat; null when it has none. */
  steps: readonly PlanStep[] | null;
  peers: ReadonlyMap<string, WatcherPeer>;
  now: Date;
};

export type WatcherDecision = {
  action: WatcherAction;
  step?: PlanStep;
  peerBotId?: string;
  /** Completed steps and the error kind, to tell a later nudge whether anything moved. */
  progressKey: string;
};

/**
 * Whose problem a failed run was: `output` (the model returned nothing usable) and `transient`
 * (no kind and no recovery) are retried; every other kind, and a recovery the user must take,
 * is the user's to fix.
 */
export function watcherErrorKind(error: string | null): string {
  const normalized = normalizeRunError(error ?? "");
  if (normalized.kind) return normalized.kind;
  return normalized.recovery ? `recovery-${normalized.recovery}` : "transient";
}

const retryable = (kind: string) => kind === "output" || kind === "transient";

/** The one nudge a stalled run's bot gets, or null when nothing should happen. */
export function decideWatcher(facts: WatcherFacts): WatcherDecision | null {
  const { stalled } = facts;
  if (facts.newerRun || facts.busy || facts.botArchived || stalled.loopGuardStop) return null;
  if (!facts.rootCreatedAt) return null;
  if (facts.now.getTime() - facts.rootCreatedAt.getTime() > WATCHER_ROOT_MAX_AGE_MS) return null;
  const errorKind = stalled.status === "failed" ? watcherErrorKind(stalled.error) : "none";
  if (stalled.status === "failed" && !retryable(errorKind)) return null;
  if (!facts.steps) {
    return stalled.status === "failed"
      ? { action: "failed_no_retry", progressKey: `0:${errorKind}` }
      : null;
  }
  const completed = facts.steps.filter((step) => step.status === "completed").length;
  const progressKey = `${completed}:${errorKind}`;
  for (const step of facts.steps) {
    if (step.status === "blocked" && step.waitingOn?.kind === "bot") {
      const peerBotId = step.waitingOn.botId;
      const peer = facts.peers.get(peerBotId);
      if (!peer || peer.archived) continue;
      if (!peer.ranForRoot) return { action: "peer_never_received", step, peerBotId, progressKey };
      const finished =
        !peer.activeForRoot &&
        (peer.listState === "done" ||
          (peer.listState !== "open" && peer.latestStatus === "completed"));
      if (finished) return { action: "peer_finished", step, peerBotId, progressKey };
      continue;
    }
    if (step.status === "pending" || step.status === "in_progress")
      return { action: "unfinished_plan", step, progressKey };
  }
  // Only blocked steps are left: a step waiting on the user is never pushed.
  return null;
}

export type PastNudge = { rootMessageId: string; progressKey: string; createdAt: Date };

function parseProgress(key: string): { completed: number; error: string } {
  const at = key.indexOf(":");
  return { completed: Number(key.slice(0, at)), error: key.slice(at + 1) };
}

/**
 * The caps and the progress check: at most 2 nudges per root and 3 per bot in any 24 hours, and a
 * second nudge for a root only after more steps were completed or the error kind changed.
 * `past` is the bot's nudges for this root and its nudges in the last 24 hours.
 */
export function nudgeAllowed(
  past: readonly PastNudge[],
  rootMessageId: string,
  progressKey: string,
  now: Date,
): boolean {
  const forRoot = past
    .filter((nudge) => nudge.rootMessageId === rootMessageId)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  if (forRoot.length >= WATCHER_MAX_NUDGES_PER_ROOT) return false;
  const lastDay = past.filter((nudge) => now.getTime() - nudge.createdAt.getTime() < DAY_MS);
  if (lastDay.length >= WATCHER_MAX_NUDGES_PER_DAY) return false;
  const last = forRoot[0];
  if (!last) return true;
  const before = parseProgress(last.progressKey);
  const after = parseProgress(progressKey);
  return after.completed > before.completed || after.error !== before.error;
}
