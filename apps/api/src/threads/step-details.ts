import { ToolHistorySchema } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { readJsonColumn } from "@rakazo/db";

/**
 * The kept tool calls of one bot reply, for the person who started its run. Same rule as
 * `withOwnToolHistory`: anyone else, or a reply whose run is gone, is refused.
 */
export async function loadStepDetails(
  prisma: PrismaClient,
  threadId: string,
  messageId: string,
  viewerId: string,
) {
  const message = await prisma.message.findFirst({
    where: { id: messageId, threadId, role: "bot" },
    select: { runId: true, toolHistory: true },
  });
  if (!message) throw new ClientError("NOT_FOUND", "Message not found");
  const run = message.runId
    ? await prisma.run.findFirst({ where: { id: message.runId }, select: { userId: true } })
    : null;
  if (run?.userId !== viewerId) {
    throw new ClientError("FORBIDDEN", "Only the person who started this run can see its steps");
  }
  if (!message.toolHistory) return { steps: [] };
  const history = readJsonColumn(
    ToolHistorySchema,
    JSON.parse(message.toolHistory),
    { table: "messages", column: "toolHistory", id: messageId },
    "reject",
  );
  return { steps: history.steps };
}
