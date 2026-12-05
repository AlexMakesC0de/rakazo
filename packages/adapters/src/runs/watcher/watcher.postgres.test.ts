import { randomUUID } from "node:crypto";
import { runContinueJob, watcherCheckJobKey } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  carryTaskList,
  createDb,
  createPool,
  provisionMessagingIdentity,
  runAsSystem,
  saveTaskList,
} from "@rakazo/db";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../wakeups/wakeup.js";
import { checkStalledRun } from "./watcher-check.js";

// Needs DATABASE_URL as the runtime login and DATABASE_MIGRATION_URL as the owner, as
// `pnpm test:integration` provides; Graphile's schema is installed by the migration.
const url = process.env.DATABASE_URL;
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && url && ownerUrl ? describe : describe.skip;

describePostgres("unstick watcher (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let owner: Pool;
  let system: PrismaClient;
  let jobs: GraphileJobPublisher;
  let userId: string;
  let spaceId: string;
  let botId: string;
  let threadId: string;
  const address = `watcher-${randomUUID()}`;
  let seq = 9100;

  beforeAll(async () => {
    db = createDb(url!);
    owner = createPool(ownerUrl!);
    system = asSystem(db.prisma);
    jobs = new GraphileJobPublisher(db.pool);
    ({ userId, spaceId, botId, threadId } = await runAsSystem("watcher fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "telegram", address }),
    ));
  });

  afterAll(async () => {
    if (system) {
      await system.messagingIdentity.deleteMany({ where: { address } });
      if (spaceId) await system.organization.deleteMany({ where: { id: spaceId } });
      if (userId) await system.user.deleteMany({ where: { id: userId } });
    }
    await jobs?.close();
    await owner?.end();
    if (db) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  async function job(key: string) {
    const { rows } = await owner.query<{ run_at: Date; identifier: string }>(
      `select jobs.run_at, tasks.identifier
       from graphile_worker._private_jobs as jobs
       join graphile_worker._private_tasks as tasks on tasks.id = jobs.task_id
       where jobs.key = $1`,
      [key],
    );
    return rows[0];
  }

  async function rootedRun(status = "running", on = { botId, threadId }) {
    const root = await system.message.create({
      data: {
        threadId: on.threadId,
        seq: seq++,
        role: "user",
        authorUserId: userId,
        blocks: [{ kind: "text", text: "Fix the login redirect\nIt loops" }],
      },
    });
    const task = await system.task.create({
      data: { spaceId, ...on, userId, prompt: "x", status: "queued" },
    });
    return system.run.create({
      data: {
        spaceId,
        ...on,
        userId,
        taskId: task.id,
        status,
        trigger: "user",
        sourceMessageId: root.id,
      },
    });
  }

  const newBot = (name: string) =>
    system.bot.create({
      data: { spaceId, userId, name, color: "ink", thread: { create: { spaceId, userId } } },
      include: { thread: true },
    });

  it("schedules one check as a run with a root completes or fails, and none for a helper or a rootless run", async () => {
    const run = await rootedRun();
    await system.run.update({ where: { id: run.id }, data: { status: "completed" } });
    const check = await job(watcherCheckJobKey(run.id));
    expect(check?.identifier).toBe("watcher.check");
    expect(check!.run_at.getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);

    const failed = await rootedRun();
    await system.run.update({ where: { id: failed.id }, data: { status: "failed" } });
    expect((await job(watcherCheckJobKey(failed.id)))!.run_at.getTime()).toBeGreaterThan(
      Date.now() + 14 * 60_000,
    );

    const helper = await rootedRun();
    await system.run.update({ where: { id: helper.id }, data: { trigger: "helper" } });
    await system.run.update({ where: { id: helper.id }, data: { status: "completed" } });
    expect(await job(watcherCheckJobKey(helper.id))).toBeUndefined();

    const task = await system.task.create({
      data: { spaceId, botId, threadId, userId, prompt: "x", status: "queued" },
    });
    const rootless = await system.run.create({
      data: {
        spaceId,
        botId,
        threadId,
        userId,
        taskId: task.id,
        status: "running",
        trigger: "routine",
      },
    });
    await system.run.update({ where: { id: rootless.id }, data: { status: "completed" } });
    expect(await job(watcherCheckJobKey(rootless.id))).toBeUndefined();
  });

  it("writes one nudge row and queues one watcher_nudge run, and a second check adds nothing", async () => {
    const run = await rootedRun();
    await system.$transaction((tx) =>
      saveTaskList(tx, {
        spaceId,
        botId,
        threadId,
        rootMessageId: run.rootMessageId!,
        steps: [
          { content: "Read the issue", status: "completed" },
          { content: "Run the auth tests", status: "pending" },
        ],
      }),
    );
    await system.run.update({ where: { id: run.id }, data: { status: "completed" } });
    const deps = { prisma: system, jobs, events: { notify: vi.fn(async () => undefined) } };
    const later = new Date(Date.now() + 11 * 60_000);

    const first = await checkStalledRun(deps, run.id, later);
    expect(first.status).toBe("nudged");
    const nudge = await system.run.findUniqueOrThrow({
      where: { id: first.runId! },
      include: { sourceMessage: true, task: true },
    });
    expect(nudge).toMatchObject({
      trigger: "watcher_nudge",
      status: "queued",
      rootMessageId: run.rootMessageId,
      clientNonce: `watcher-nudge:${run.id}`,
    });
    expect(nudge.sourceMessage?.role).toBe("system");
    expect(nudge.task.prompt).toContain('Next step (your own note): "Run the auth tests"');
    expect(await system.watcherNudge.count({ where: { stalledRunId: run.id } })).toBe(1);

    expect((await checkStalledRun(deps, run.id, later)).status).toBe("skipped");
    expect(await system.watcherNudge.count({ where: { stalledRunId: run.id } })).toBe(1);
    expect(
      await system.run.count({
        where: { trigger: "watcher_nudge", rootMessageId: run.rootMessageId },
      }),
    ).toBe(1);
  });

  it("checks a waited-on bot under every root the list served, not only the latest", async () => {
    const asker = await newBot("Asker");
    const scout = await newBot("Scout");
    const on = { botId: asker.id, threadId: asker.thread!.id };
    const first = await rootedRun("running", on);
    const r1 = first.rootMessageId!;
    await system.$transaction((tx) =>
      saveTaskList(tx, {
        spaceId,
        ...on,
        rootMessageId: r1,
        steps: [
          { content: "Ask Scout for prices", status: "completed" },
          {
            content: "Compare prices",
            status: "blocked",
            waitingOn: { kind: "bot", botId: scout.id },
            reason: "Waiting on Scout",
          },
        ],
      }),
    );
    const scoutTask = await system.task.create({
      data: {
        spaceId,
        botId: scout.id,
        threadId: scout.thread!.id,
        userId,
        prompt: "x",
        status: "queued",
      },
    });
    const scoutRun = await system.run.create({
      data: {
        spaceId,
        botId: scout.id,
        threadId: scout.thread!.id,
        userId,
        taskId: scoutTask.id,
        status: "running",
        trigger: "follow_up",
        rootMessageId: r1,
      },
    });
    await system.run.update({ where: { id: first.id }, data: { status: "completed" } });
    const news = await rootedRun("running", on);
    const list = await system.taskList.findFirstOrThrow({ where: { ...on, state: "open" } });
    await carryTaskList(system, list.id, news.rootMessageId!);
    await system.run.update({ where: { id: news.id }, data: { status: "completed" } });
    const deps = { prisma: system, jobs, events: { notify: vi.fn(async () => undefined) } };
    const later = new Date(Date.now() + 11 * 60_000);

    expect((await checkStalledRun(deps, news.id, later)).status).toBe("skipped");

    await system.run.update({ where: { id: scoutRun.id }, data: { status: "completed" } });
    await system.$transaction((tx) =>
      saveTaskList(tx, {
        spaceId,
        botId: scout.id,
        threadId: scout.thread!.id,
        rootMessageId: r1,
        steps: [{ content: "Find prices", status: "completed" }],
      }),
    );
    expect((await checkStalledRun(deps, news.id, later)).status).toBe("nudged");
    expect(
      await system.watcherNudge.findUnique({ where: { stalledRunId: news.id } }),
    ).toMatchObject({ action: "peer_finished" });
  });

  it("waits for a send holding the chat and then leaves the nudge to the newer run", async () => {
    const bot = await newBot("Racer");
    const on = { botId: bot.id, threadId: bot.thread!.id };
    const run = await rootedRun("running", on);
    await system.$transaction((tx) =>
      saveTaskList(tx, {
        spaceId,
        ...on,
        rootMessageId: run.rootMessageId!,
        steps: [{ content: "Run the auth tests", status: "pending" }],
      }),
    );
    await system.run.update({ where: { id: run.id }, data: { status: "completed" } });
    const deps = { prisma: system, jobs, events: { notify: vi.fn(async () => undefined) } };
    const later = new Date(Date.now() + 11 * 60_000);

    let check: Promise<{ status: string }> | undefined;
    await system.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM threads WHERE id = ${on.threadId} FOR UPDATE`;
        check = checkStalledRun(deps, run.id, later);
        let settled = false;
        void check.finally(() => {
          settled = true;
        });
        await vi.waitFor(async () => {
          const { rows } = await owner.query("select 1 from pg_locks where not granted");
          expect(settled || rows.length > 0).toBe(true);
        });
        const task = await tx.task.create({
          data: { spaceId, ...on, userId, prompt: "x", status: "queued" },
        });
        await tx.run.create({
          data: { spaceId, ...on, userId, taskId: task.id, status: "queued", trigger: "user" },
        });
      },
      { timeout: 20_000 },
    );

    expect((await check!).status).toBe("skipped");
    expect(await system.watcherNudge.count({ where: { stalledRunId: run.id } })).toBe(0);
  });

  it("wakes the nudge run even when the chat notification fails", async () => {
    const bot = await newBot("Waker");
    const on = { botId: bot.id, threadId: bot.thread!.id };
    const run = await rootedRun("running", on);
    await system.$transaction((tx) =>
      saveTaskList(tx, {
        spaceId,
        ...on,
        rootMessageId: run.rootMessageId!,
        steps: [{ content: "Run the auth tests", status: "pending" }],
      }),
    );
    await system.run.update({ where: { id: run.id }, data: { status: "completed" } });
    const enqueue = vi.fn(async () => undefined);
    const deps = {
      prisma: system,
      jobs: { enqueue },
      events: {
        notify: vi.fn(async () => {
          throw new Error("notify down");
        }),
      },
    };

    const outcome = await checkStalledRun(deps, run.id, new Date(Date.now() + 11 * 60_000));
    expect(outcome.status).toBe("nudged");
    expect(enqueue).toHaveBeenCalledWith(runContinueJob(outcome.runId!));
  });
});
