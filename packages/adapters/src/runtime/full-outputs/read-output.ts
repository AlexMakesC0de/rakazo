import { getLogger } from "@rakazo/logging";
import {
  FULL_OUTPUT_GONE,
  READ_OUTPUT_REVERSED,
  readOutputLinesHeader,
  readOutputMatchesHeader,
  readOutputNext,
  readOutputNoMatches,
  readOutputPastEnd,
} from "../context/runtime-context.prompt.js";
import { clipToolResultText, TOOL_RESULT_TEXT_LIMIT } from "../pi/pi-runtime-limits.js";
import type { FullOutputRef, FullOutputs } from "./full-outputs.js";
import { outputLines } from "./full-outputs.js";

export const READ_OUTPUT_MAX_MATCHES = 50;
export const READ_OUTPUT_DEFAULT_CONTEXT = 3;
export const READ_OUTPUT_MAX_CONTEXT = 10;
export const READ_OUTPUT_FIND_MAX_LENGTH = 200;
/** Room kept within the cap for the header and the next-from line. */
const FRAME_CHARS = 300;

export interface ReadOutputArgs {
  id: string;
  from?: number;
  to?: number;
  find?: string;
  context?: number;
}

const wholeNumber = (value: unknown, min: number) =>
  typeof value === "number" && Number.isInteger(value) && value >= min ? value : undefined;

/** The call's arguments; a value out of range is dropped or clamped rather than failing the read. */
export function readOutputArgs(raw: Record<string, unknown>): ReadOutputArgs {
  const from = wholeNumber(raw.from, 1);
  const to = wholeNumber(raw.to, 1);
  const context = wholeNumber(raw.context, 0);
  const find =
    typeof raw.find === "string" && raw.find
      ? raw.find.slice(0, READ_OUTPUT_FIND_MAX_LENGTH)
      : undefined;
  return {
    id: String(raw.id ?? ""),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...(find === undefined ? {} : { find }),
    ...(context === undefined ? {} : { context: Math.min(context, READ_OUTPUT_MAX_CONTEXT) }),
  };
}

/**
 * Lines `numbers` (1-based, ascending) as `n:line`, or `n-line` for context around a match, with
 * `--` between lines that are not adjacent, within `room` characters. A first line longer than
 * the room is cut.
 */
function numberedLines(
  lines: readonly string[],
  numbers: readonly number[],
  matched: ReadonlySet<number> | undefined,
  room: number,
) {
  const rows: string[] = [];
  const shown: number[] = [];
  let used = 0;
  for (const n of numbers) {
    const previous = shown.at(-1);
    const separator = previous !== undefined && n !== previous + 1 ? "--\n" : "";
    let row = `${separator}${n}${matched && !matched.has(n) ? "-" : ":"}${lines[n - 1]}`;
    if (used + row.length + 1 > room) {
      if (shown.length) break;
      row = clipToolResultText(row, room - 1);
    }
    rows.push(row);
    shown.push(n);
    used += row.length + 1;
  }
  return { text: rows.join("\n"), shown };
}

/** Each match with `context` lines around it; overlapping windows merge. */
function around(matches: readonly number[], context: number, total: number): number[] {
  const numbers = new Set<number>();
  for (const match of matches)
    for (let n = Math.max(1, match - context); n <= Math.min(total, match + context); n++)
      numbers.add(n);
  return [...numbers];
}

export function readOutput(
  store: FullOutputs | undefined,
  args: ReadOutputArgs,
): { text: string; fullOutput?: FullOutputRef } {
  const entry = store?.get(args.id);
  if (!entry) return { text: FULL_OUTPUT_GONE };
  const lines = outputLines(entry.text);
  const total = lines.length;
  const from = args.from ?? 1;
  if (args.to !== undefined && args.to < from) return { text: READ_OUTPUT_REVERSED };
  if (from > total) return { text: readOutputPastEnd(from, total) };
  const to = Math.min(args.to ?? total, total);
  const room = TOOL_RESULT_TEXT_LIMIT - FRAME_CHARS;
  const shownRef = (shown: number[]): FullOutputRef => ({
    id: entry.id,
    lines: total,
    from: shown[0]!,
    to: shown.at(-1)!,
  });
  if (args.find === undefined) {
    const range = Array.from({ length: to - from + 1 }, (_, index) => from + index);
    const { text, shown } = numberedLines(lines, range, undefined, room);
    const last = shown.at(-1)!;
    return {
      text: [
        readOutputLinesHeader(from, last, total, entry.cut),
        text,
        ...(last < to ? [readOutputNext(last + 1)] : []),
      ].join("\n"),
      fullOutput: shownRef(shown),
    };
  }
  const needle = args.find.toLowerCase();
  const matches = lines.flatMap((line, index) =>
    line.toLowerCase().includes(needle) ? [index + 1] : [],
  );
  const inRange = matches.filter((n) => n >= from && n <= to);
  if (!inRange.length) return { text: readOutputNoMatches(args.find, from, to, total) };
  const picked = inRange.slice(0, READ_OUTPUT_MAX_MATCHES);
  const matched = new Set(picked);
  const context = args.context ?? READ_OUTPUT_DEFAULT_CONTEXT;
  let rendered = numberedLines(lines, around(picked, context, total), matched, room);
  // Context lines long enough to fill the room before the first match: show the matches alone.
  if (rendered.shown.at(-1)! < picked[0]!) rendered = numberedLines(lines, picked, matched, room);
  const last = rendered.shown.at(-1)!;
  const shownCount = picked.filter((n) => n <= last).length;
  const before = matches.filter((n) => n < from).length;
  const next = inRange[shownCount];
  return {
    text: [
      readOutputMatchesHeader(before + 1, before + shownCount, matches.length, total, entry.cut),
      rendered.text,
      ...(next === undefined ? [] : [readOutputNext(next)]),
    ].join("\n"),
    fullOutput: shownRef(rendered.shown),
  };
}

/** read_output's answer from this run's own full outputs; details name the lines it showed. */
export function readOutputResult(store: FullOutputs | undefined, args: Record<string, unknown>) {
  const parsed = readOutputArgs(args);
  const digest = store?.get(parsed.id)?.digest;
  // Reading an output the model had a digest for counts against that reducer.
  if (digest)
    getLogger().info("full_output.read_back", {
      "full_output.id": parsed.id,
      "digest.reducer": digest,
    });
  const { text, fullOutput } = readOutput(store, parsed);
  return {
    content: [{ type: "text" as const, text }],
    details: fullOutput ? { fullOutput } : {},
  };
}
