import type { AgentRuntimeEvent } from "@rakazo/adapter-kit";
import { RunHistoryWriteError } from "@rakazo/db";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  appendEventInTransaction: vi.fn(async (_tx: unknown, _input: unknown) => ({ seq: 7 })),
  saveTaskList: vi.fn(async (_tx: unknown, _input: unknown) => {}),
  loadOpenTaskList: vi.fn(async () => null),
}));
vi.mock("@rakazo/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rakazo/db")>()),
  ...db,
}));

import { restoreReply, snapshotReply } from "../assembly/reply-snapshot.js";
import type { RunContext } from "../assembly/run-context.js";
import { createReplyState } from "../lifecycle/run-progress.js";
import { consumeRunEvents } from "./run-turn.js";

async function context(secrets: string[] = [], rootMessageId: string | null = null) {
  const tx = { name: "tx" };
  const deps = {
    prisma: {
      $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
      message: { findMany: async () => [] },
      run: {
        updateMany: async () => ({ count: 1 }),
        findUnique: async () => ({
          status: "running",
          leaseOwner: "worker-1",
          leaseFence: 1,
          checkpoint: null,
        }),
      },
    },
    events: {
      append: vi.fn(async (_event: unknown) => ({})),
      notify: vi.fn(async (_threadId: string, _seq: number) => {}),
    },
  };
  const run = {
    id: "run-1",
    botId: "bot-1",
    spaceId: "space-1",
    userId: "user-1",
    threadId: "thread-1",
    taskId: "task-1",
    trigger: "message",
    rootMessageId,
  };
  const reply = await createReplyState(deps as never, run as never, secrets);
  const ctx = {
    deps,
    run,
    runId: run.id,
    workerId: "worker-1",
    fence: 1,
    bot: { id: run.botId },
    thread: { id: run.threadId },
    attempt: { id: "attempt-1" },
    state: {
      reply,
      approval: { pausePending: false },
      lease: { valid: true, lastCheckAt: 0 },
      computerUse: {},
      toolCallStreak: {},
      toolResults: new Map(),
      overLimitActionCalls: 0,
    },
    abortController: new AbortController(),
    computer: { lazy: { throwIfFailed: () => {} }, checkpoint: { flush: vi.fn() } },
    tools: { approvedReplays: { assertDrained: () => {} } },
    source: {},
    secrets,
    scripted: true,
  } as unknown as RunContext;
  return { ctx, tx, append: deps.events.append, notify: deps.events.notify };
}

async function consume(ctx: RunContext, ...plans: AgentRuntimeEvent[]) {
  async function* runtime(): AsyncIterable<AgentRuntimeEvent> {
    yield* plans;
    yield { type: "done", text: "Done." };
  }
  return consumeRunEvents(ctx, runtime());
}

const reading = { content: "Read the page", status: "in_progress" as const };

describe("a run's task list", () => {
  beforeEach(() => {
    db.appendEventInTransaction.mockClear();
    db.saveTaskList.mockClear();
  });

  it("shows each new plan and keeps the newest for the saved reply", async () => {
    const { ctx, append } = await context();
    await expect(
      consume(
        ctx,
        { type: "plan", steps: [{ content: "Log in", status: "in_progress" }] },
        { type: "plan", steps: [{ content: "Log in", status: "completed" }, reading] },
      ),
    ).resolves.toBe(false);
    const plans = append.mock.calls
      .map(([event]) => event as { type: string; payload: unknown })
      .filter((event) => event.type === "thread.plan");
    expect(plans.map((event) => event.payload)).toEqual([
      { steps: [{ content: "Log in", status: "in_progress" }] },
      { steps: [{ content: "Log in", status: "completed" }, reading] },
    ]);
    expect(ctx.state.reply.plan).toEqual([{ content: "Log in", status: "completed" }, reading]);
  });

  it("hides a secret a step names, in the live list and the kept one", async () => {
    const { ctx, append } = await context(["hunter2-secret"]);
    await consume(ctx, {
      type: "plan",
      steps: [{ content: "Log in with hunter2-secret", status: "in_progress" }],
    });
    expect(JSON.stringify(append.mock.calls)).not.toContain("hunter2-secret");
    expect(JSON.stringify(ctx.state.reply.plan)).not.toContain("hunter2-secret");
    expect(ctx.state.reply.plan?.[0]?.content).toMatch(/^Log in with /);
  });

  it("comes back with the reply a paused turn saved", async () => {
    const { ctx } = await context();
    await consume(ctx, { type: "plan", steps: [reading] });
    const resumed = await context();
    restoreReply(resumed.ctx.state.reply, snapshotReply(ctx.state.reply), "run-1");
    expect(resumed.ctx.state.reply.plan).toEqual([reading]);
  });

  it("saves the bot's list for the chat with its event when the run serves an owner's message", async () => {
    const { ctx, tx, append, notify } = await context([], "root-1");
    await consume(ctx, { type: "plan", steps: [reading] });
    expect(db.saveTaskList).toHaveBeenCalledWith(tx, {
      spaceId: "space-1",
      botId: "bot-1",
      threadId: "thread-1",
      rootMessageId: "root-1",
      steps: [reading],
    });
    expect(db.appendEventInTransaction).toHaveBeenCalledWith(tx, {
      spaceId: "space-1",
      threadId: "thread-1",
      botId: "bot-1",
      type: "thread.plan",
      runId: "run-1",
      lease: { owner: "worker-1", fence: 1 },
      payload: { steps: [reading] },
    });
    expect(notify).toHaveBeenCalledWith("thread-1", 7);
    expect(
      append.mock.calls.some(([event]) => (event as { type: string }).type === "thread.plan"),
    ).toBe(false);
  });

  it("shows the list but saves none for a run that serves no owner's message", async () => {
    const { ctx, append } = await context();
    await consume(ctx, { type: "plan", steps: [reading] });
    expect(db.saveTaskList).not.toHaveBeenCalled();
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({ type: "thread.plan", payload: { steps: [reading] } }),
    );
  });

  it("writes nothing once the run's lease went to a newer attempt", async () => {
    const { ctx, notify } = await context([], "root-1");
    db.appendEventInTransaction.mockRejectedValueOnce(new RunHistoryWriteError());
    await expect(consume(ctx, { type: "plan", steps: [reading] })).resolves.toBe(false);
    expect(notify).not.toHaveBeenCalled();
  });

  it("keeps who a blocked step waits on and hides a secret in its reason", async () => {
    const { ctx } = await context(["sk-live-123"], "root-1");
    await consume(ctx, {
      type: "plan",
      steps: [
        {
          content: "Pay the invoice",
          status: "blocked",
          waitingOn: { kind: "user" },
          reason: "Needs key sk-live-123",
        },
      ],
    });
    const [step] = ctx.state.reply.plan ?? [];
    expect(step?.waitingOn).toEqual({ kind: "user" });
    expect(step?.reason).toMatch(/^Needs key /);
    expect(JSON.stringify(db.saveTaskList.mock.calls)).not.toContain("sk-live-123");
  });
});
