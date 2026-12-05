import { SendClaimLostError } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { InboundRoutine } from "./routine-delivery.js";
import { deliverRoutineEvent, repairsStoppedNote } from "./routine-delivery.js";

const routine = (id: string, extra: Partial<InboundRoutine> = {}): InboundRoutine => ({
  id,
  name: id,
  prompt: `Do ${id}.`,
  modelProvider: null,
  modelId: null,
  thinkingLevel: null,
  gitEventFilter: "all",
  runFirst: null,
  ...extra,
});
const target = { bot: { id: "bot-1", spaceId: "space-1", userId: "user-1" }, threadId: "thread-1" };

function deps(sendUserMessage = vi.fn(async () => ({ messageId: "m", runId: "r", seq: 1 }))) {
  return {
    events: { sendUserMessage, notify: vi.fn(async () => undefined) },
    jobs: { enqueue: vi.fn(async () => undefined) },
  } as unknown as Parameters<typeof deliverRoutineEvent>[0];
}

describe("deliverRoutineEvent", () => {
  it("bundles plain routines and sends one that runs first alone, as its own run", async () => {
    const d = deps();
    await deliverRoutineEvent(d, target, {
      prompt: "event",
      source: "github",
      idempotencyKey: "body",
      eventEnv: { EVENT_NAME: "push" },
      routines: [routine("a"), routine("b"), routine("c", { runFirst: "gh run list" })],
    });
    const calls = vi.mocked(d.events.sendUserMessage).mock.calls.map(([input]) => input);
    expect(calls).toHaveLength(2);
    expect(calls[0]).not.toHaveProperty("routineId");
    expect(calls[1]).toMatchObject({
      allowParallelRun: true,
      routineId: "c",
      inbound: { routineId: "c", runFirst: "gh run list", eventEnv: { EVENT_NAME: "push" } },
    });
    expect(calls[1]!.clientNonce).not.toBe(calls[0]!.clientNonce);
  });

  it("answers ignored when every own delivery lost its claim", async () => {
    const d = deps(
      vi.fn(async () => {
        throw new SendClaimLostError();
      }),
    );
    await expect(
      deliverRoutineEvent(d, target, {
        prompt: "event",
        source: "github",
        eventEnv: {},
        routines: [routine("a", { gitEventFilter: "failed_ci" })],
        claim: () => async () => false,
      }),
    ).resolves.toEqual({ ok: true, ignored: true });
  });
});

describe("repairsStoppedNote", () => {
  it("says repairs stopped and what starts them again", () => {
    expect(repairsStoppedNote(12)).toBe(
      "Repairs for pull request #12 stopped after 3 tries. A new commit starts them again.",
    );
  });
});
