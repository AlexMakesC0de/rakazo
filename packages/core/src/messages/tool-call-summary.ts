import { sliceWellFormed } from "../primitives/utf8.js";

export const TOOL_CALL_SUMMARY_MAX_CHARS = 300;

const SUMMARY_FIELDS = ["command", "url", "query", "path", "name", "question", "task"] as const;

export function toolCallSummary(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  const field = SUMMARY_FIELDS.find((key) => typeof record[key] === "string" && record[key]);
  const raw = field
    ? (record[field] as string)
    : Object.keys(record).length
      ? JSON.stringify(record)
      : "";
  const line = raw.replace(/\s*\n\s*/g, " ").trim();
  return line.length > TOOL_CALL_SUMMARY_MAX_CHARS
    ? `${sliceWellFormed(line, TOOL_CALL_SUMMARY_MAX_CHARS - 1)}…`
    : line;
}
