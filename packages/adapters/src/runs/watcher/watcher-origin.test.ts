import { describe, expect, it, vi } from "vitest";
import { loadWatcherOrigin, watcherStalledRunId } from "./watcher-origin.js";

const run = {
  id: "n2",
  trigger: "watcher_nudge",
  clientNonce: "watcher-nudge:n1",
  botId: "b",
  spaceId: "s",
  userId: "u",
};

describe("watcherStalledRunId", () => {
  it("reads the stalled run only from a nudge run's nonce", () => {
    expect(watcherStalledRunId(run)).toBe("n1");
    expect(
      watcherStalledRunId({ trigger: "follow_up", clientNonce: "watcher-nudge:n1" }),
    ).toBeUndefined();
  });
});

describe("loadWatcherOrigin", () => {
  it("follows nudges back to the run that is not one, and keeps the owner's words only when they started it", async () => {
    const rows: Record<string, unknown> = {
      n1: {
        trigger: "watcher_nudge",
        clientNonce: "watcher-nudge:r1",
        threadId: "t",
        sourceMessage: null,
      },
      r1: {
        trigger: "user",
        clientNonce: null,
        threadId: "t",
        sourceMessage: {
          id: "m",
          role: "user",
          authorUserId: "u",
          threadId: "t",
          blocks: [{ kind: "text", text: "Fix it" }],
        },
      },
    };
    const findFirst = vi.fn(async ({ where }: { where: { id: string } }) => rows[where.id] ?? null);
    const prisma = { run: { findFirst } } as never;
    await expect(loadWatcherOrigin(prisma, run)).resolves.toEqual({
      trigger: "user",
      sourceRole: "user",
      ownerWords: "Fix it",
    });
  });

  it("gives no owner words when another bot started the stalled run", async () => {
    const findFirst = vi.fn(async () => ({
      trigger: "bot_message",
      clientNonce: null,
      threadId: "t",
      sourceMessage: { id: "m", role: "user", authorUserId: null, threadId: "t", blocks: [] },
    }));
    await expect(loadWatcherOrigin({ run: { findFirst } } as never, run)).resolves.toEqual({
      trigger: "bot_message",
      sourceRole: "user",
      ownerWords: "",
    });
  });
});
