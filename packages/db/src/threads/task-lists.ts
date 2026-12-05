import type { PlanStep } from "@rakazo/contracts";
import { PlanStepSchema } from "@rakazo/contracts";
import { z } from "zod";
import type { Prisma, PrismaClient } from "../database/client.js";
import {
  JsonColumnMismatchError,
  readJsonColumn,
  reportJsonColumnOnce,
} from "../database/json-column.js";

export type TaskListState = "open" | "done" | "cleared";

const StepsSchema = z.array(PlanStepSchema);

/** What a list's steps make it: an empty list is dropped, a fully completed one is done. */
export function taskListState(steps: readonly PlanStep[]): TaskListState {
  if (steps.length === 0) return "cleared";
  return steps.every((step) => step.status === "completed") ? "done" : "open";
}

type Db = PrismaClient | Prisma.TransactionClient;

/** The bot's open list in this chat. A row that fails its schema is reported and left out. */
export async function loadOpenTaskList(db: Db, botId: string, threadId: string) {
  const row = await db.taskList.findFirst({
    where: { botId, threadId, state: "open" },
    select: { id: true, steps: true, rootMessageId: true, createdAt: true },
  });
  if (!row) return null;
  const at = { table: "task_lists", column: "steps", id: row.id };
  try {
    return {
      id: row.id,
      rootMessageId: row.rootMessageId,
      createdAt: row.createdAt,
      steps: readJsonColumn(StepsSchema, row.steps, at, "reject"),
    };
  } catch (error) {
    if (!(error instanceof JsonColumnMismatchError)) throw error;
    reportJsonColumnOnce("Task list steps do not match their schema; not carried", at);
    return null;
  }
}

/**
 * The bot's list for this chat after an update_plan call: the open list is replaced, or a new
 * one starts. A cleared update with no open list writes nothing.
 */
export async function saveTaskList(
  tx: Prisma.TransactionClient,
  input: {
    spaceId: string;
    botId: string;
    threadId: string;
    rootMessageId: string;
    steps: PlanStep[];
  },
): Promise<void> {
  const state = taskListState(input.steps);
  // Two saves for one bot and chat would otherwise both find no open list and both create one.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`task-list:${input.botId}:${input.threadId}`}, 0))`;
  const open = await tx.taskList.findFirst({
    where: { botId: input.botId, threadId: input.threadId, state: "open" },
    select: { id: true },
  });
  if (open) {
    await tx.taskList.update({
      where: { id: open.id },
      data: { steps: input.steps, state, rootMessageId: input.rootMessageId },
    });
    return;
  }
  if (state === "cleared") return;
  await tx.taskList.create({ data: { ...input, steps: input.steps, state } });
}

/** A later run picks up the open list: it now serves that run's root. */
export async function carryTaskList(db: Db, listId: string, rootMessageId: string): Promise<void> {
  await db.taskList.update({ where: { id: listId }, data: { rootMessageId } });
}

/** The state of the bot's latest list for any of these roots, in any chat; null when it kept none. */
export async function latestTaskListState(
  db: Db,
  botId: string,
  rootMessageIds: readonly string[],
): Promise<TaskListState | null> {
  const row = await db.taskList.findFirst({
    where: { botId, rootMessageId: { in: [...rootMessageIds] } },
    orderBy: { updatedAt: "desc" },
    select: { state: true },
  });
  const state = row?.state;
  return state === "open" || state === "done" || state === "cleared" ? state : null;
}
