import type { AgentRuntimeEvent } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { restoreReply, snapshotReply } from "../assembly/reply-snapshot.js";
import type { RunContext } from "../assembly/run-context.js";
import { createReplyState } from "../lifecycle/run-progress.js";
import { consumeRunEvents } from "./run-turn.js";

async function context(secrets: string[] = []) {
  const deps = {
    prisma: {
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
    events: { append: vi.fn(async (_event: unknown) => ({})) },
  };
  const run = {
    id: "run-1",
    botId: "bot-1",
    spaceId: "space-1",
    userId: "user-1",
    threadId: "thread-1",
    taskId: "task-1",
    trigger: "message",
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
  return { ctx, append: deps.events.append };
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
});
