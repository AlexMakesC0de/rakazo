import { botCommitEmail } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createThreadEvents,
  provisionMessagingIdentity,
  runAsSystem,
} from "@rakazo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FailedCiDelivery } from "./github-webhook.js";
import type { InboundRoutine } from "./routine-delivery.js";
import {
  deliverRoutineEvent,
  INBOUND_ROUTINE_SELECT,
  repairLimits,
  repairsStoppedNote,
} from "./routine-delivery.js";
import type { InboundTarget, WebhookDeps } from "./webhook-inbound.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

describePostgres("CI repair limits on real deliveries (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let ids: { userId: string; spaceId: string; botId: string; threadId: string };
  let deps: Pick<WebhookDeps, "prisma" | "events" | "jobs">;
  let target: InboundTarget;
  let routine: InboundRoutine;
  const address = `+1555${Math.floor(Math.random() * 9_000_000 + 1_000_000)}`;

  beforeAll(async () => {
    const db = createDb(databaseUrl!);
    prisma = db.prisma;
    system = asSystem(prisma);
    close = async () => {
      try {
        await db.prisma.$disconnect();
      } finally {
        await db.pool.end();
      }
    };
    ids = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "sendblue", address }),
    ).then(({ userId, spaceId, botId, threadId }) => ({ userId, spaceId, botId, threadId }));
    deps = {
      prisma,
      events: createThreadEvents(prisma),
      jobs: { enqueue: vi.fn(async () => undefined) },
    } as unknown as typeof deps;
    target = {
      bot: { id: ids.botId, spaceId: ids.spaceId, userId: ids.userId },
      threadId: ids.threadId,
    };
  });

  afterAll(async () => {
    try {
      if (ids) {
        await system.messagingIdentity.deleteMany({ where: { provider: "sendblue", address } });
        await system.organization.deleteMany({ where: { id: ids.spaceId } });
        await system.user.deleteMany({ where: { id: ids.userId } });
      }
    } finally {
      await close?.();
    }
  });

  beforeEach(async () => {
    routine = await runAsSystem("test", () =>
      system.routine.create({
        data: {
          ...ids,
          name: "Repair CI",
          prompt: "Fix it.",
          crons: [],
          githubEnabled: true,
          gitEventFilter: "failed_ci",
        },
        select: INBOUND_ROUTINE_SELECT,
      }),
    );
  });

  let next = 0;
  const head = () => `${(++next).toString(16)}`.padStart(40, "0");

  /** One signed GitHub delivery as the route runs it; `body` stands for its raw bytes. */
  const deliver = (headSha: string, body: string, byBot = false, rerunNumber = 1) => {
    const failed: FailedCiDelivery = {
      repository: "acme/shop",
      runId: 7,
      rerunNumber,
      headSha,
      conclusion: "failure",
      pullRequests: [12],
      ...(byBot ? { headCommitEmail: botCommitEmail(ids.botId) } : {}),
    };
    const limits = repairLimits(deps, target, failed);
    return runAsSystem("test", () =>
      deliverRoutineEvent(deps, target, {
        prompt: `CI failed on ${headSha}`,
        routines: [routine],
        source: "github",
        idempotencyKey: body,
        eventEnv: { EVENT_NAME: "workflow_run" },
        claim: limits.claim,
      }).then(async (answer) => {
        await limits.noteStops();
        return answer;
      }),
    );
  };
  const routineRuns = () =>
    runAsSystem("test", () =>
      system.run.findMany({ where: { routineId: routine.id }, select: { id: true, status: true } }),
    );
  const stopNotes = () =>
    runAsSystem("test", () =>
      system.message.findMany({
        where: { threadId: ids.threadId, role: "system" },
        select: { blocks: true },
      }),
    ).then((rows) =>
      rows.filter((row) => JSON.stringify(row.blocks).includes(repairsStoppedNote(12))),
    );

  it("starts one run when two deliveries of one failing commit arrive at once", async () => {
    const sha = head();
    const answers = await Promise.all([
      deliver(sha, `workflow-a:${sha}`),
      deliver(sha, `workflow-b:${sha}`),
    ]);
    expect(answers.filter((answer) => "runId" in answer && answer.runId)).toHaveLength(1);
    expect(answers).toContainEqual({ ok: true, ignored: true });
    expect(await routineRuns()).toHaveLength(1);
  });

  it("posts the stop note once however many stopped deliveries arrive", async () => {
    const notesBefore = (await stopNotes()).length;
    await deliver(head(), "person");
    await deliver(head(), "bot-1", true);
    await deliver(head(), "bot-2", true);
    const stoppedSha = head();
    const answers = await Promise.all([
      deliver(stoppedSha, "bot-3a", true),
      deliver(stoppedSha, "bot-3b", true),
    ]);
    expect(answers).toEqual([
      { ok: true, ignored: true },
      { ok: true, ignored: true },
    ]);
    expect(await deliver(stoppedSha, "bot-3a", true)).toEqual({ ok: true, ignored: true });
    expect(await deliver(head(), "bot-4", true)).toEqual({ ok: true, ignored: true });
    expect((await stopNotes()).length - notesBefore).toBe(1);
    expect(await routineRuns()).toHaveLength(3);
  });

  it("counts reruns of a person's commit toward the streak and notes the stop once", async () => {
    const notesBefore = (await stopNotes()).length;
    const runsBefore = (await routineRuns()).length;
    const sha = head();
    await deliver(sha, "person-rerun-1");
    await deliver(sha, "person-rerun-2", false, 2);
    await deliver(sha, "person-rerun-3", false, 3);
    expect(await deliver(sha, "person-rerun-4", false, 4)).toEqual({ ok: true, ignored: true });
    expect(await deliver(sha, "person-rerun-5", false, 5)).toEqual({ ok: true, ignored: true });
    expect((await routineRuns()).length - runsBefore).toBe(3);
    expect((await stopNotes()).length - notesBefore).toBe(1);
  });

  it("cancels the run on an older head when a newer head fails", async () => {
    const older = await deliver(head(), "older");
    const newer = await deliver(head(), "newer");
    const runs = await routineRuns();
    const status = (runId: unknown) => runs.find((run) => run.id === runId)?.status;
    expect("runId" in older && status(older.runId)).toBe("cancelled");
    expect("runId" in newer && status(newer.runId)).toBe("queued");
    const events = await runAsSystem("test", () =>
      system.event.findMany({
        where: { runId: "runId" in older ? older.runId! : "", type: "run.cancelled" },
        select: { payload: true },
      }),
    );
    expect(events).toEqual([{ payload: { reason: "superseded" } }]);
  });
});
