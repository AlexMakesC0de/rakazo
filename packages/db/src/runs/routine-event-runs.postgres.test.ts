import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem } from "../database/row-security.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { claimRoutineEventRun, noteRoutineRepairsStopped } from "./routine-event-runs.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

describePostgres("routine event runs (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let ids: { userId: string; spaceId: string; botId: string; threadId: string };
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
    const { userId, spaceId, botId, threadId } = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "sendblue", address }),
    );
    ids = { userId, spaceId, botId, threadId };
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

  let routineId: string;
  let next = 0;
  const head = () => `${(++next).toString(16)}`.padStart(40, "0");
  const key = () => ({ routineId, repository: "acme/shop", pullRequest: 12 });

  beforeEach(async () => {
    const routine = await runAsSystem("test", () =>
      system.routine.create({
        data: { ...ids, name: "Repair CI", prompt: "Fix it.", crons: [], githubEnabled: true },
      }),
    );
    routineId = routine.id;
  });

  /** One delivery's claim, in its own transaction, as sendUserMessage runs it. */
  const claim = (
    headSha: string,
    botCommit: boolean,
    rerunNumber = 1,
    runId: string | null = null,
  ) =>
    runAsSystem("test", () =>
      prisma.$transaction((tx) =>
        claimRoutineEventRun(
          tx,
          { spaceId: ids.spaceId, ...key(), headSha, rerunNumber, botCommit },
          runId,
        ),
      ),
    );

  it("starts one run per failing commit and another for a rerun", async () => {
    const sha = head();
    expect(await claim(sha, false)).toBe("started");
    expect(await claim(sha, false)).toBe("duplicate");
    expect(await claim(sha, false, 2)).toBe("started");
  });

  it("stops after three repair runs since a person's commit, and a person's commit resets", async () => {
    expect(await claim(head(), false)).toBe("started");
    expect(await claim(head(), true)).toBe("started");
    expect(await claim(head(), true)).toBe("started");
    expect(await claim(head(), true)).toBe("stopped");
    expect(await runAsSystem("test", () => noteRoutineRepairsStopped(prisma, key()))).toBe(true);
    expect(await runAsSystem("test", () => noteRoutineRepairsStopped(prisma, key()))).toBe(false);
    expect(await claim(head(), false)).toBe("started");
  });

  it("cancels the active repair of an older head", async () => {
    const task = await runAsSystem("test", () =>
      system.task.create({ data: { ...ids, prompt: "Fix", status: "queued" } }),
    );
    const older = await runAsSystem("test", () =>
      system.run.create({
        data: { ...ids, taskId: task.id, status: "queued", trigger: "webhook", routineId },
      }),
    );
    expect(await claim(head(), false, 1, older.id)).toBe("started");
    expect(await claim(head(), false)).toBe("started");
    const cancelled = await runAsSystem("test", () =>
      system.run.findUniqueOrThrow({ where: { id: older.id } }),
    );
    expect(cancelled.status).toBe("cancelled");
    const events = await runAsSystem("test", () =>
      system.event.findMany({ where: { runId: older.id, type: "run.cancelled" } }),
    );
    expect(events.map((event) => event.payload)).toEqual([{ reason: "superseded" }]);
  });

  it("forgets rows older than thirty days", async () => {
    const old = head();
    await claim(old, false);
    await runAsSystem("test", () =>
      system.routineEventRun.updateMany({
        where: { headSha: old },
        data: { createdAt: new Date(Date.now() - 31 * 24 * 60 * 60_000) },
      }),
    );
    await claim(head(), false);
    expect(
      await runAsSystem("test", () => system.routineEventRun.count({ where: { headSha: old } })),
    ).toBe(0);
  });
});
