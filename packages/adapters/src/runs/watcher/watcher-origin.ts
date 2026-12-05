import { WATCHER_NUDGE_TRIGGER } from "@rakazo/core";

/** A nudge run's clientNonce names the run whose stalled work it continues. */
export const WATCHER_NUDGE_NONCE_PREFIX = "watcher-nudge:";

export function watcherNudgeNonce(stalledRunId: string): string {
  return `${WATCHER_NUDGE_NONCE_PREFIX}${stalledRunId}`;
}

/** The stalled run a nudge run continues, or undefined for any other run. */
export function watcherStalledRunId(run: {
  trigger: string;
  clientNonce: string | null;
}): string | undefined {
  if (run.trigger !== WATCHER_NUDGE_TRIGGER) return undefined;
  if (!run.clientNonce?.startsWith(WATCHER_NUDGE_NONCE_PREFIX)) return undefined;
  return run.clientNonce.slice(WATCHER_NUDGE_NONCE_PREFIX.length) || undefined;
}
