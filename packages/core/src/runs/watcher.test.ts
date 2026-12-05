import type { PlanStep } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import type { WatcherFacts, WatcherPeer } from "./watcher.js";
import { decideWatcher, nudgeAllowed, watcherErrorKind } from "./watcher.js";

const now = new Date("2026-12-05T12:00:00Z");
const pending = (content: string): PlanStep => ({ content, status: "pending" });
const done = (content: string): PlanStep => ({ content, status: "completed" });
const onUser = (content: string): PlanStep => ({
  content,
  status: "blocked",
  waitingOn: { kind: "user" },
  reason: "Needs a date",
});
const onBot = (content: string, botId = "scout"): PlanStep => ({
  content,
  status: "blocked",
  waitingOn: { kind: "bot", botId },
  reason: "Scout is researching",
});
const peer = (change: Partial<WatcherPeer> = {}): WatcherPeer => ({
  ranForRoot: true,
  activeForRoot: false,
  listState: null,
  latestStatus: "completed",
  archived: false,
  ...change,
});

function facts(change: Partial<WatcherFacts> = {}): WatcherFacts {
  return {
    stalled: { status: "completed", error: null, loopGuardStop: false },
    rootCreatedAt: new Date(now.getTime() - 60 * 60_000),
    botArchived: false,
    newerRun: false,
    busy: false,
    steps: [done("Read the issue"), pending("Run the auth tests")],
    peers: new Map(),
    now,
    ...change,
  };
}

describe("decideWatcher: nothing happens", () => {
  it.each<[string, Partial<WatcherFacts>]>([
    ["a newer run of the bot (same root or same chat)", { newerRun: true }],
    ["a run in the chat is still active, or a purchase waits", { busy: true }],
    [
      "the final text is a loop-guard stop",
      { stalled: { status: "completed", error: null, loopGuardStop: true } },
    ],
    ["it completed with no open list", { steps: null }],
    [
      "the root is older than 3 days",
      { rootCreatedAt: new Date(now.getTime() - 3 * 24 * 60 * 60_000 - 1) },
    ],
    ["the root message is gone", { rootCreatedAt: null }],
    ["the bot is archived", { botArchived: true }],
  ])("when %s", (_label, change) => {
    expect(decideWatcher(facts(change))).toBeNull();
  });

  it("when a failure was the user's to fix, even with pending steps", () => {
    expect(
      decideWatcher(
        facts({
          stalled: {
            status: "failed",
            error: "403: OpenRouter weekly key limit exceeded",
            loopGuardStop: false,
          },
        }),
      ),
    ).toBeNull();
  });

  it("when the only steps left wait on the user", () => {
    expect(decideWatcher(facts({ steps: [done("a"), onUser("Pick a date")] }))).toBeNull();
  });

  it("when a failed run's open list has only blocked steps left", () => {
    expect(
      decideWatcher(
        facts({
          stalled: { status: "failed", error: "Connection refused", loopGuardStop: false },
          steps: [onUser("Pick a date")],
        }),
      ),
    ).toBeNull();
  });

  it("when the bot it waits on is still working on this request", () => {
    const peers = new Map([["scout", peer({ activeForRoot: true, latestStatus: "running" })]]);
    expect(decideWatcher(facts({ steps: [onBot("Compare prices")], peers }))).toBeNull();
  });

  it("when two bots each wait on the other", () => {
    const peers = new Map([["scout", peer({ listState: "open" })]]);
    expect(decideWatcher(facts({ steps: [onBot("Compare prices")], peers }))).toBeNull();
  });
});

describe("decideWatcher: the first rule that applies wins", () => {
  it("tells the bot that a bot it waits on never received the request", () => {
    const peers = new Map([["scout", peer({ ranForRoot: false, latestStatus: null })]]);
    expect(
      decideWatcher(facts({ steps: [onBot("Compare prices"), pending("Book it")], peers })),
    ).toMatchObject({
      action: "peer_never_received",
      peerBotId: "scout",
      step: { content: "Compare prices" },
    });
  });

  it("tells the bot that the bot it waits on finished: its list is done", () => {
    const peers = new Map([["scout", peer({ listState: "done", latestStatus: "failed" })]]);
    expect(decideWatcher(facts({ steps: [onBot("Compare prices")], peers }))).toMatchObject({
      action: "peer_finished",
      peerBotId: "scout",
    });
  });

  it("tells the bot that the bot it waits on finished: no open list and its last run completed", () => {
    const peers = new Map([["scout", peer({ listState: null, latestStatus: "completed" })]]);
    expect(decideWatcher(facts({ steps: [onBot("Compare prices")], peers }))).toMatchObject({
      action: "peer_finished",
    });
  });

  it("continues from the first unfinished step", () => {
    expect(decideWatcher(facts())).toEqual({
      action: "unfinished_plan",
      step: { content: "Run the auth tests", status: "pending" },
      progressKey: "1:none",
    });
  });

  it("asks a bot whose run failed for a retryable reason, with no open list, to retry", () => {
    expect(
      decideWatcher(
        facts({
          stalled: {
            status: "failed",
            error: "Provider returned an empty response",
            loopGuardStop: false,
          },
          steps: null,
        }),
      ),
    ).toEqual({ action: "failed_no_retry", progressKey: "0:output" });
  });

  it("skips a step that waits on an archived bot", () => {
    const peers = new Map([["scout", peer({ archived: true, ranForRoot: false })]]);
    expect(
      decideWatcher(facts({ steps: [onBot("Compare"), pending("Book it")], peers })),
    ).toMatchObject({
      action: "unfinished_plan",
      step: { content: "Book it" },
    });
  });
});

describe("watcherErrorKind", () => {
  it.each([
    ["Provider returned an empty response", "output"],
    ["Connection refused", "transient"],
    ["403: OpenRouter weekly key limit exceeded", "key"],
  ])("reads %s as %s", (error, kind) => {
    expect(watcherErrorKind(error)).toBe(kind);
  });
});

describe("nudgeAllowed", () => {
  const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000);

  it("allows the first nudge for a root", () => {
    expect(nudgeAllowed([], "root", "1:none", now)).toBe(true);
  });

  it("allows a second nudge only after more steps were completed or the error changed", () => {
    const first = [{ rootMessageId: "root", progressKey: "1:none", createdAt: at(30) }];
    expect(nudgeAllowed(first, "root", "1:none", now)).toBe(false);
    expect(nudgeAllowed(first, "root", "2:none", now)).toBe(true);
    expect(nudgeAllowed(first, "root", "1:output", now)).toBe(true);
  });

  it("does not count blocking or unblocking a step as progress", () => {
    // Toggling a step to blocked leaves the completed count, and so the key, unchanged.
    const first = [{ rootMessageId: "root", progressKey: "1:none", createdAt: at(30) }];
    expect(nudgeAllowed(first, "root", "1:none", now)).toBe(false);
  });

  it("stops at 2 nudges for one root", () => {
    const two = [
      { rootMessageId: "root", progressKey: "1:none", createdAt: at(90) },
      { rootMessageId: "root", progressKey: "2:none", createdAt: at(30) },
    ];
    expect(nudgeAllowed(two, "root", "3:none", now)).toBe(false);
  });

  it("stops at 3 nudges for the bot in 24 hours, and counts only the last 24 hours", () => {
    const three = ["a", "b", "c"].map((root) => ({
      rootMessageId: root,
      progressKey: "0:none",
      createdAt: at(60),
    }));
    expect(nudgeAllowed(three, "root", "0:none", now)).toBe(false);
    const old = three.map((nudge) => ({ ...nudge, createdAt: at(25 * 60) }));
    expect(nudgeAllowed(old, "root", "0:none", now)).toBe(true);
  });
});
