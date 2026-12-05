import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem } from "../database/row-security.js";
import { provisionMessagingIdentity } from "../messaging/messaging.js";
import { sendUserMessage } from "./events.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && databaseUrl ? describe : describe.skip;

describePostgres("a routine's own delivery (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let close: () => Promise<void>;
  let ids: { userId: string; spaceId: string; botId: string; threadId: string } | undefined;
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

  it("starts a run of the routine beside a busy chat and saves its inbound data", () =>
    runAsSystem("test", async () => {
      const owner = ids!;
      const routine = await system.routine.create({
        data: {
          spaceId: owner.spaceId,
          botId: owner.botId,
          userId: owner.userId,
          threadId: owner.threadId,
          name: "Repair CI",
          prompt: "Fix it.",
          crons: [],
          githubEnabled: true,
        },
      });
      const busy = await sendUserMessage(prisma, {
        ...owner,
        blocks: [{ kind: "text", text: "Busy" }],
        prompt: "Busy",
        trigger: "user",
      });
      const inbound = {
        routineId: routine.id,
        runFirst: "gh run list",
        eventEnv: { EVENT_NAME: "workflow_run" },
      };
      const sent = await sendUserMessage(prisma, {
        ...owner,
        blocks: [{ kind: "text", text: "CI failed" }],
        prompt: "CI failed",
        trigger: "webhook",
        allowParallelRun: true,
        routineId: routine.id,
        inbound,
      });
      expect(busy.runId).not.toBeNull();
      const run = await system.run.findUniqueOrThrow({ where: { id: sent.runId! } });
      expect(run).toMatchObject({ routineId: routine.id, trigger: "webhook" });
      const task = await system.task.findUniqueOrThrow({
        where: { id: run.taskId },
        select: { inbound: true },
      });
      expect(task.inbound).toEqual(inbound);
      const [sealed] = await system.$queryRaw<Array<{ inbound: unknown }>>`
        SELECT inbound FROM tasks WHERE id = ${run.taskId}`;
      expect(JSON.stringify(sealed?.inbound)).not.toContain("gh run list");
    }));
});
