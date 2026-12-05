import { WATCHER_NUDGE_TRIGGER } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { readMessageBlocks } from "@rakazo/db";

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

/** What a nudge run inherits from the run whose work it continues. */
export type WatcherOrigin = {
  trigger: string;
  sourceRole: string | undefined;
  /** The owner's own words, when their message started that run; empty otherwise. */
  ownerWords: string;
};

/** Nudge chains are capped at 2 per root (see nudgeAllowed); this only bounds a bad row. */
const MAX_HOPS = 4;

export async function loadWatcherOrigin(
  prisma: Pick<PrismaClient, "run">,
  run: {
    trigger: string;
    clientNonce: string | null;
    botId: string;
    spaceId: string;
    userId: string;
  },
): Promise<WatcherOrigin | null> {
  let id = watcherStalledRunId(run);
  for (let hop = 0; id && hop < MAX_HOPS; hop++) {
    const stalled = await prisma.run.findFirst({
      where: { id, botId: run.botId, spaceId: run.spaceId, userId: run.userId },
      select: {
        trigger: true,
        clientNonce: true,
        threadId: true,
        sourceMessage: {
          select: { id: true, role: true, authorUserId: true, threadId: true, blocks: true },
        },
      },
    });
    if (!stalled) return null;
    if (stalled.trigger === WATCHER_NUDGE_TRIGGER) {
      id = watcherStalledRunId(stalled);
      continue;
    }
    const source = stalled.sourceMessage;
    const fromOwner =
      (stalled.trigger === "user" || stalled.trigger === "follow_up") &&
      source?.role === "user" &&
      source.authorUserId === run.userId &&
      source.threadId === stalled.threadId;
    const read = fromOwner && source ? readMessageBlocks(source) : undefined;
    // A message that lost entries may have lost the owner's limits: no words rather than part.
    const ownerWords = read?.intact
      ? read.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("\n")
      : "";
    return { trigger: stalled.trigger, sourceRole: source?.role, ownerWords };
  }
  return null;
}

/** The trigger a nudge run's authority is judged by: its origin's, or one that grants nothing. */
export function watcherAuthorityTrigger(
  run: { trigger: string },
  origin: WatcherOrigin | null | undefined,
): string {
  if (run.trigger !== WATCHER_NUDGE_TRIGGER) return run.trigger;
  return origin?.trigger ?? WATCHER_NUDGE_TRIGGER;
}
