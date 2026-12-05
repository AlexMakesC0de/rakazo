import { z } from "zod";
import { readJsonColumn } from "../database/json-column.js";

/** What a run-first command did: its output, redacted, and how it ended. */
export const RunFirstResultSchema = z.object({
  stdout: z.string(),
  stderr: z.string(),
  /** Null when it never exited: a timeout or a failure to run. */
  exitCode: z.number().int().nullable(),
  status: z.enum(["done", "nothing_to_do", "timed_out", "failed"]),
  /** Why it timed out or failed, redacted. */
  reason: z.string().optional(),
});
export type RunFirstResult = z.infer<typeof RunFirstResultSchema>;

/**
 * Saved on the task of a routine's own delivery or scheduled run. The command is the one the
 * routine had when the event arrived, so an edit afterwards does not change what runs.
 */
export const TaskInboundSchema = z.object({
  routineId: z.string(),
  runFirst: z.string().optional(),
  /** Variables set only for the command, never shown to the model. */
  eventEnv: z.record(z.string(), z.string()),
  runFirstResult: RunFirstResultSchema.optional(),
});
export type TaskInbound = z.infer<typeof TaskInboundSchema>;

/** A task's inbound data, null when it has none. A row in another shape is refused. */
export function readTaskInbound(value: unknown, taskId: string): TaskInbound | null {
  if (value === null || value === undefined) return null;
  return readJsonColumn(
    TaskInboundSchema,
    value,
    { table: "tasks", column: "inbound", id: taskId },
    "reject",
  );
}
