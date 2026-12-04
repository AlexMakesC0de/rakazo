import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem } from "../database/row-security.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { clearThread } from "./events.js";
import { loadOpenTaskList, saveTaskList } from "./task-lists.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

describePostgres("run roots and task lists (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let provisioned = false;
  let userId: string;
  let spaceId: string;
  let botId: string;
  let threadId: string;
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
    ({ userId, spaceId, botId, threadId } = await runAsSystem("test fixture", () =>
      provisionMessagingIdentity(prisma, { provider: "sendblue", address }),
    ));
    provisioned = true;
  });

  afterAll(async () => {
    try {
      if (prisma && provisioned) {
        await system.messagingIdentity.deleteMany({ where: { provider: "sendblue", address } });
        await system.organization.deleteMany({ where: { id: spaceId } });
        await system.user.deleteMany({ where: { id: userId } });
      }
    } finally {
      await close?.();
    }
  });

  async function createRun(data: Partial<Prisma.RunUncheckedCreateInput> & { trigger: string }) {
    const task = await system.task.create({
      data: { spaceId, botId, threadId, userId, prompt: "x", status: "queued" },
    });
    return system.run.create({
      data: { spaceId, botId, threadId, userId, taskId: task.id, status: "queued", ...data },
    });
  }

  it("gives a run the owner's message as its root", async () => {
    const message = await system.message.create({
      data: { threadId, seq: 9001, role: "user", blocks: [], authorUserId: userId },
    });
    const run = await createRun({ trigger: "user", sourceMessageId: message.id });
    expect(run.rootMessageId).toBe(message.id);
  });

  it("gives no root to a message nobody owns", async () => {
    const message = await system.message.create({
      data: { threadId, seq: 9002, role: "user", blocks: [] },
    });
    const run = await createRun({ trigger: "bot_message", sourceMessageId: message.id });
    expect(run.rootMessageId).toBeNull();
  });

  it("gives a retry the failed run's root", async () => {
    const failed = await createRun({ trigger: "bot_message", rootMessageId: "root_1" });
    const retry = await createRun({ trigger: "bot_message", retryOfRunId: failed.id });
    expect(retry.rootMessageId).toBe("root_1");
  });

  it("gives a helper's result its parent's root", async () => {
    const parent = await createRun({ trigger: "user", rootMessageId: "root_2" });
    const helper = await createRun({ trigger: "helper", delegatedFromRunId: parent.id });
    const result = await createRun({ trigger: "helper_result", delegatedFromRunId: helper.id });
    expect(helper.rootMessageId).toBeNull();
    expect(result.rootMessageId).toBe("root_2");
  });

  it("keeps one open list per bot and chat, replaced on each save", async () => {
    await system.$transaction((tx) =>
      saveTaskList(tx, {
        spaceId,
        botId,
        threadId,
        rootMessageId: "root_a",
        steps: [{ content: "a", status: "pending" }],
      }),
    );
    await system.$transaction((tx) =>
      saveTaskList(tx, {
        spaceId,
        botId,
        threadId,
        rootMessageId: "root_b",
        steps: [{ content: "b", status: "in_progress" }],
      }),
    );
    const open = await loadOpenTaskList(system, botId, threadId);
    expect(open?.steps).toEqual([{ content: "b", status: "in_progress" }]);
    expect(open?.rootMessageId).toBe("root_b");
    expect(await system.taskList.count({ where: { botId, threadId } })).toBe(1);
  });

  it("keeps one open list when two saves start one at the same time", async () => {
    await system.taskList.deleteMany({ where: { botId, threadId } });
    const save = (tx: Prisma.TransactionClient, content: string) =>
      saveTaskList(tx, {
        spaceId,
        botId,
        threadId,
        rootMessageId: "root_e",
        steps: [{ content, status: "pending" }],
      });
    let second: Promise<void> | undefined;
    try {
      await system.$transaction(
        async (tx) => {
          await save(tx, "first");
          // The second save starts before the first commits and waits on it.
          second = system.$transaction((other) => save(other, "second"));
          await expect
            .poll(async () => {
              const [row] = await system.$queryRaw<{ waiting: bigint }[]>`
                SELECT count(*) AS waiting FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'
                  AND (query LIKE '%pg_advisory_xact_lock%' OR query LIKE '%task_lists%')`;
              return Number(row?.waiting ?? 0);
            })
            .toBeGreaterThan(0);
        },
        { timeout: 15_000 },
      );
      await expect(second).resolves.toBeUndefined();
    } finally {
      await second;
    }
    const open = await loadOpenTaskList(system, botId, threadId);
    expect(open?.steps).toEqual([{ content: "second", status: "pending" }]);
    expect(await system.taskList.count({ where: { botId, threadId, state: "open" } })).toBe(1);
  });

  it("closes the list when it is done or cleared", async () => {
    await system.$transaction((tx) =>
      saveTaskList(tx, { spaceId, botId, threadId, rootMessageId: "root_b", steps: [] }),
    );
    expect(await loadOpenTaskList(system, botId, threadId)).toBeNull();
  });

  it("stores the steps sealed", async () => {
    await system.$transaction((tx) =>
      saveTaskList(tx, {
        spaceId,
        botId,
        threadId,
        rootMessageId: "root_c",
        steps: [{ content: "secret plan", status: "pending" }],
      }),
    );
    const raw = await system.$queryRaw<
      Array<{ steps: unknown }>
    >`SELECT steps FROM task_lists WHERE "botId" = ${botId} AND state = 'open'`;
    expect(JSON.stringify(raw[0]?.steps)).not.toContain("secret plan");
  });

  it("drops the chat's lists when the chat is cleared", async () => {
    await system.$transaction((tx) =>
      saveTaskList(tx, {
        spaceId,
        botId,
        threadId,
        rootMessageId: "root_d",
        steps: [{ content: "d", status: "pending" }],
      }),
    );
    await clearThread(system, { spaceId, threadId, botId });
    expect(await system.taskList.count({ where: { threadId } })).toBe(0);
  });
});
