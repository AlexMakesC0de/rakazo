import type { MessageBlock } from "@rakazo/contracts";
import { RunHistoryWriteError } from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const appendEventInTransaction = vi.hoisted(() =>
  vi.fn(async (_tx: unknown, _input: unknown) => ({ seq: 7 })),
);
vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rakazo/db")>()),
  appendEventInTransaction,
}));

import type { RunContext } from "../assembly/run-context.js";
import { attachPlanToMidTurnMessage, withFinalPlan } from "./run-final-plan.js";
import { userProgressClientNonce } from "./user-progress.js";

const plan = [{ content: "Read", status: "completed" as const }];
const text: MessageBlock = { kind: "text", text: "Done." };

function ctx(
  options: {
    trigger?: string;
    handedOff?: boolean;
    plan?: typeof plan;
    sent?: { id: string; blocks: unknown; clientNonce: string | null }[];
  } = {},
) {
  const update = vi.fn(async (_args: unknown) => ({}));
  const notify = vi.fn(async (_threadId: string, _seq: number) => {});
  const findMany = vi.fn(async () => options.sent ?? []);
  const tx = { message: { update } };
  const $transaction = vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx));
  const context = {
    deps: { prisma: { message: { findMany }, $transaction }, events: { notify } },
    run: { trigger: options.trigger ?? "user", spaceId: "space-1" },
    runId: "run-1",
    bot: { id: "bot-1" },
    thread: { id: "thread-1" },
    workerId: "worker-1",
    fence: 1,
    state: { handedOff: options.handedOff ?? false, reply: { plan: options.plan } },
  } as unknown as RunContext;
  return { context, update, notify, tx };
}

describe("the saved reply's task list", () => {
  it("goes under the reply with the marks it ended on", () => {
    expect(withFinalPlan(ctx({ plan }).context, [text], false)).toEqual([
      text,
      { kind: "plan", steps: plan },
    ]);
  });

  it("never makes a reply of its own", () => {
    expect(withFinalPlan(ctx({ plan }).context, [], false)).toEqual([]);
  });

  it("is left out of short work, a handed-off stage, a silent member and a background run", () => {
    expect(withFinalPlan(ctx().context, [text], false)).toEqual([text]);
    expect(withFinalPlan(ctx({ plan, handedOff: true }).context, [text], false)).toEqual([text]);
    expect(withFinalPlan(ctx({ plan }).context, [text], true)).toEqual([text]);
    expect(withFinalPlan(ctx({ plan, trigger: "tickets" }).context, [text], false)).toEqual([text]);
  });
});

describe("a task list when every word went out mid-turn", () => {
  beforeEach(() => {
    appendEventInTransaction.mockClear();
  });

  const interim = (id: string, index: number) => ({
    id,
    blocks: [{ kind: "text", text: id }],
    clientNonce: userProgressClientNonce("run-1", index),
  });

  it("goes on the run's last interim message, and the update replaces the live list", async () => {
    const { context, update, notify, tx } = ctx({
      plan,
      // Newest first, as the query orders them; an answered card is not an interim message.
      sent: [
        { id: "card", blocks: [], clientNonce: null },
        interim("second", 1),
        interim("first", 0),
      ],
    });
    await attachPlanToMidTurnMessage(context, [], false);
    const blocks = [
      { kind: "text", text: "second" },
      { kind: "plan", steps: plan },
    ];
    expect(update).toHaveBeenCalledExactlyOnceWith({
      where: { id: "second" },
      data: { blocks },
    });
    // The row and its event commit together, under the run's lease.
    expect(appendEventInTransaction).toHaveBeenCalledExactlyOnceWith(
      tx,
      expect.objectContaining({
        type: "thread.message.updated",
        runId: "run-1",
        lease: { owner: "worker-1", fence: 1 },
        payload: { messageId: "second", role: "bot", blocks },
      }),
    );
    expect(notify).toHaveBeenCalledExactlyOnceWith("thread-1", 7);
  });

  it("is let go when a Stop or a newer attempt took the run first, telling no one", async () => {
    appendEventInTransaction.mockRejectedValueOnce(new RunHistoryWriteError());
    const { context, notify } = ctx({ plan, sent: [interim("first", 0)] });
    await expect(attachPlanToMidTurnMessage(context, [], false)).resolves.toBeUndefined();
    expect(notify).not.toHaveBeenCalled();
  });

  it("passes on any other failure", async () => {
    appendEventInTransaction.mockRejectedValueOnce(new Error("database down"));
    const { context } = ctx({ plan, sent: [interim("first", 0)] });
    await expect(attachPlanToMidTurnMessage(context, [], false)).rejects.toThrow("database down");
  });

  it("is dropped when the run sent nothing, or when the reply holds the list", async () => {
    const nothing = ctx({ plan });
    await attachPlanToMidTurnMessage(nothing.context, [], false);
    expect(nothing.update).not.toHaveBeenCalled();
    const replied = ctx({ plan, sent: [interim("first", 0)] });
    await attachPlanToMidTurnMessage(replied.context, [text], false);
    expect(replied.update).not.toHaveBeenCalled();
  });
});
