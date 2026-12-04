import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Prisma, PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem } from "../database/row-security.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";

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
});
