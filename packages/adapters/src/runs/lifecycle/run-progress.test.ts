import { describe, expect, it, vi } from "vitest";

vi.mock("@rakazo/db", async (orig) => ({
  ...(await orig()),
  loadOpenTaskList: vi.fn(),
  carryTaskList: vi.fn(),
}));

import { carryTaskList, loadOpenTaskList } from "@rakazo/db";
import { restoreReply, snapshotReply } from "../assembly/reply-snapshot.js";
import { createReplyState } from "./run-progress.js";

const deps = { prisma: { message: { findMany: vi.fn().mockResolvedValue([]) } } } as never;
const run = (over: Record<string, unknown>) =>
  ({
    id: "run_2",
    botId: "b1",
    threadId: "t1",
    trigger: "user",
    rootMessageId: "root_2",
    startedAt: null,
    ...over,
  }) as never;
const steps = [
  { content: "a", status: "completed" },
  { content: "b", status: "pending" },
];

describe("createReplyState carrying the bot's list", () => {
  it("seeds the plan from the open list and moves it to this run's root", async () => {
    vi.mocked(loadOpenTaskList).mockResolvedValue({
      id: "l1",
      rootMessageId: "root_1",
      steps,
    } as never);
    const reply = await createReplyState(deps, run({}), []);
    expect(loadOpenTaskList).toHaveBeenCalledWith(expect.anything(), "b1", "t1");
    expect(reply.plan).toEqual(steps);
    expect(reply.carriedPlan).toEqual(steps);
    expect(carryTaskList).toHaveBeenCalledWith(expect.anything(), "l1", "root_2");
  });

  it("leaves the root alone when the list already serves this run's root", async () => {
    vi.mocked(carryTaskList).mockClear();
    vi.mocked(loadOpenTaskList).mockResolvedValue({
      id: "l1",
      rootMessageId: "root_2",
      steps,
    } as never);
    const reply = await createReplyState(deps, run({}), []);
    expect(reply.plan).toEqual(steps);
    expect(carryTaskList).not.toHaveBeenCalled();
  });

  it("carries nothing into a run without a root, a helper or a background run", async () => {
    vi.mocked(loadOpenTaskList).mockClear();
    await createReplyState(deps, run({ rootMessageId: null }), []);
    await createReplyState(deps, run({ trigger: "helper" }), []);
    await createReplyState(deps, run({ trigger: "tickets" }), []);
    expect(loadOpenTaskList).not.toHaveBeenCalled();
  });

  it("starts without a plan when the bot has no open list", async () => {
    vi.mocked(loadOpenTaskList).mockResolvedValue(null);
    const reply = await createReplyState(deps, run({}), []);
    expect(reply.plan).toBeUndefined();
    expect(reply.carriedPlan).toBeUndefined();
  });

  it("lets a turn resumed after a pause go on with the plan it saved", async () => {
    const saved = [{ content: "c", status: "in_progress" }];
    vi.mocked(loadOpenTaskList).mockResolvedValue({
      id: "l1",
      rootMessageId: "root_2",
      steps,
    } as never);
    const paused = await createReplyState(deps, run({}), []);
    paused.plan = saved as never;
    const resumed = await createReplyState(deps, run({}), []);
    restoreReply(resumed, JSON.parse(JSON.stringify(snapshotReply(paused))), "run_2");
    expect(resumed.plan).toEqual(saved);
  });
});
