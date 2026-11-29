import type { MessageBlock } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { threadSnapshot } from "./thread-snapshot.js";
import type { ThreadTarget } from "./thread-target.js";
import { withoutForeignToolInputs, withoutForeignToolSummary } from "./tool-summary-privacy.js";

const event = (payload: Record<string, unknown>) =>
  ({ type: "agent.tool.called", runId: "run-1", payload }) as const;

describe("withoutForeignToolSummary", () => {
  it("keeps the summary for the run's owner", () => {
    expect(withoutForeignToolSummary(event({ name: "x", summary: "ls" }), true).payload).toEqual({
      name: "x",
      summary: "ls",
    });
  });

  it("strips the summary for anyone else", () => {
    expect(withoutForeignToolSummary(event({ name: "x", summary: "ls" }), false).payload).toEqual({
      name: "x",
    });
  });
});

describe("withoutForeignToolInputs", () => {
  const blocks: MessageBlock[] = [
    { kind: "steps", steps: [{ label: "Run", count: 1, inputs: ["ls"] }] },
    {
      kind: "progress",
      text: "Checking",
      pendingToolNames: ["shell", "fetch"],
      pendingToolInputs: ["cat notes.txt", "https://example.com"],
    },
  ];

  it("strips step and pending inputs from messages of runs the viewer did not start", () => {
    expect(withoutForeignToolInputs([{ runId: "run-1", blocks }], () => false)[0]?.blocks).toEqual([
      { kind: "steps", steps: [{ label: "Run", count: 1 }] },
      { kind: "progress", text: "Checking", pendingToolNames: ["shell", "fetch"] },
    ]);
  });

  it("strips inputs from a message with no run", () => {
    expect(withoutForeignToolInputs([{ blocks }], () => true)[0]?.blocks).toEqual([
      { kind: "steps", steps: [{ label: "Run", count: 1 }] },
      { kind: "progress", text: "Checking", pendingToolNames: ["shell", "fetch"] },
    ]);
  });

  it("keeps inputs for the run's owner", () => {
    expect(
      withoutForeignToolInputs([{ runId: "run-1", blocks }], (runId) => runId === "run-1")[0]
        ?.blocks,
    ).toEqual(blocks);
  });
});

describe("threadSnapshot tool inputs", () => {
  const at = new Date("2026-11-01T00:00:00Z");
  const run = {
    id: "run-1",
    userId: "owner",
    botId: "bot-1",
    threadId: "thread-1",
    taskId: "task-1",
    status: "running",
    trigger: "user",
    routineId: null,
    modelProvider: null,
    modelId: null,
    error: null,
    sourceMessageId: null,
    startedAt: at,
    completedAt: null,
    createdAt: at,
  };
  const liveEvent = (seq: number, type: string, payload: Record<string, unknown>) => ({
    id: `event-${seq}`,
    threadId: "thread-1",
    botId: "bot-1",
    runId: "run-1",
    seq,
    type,
    payload,
    createdAt: at,
  });

  async function snapshotFor(viewerId: string | undefined) {
    const tx = {
      user: { findMany: vi.fn().mockResolvedValue([]) },
      spaceMember: { count: vi.fn().mockResolvedValue(2) },
      $executeRaw: vi.fn(async () => 0),
      $queryRaw: vi.fn().mockResolvedValue([{ id: "thread-1" }]),
      message: { findMany: vi.fn().mockResolvedValue([]) },
      event: {
        findFirst: vi.fn().mockResolvedValue({ seq: 3 }),
        // A finished step, then a call held until the bot finishes its sentence.
        findMany: vi
          .fn()
          .mockResolvedValue([
            liveEvent(1, "agent.tool.called", { name: "shell", summary: "pwd" }),
            liveEvent(2, "thread.progress", { text: "Now listing the files" }),
            liveEvent(3, "agent.tool.called", { name: "shell", summary: "ls -la" }),
          ]),
      },
      run: {
        findFirst: vi.fn().mockResolvedValue(run),
        findMany: vi.fn().mockResolvedValue([run]),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (work: (client: typeof tx) => unknown) => work(tx)),
    } as unknown as PrismaClient;
    const target = {
      kind: "bot",
      botId: "bot-1",
      threadId: "thread-1",
      bot: { computer: null },
    } as ThreadTarget;
    return threadSnapshot({ prisma }, target, viewerId);
  }

  it("shows the person who started the run what each call was given", async () => {
    const snapshot = await snapshotFor("owner");
    const blocks = snapshot.messages.find((message) => message.runId === "run-1")?.blocks;
    expect(blocks).toEqual([
      { kind: "steps", steps: [{ label: "Shell", count: 1, inputs: ["pwd"] }] },
      expect.objectContaining({
        kind: "progress",
        pendingToolNames: ["shell"],
        pendingToolInputs: ["ls -la"],
      }),
    ]);
  });

  it.each([
    ["another member", "member"],
    ["an unknown viewer", undefined],
  ])("shows %s step names only", async (_who, viewerId) => {
    const snapshot = await snapshotFor(viewerId);
    const blocks = snapshot.messages.find((message) => message.runId === "run-1")?.blocks;
    expect(blocks).toEqual([
      { kind: "steps", steps: [{ label: "Shell", count: 1 }] },
      expect.objectContaining({ kind: "progress", pendingToolNames: ["shell"] }),
    ]);
    expect(JSON.stringify(snapshot)).not.toMatch(/pwd|ls -la|inputs|pendingToolInputs/);
  });
});
