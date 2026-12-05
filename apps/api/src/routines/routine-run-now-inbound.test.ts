import type { Prisma } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { createRoutineTestRun } from "./routines.js";

type Target = Parameters<typeof createRoutineTestRun>[2];

function fixture(runFirst: string | null) {
  const taskCreate = vi.fn(async () => ({ id: "task-1" }));
  const tx = {
    task: { create: taskCreate },
    routine: {
      findUnique: vi.fn(async () => ({
        modelProvider: null,
        modelId: null,
        thinkingLevel: null,
        runFirst,
      })),
    },
    run: {
      create: vi.fn(async () => ({ id: "run-1", status: "queued", thread: { groupId: null } })),
    },
  } as unknown as Prisma.TransactionClient;
  const target = {
    routine: { id: "routine-1", userId: "owner-1" },
    botId: "bot-1",
    threadId: "thread-1",
  } as unknown as Target;
  const savedInbound = () =>
    (taskCreate.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data.inbound;
  return { tx, target, savedInbound };
}

const as = (userId: string) =>
  ({ spaceId: "space-1", userId }) as Parameters<typeof createRoutineTestRun>[1];

describe("run now with a run-first command", () => {
  it("saves the command on the task when the owner runs it", async () => {
    const { tx, target, savedInbound } = fixture("git log -5");
    await createRoutineTestRun(tx, as("owner-1"), target, "Fix it.", undefined);
    expect(savedInbound()).toEqual({
      routineId: "routine-1",
      runFirst: "git log -5",
      eventEnv: {},
    });
  });

  it("leaves the command out when another member runs it", async () => {
    const { tx, target, savedInbound } = fixture("git log -5");
    await createRoutineTestRun(tx, as("member-2"), target, "Fix it.", undefined);
    expect(savedInbound()).toBeUndefined();
  });

  it("saves nothing for a routine without a command", async () => {
    const { tx, target, savedInbound } = fixture(null);
    await createRoutineTestRun(tx, as("owner-1"), target, "Fix it.", undefined);
    expect(savedInbound()).toBeUndefined();
  });
});
