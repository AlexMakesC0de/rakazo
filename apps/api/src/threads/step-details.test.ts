import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { loadStepDetails } from "./step-details.js";

const history = JSON.stringify({
  steps: [
    { tool: "user_computer_shell", calls: [{ arguments: '{"command":"ls"}', result: "a.txt" }] },
    null,
  ],
});

function prismaWith(message: unknown, runUserId: string | null) {
  return {
    message: { findFirst: vi.fn().mockResolvedValue(message) },
    run: {
      findFirst: vi.fn().mockResolvedValue(runUserId ? { userId: runUserId } : null),
    },
  } as unknown as PrismaClient;
}

describe("loadStepDetails", () => {
  it("returns the kept calls to the person who started the run", async () => {
    const prisma = prismaWith({ runId: "run-1", toolHistory: history }, "user-1");
    await expect(loadStepDetails(prisma, "thread-1", "msg-1", "user-1")).resolves.toEqual({
      steps: [
        {
          tool: "user_computer_shell",
          calls: [{ arguments: '{"command":"ls"}', result: "a.txt" }],
        },
        null,
      ],
    });
  });

  it("refuses anyone else", async () => {
    const prisma = prismaWith({ runId: "run-1", toolHistory: history }, "user-1");
    await expect(loadStepDetails(prisma, "thread-1", "msg-1", "user-2")).rejects.toMatchObject({
      kind: "FORBIDDEN",
    });
  });

  it("refuses when the run cannot be found", async () => {
    const prisma = prismaWith({ runId: "run-1", toolHistory: history }, null);
    await expect(loadStepDetails(prisma, "thread-1", "msg-1", "user-1")).rejects.toMatchObject({
      kind: "FORBIDDEN",
    });
  });

  it("returns no steps for a reply without kept history", async () => {
    const prisma = prismaWith({ runId: "run-1", toolHistory: null }, "user-1");
    await expect(loadStepDetails(prisma, "thread-1", "msg-1", "user-1")).resolves.toEqual({
      steps: [],
    });
  });

  it("reports a message outside the thread as not found", async () => {
    const prisma = prismaWith(null, "user-1");
    await expect(loadStepDetails(prisma, "thread-1", "msg-x", "user-1")).rejects.toMatchObject({
      kind: "NOT_FOUND",
    });
  });
});
