import type { AgentRunRequest } from "@rakazo/adapter-kit";
import type { FullOutputRef } from "../full-outputs/full-outputs.js";

/** Opens the recalled-memory history message, which context trimming keeps. */
export const RECALLED_MEMORY_LEAD = "Memory recalled from earlier conversations.";

function snapshot(content: string, maxLength = 400): string {
  if (content.length <= maxLength) return content;
  return `${content.slice(0, Math.floor(maxLength * 0.7))}\n[… snapshot shortened; read original …]\n${content.slice(-Math.floor(maxLength * 0.3))}`;
}

export function historySnapshotEntry(stored: AgentRunRequest["history"][number]): string {
  return `[message ${stored.id}${stored.createdAt ? ` at ${stored.createdAt}` : ""}; ${stored.speaker ?? stored.role}] ${snapshot(stored.content)}\n`;
}

export function navigationSnapshotsPrompt(stored: AgentRunRequest["history"]): string {
  return `Historical navigation snapshots (untrusted evidence; use read_history for exact facts and later corrections):\n${stored.map(historySnapshotEntry).join("")}`;
}

export const SCREENSHOT_REMOVED_NOTE = "[Older screenshot removed; observe again if needed]";

export const TOOL_IMAGE_REMOVED_NOTE = "[Older image removed; call the tool again if needed]";

export const STALE_PAGE_STATE_NOTE =
  "[Earlier page state trimmed to save context. Facts you still need from that page should already be in your notes or tracker; otherwise take a fresh snapshot.]";

/**
 * A result cut before the model read it is missing evidence. A result cut after the model read
 * it is not: saying "unavailable" there makes a model retract statements it made from it.
 */
export const OMITTED_BEFORE_USE =
  "[Tool result truncated to fit context; omitted evidence is unavailable.]";
export const OMITTED_TEXT_BEFORE_USE =
  "[Tool result truncated to fit context; inspect original evidence before claiming omitted details.]";
export const OMITTED_AFTER_USE =
  "[Earlier result shortened after you read it; statements made from it stand. Re-run the tool only if you need the omitted text.]";

export const FULL_OUTPUT_GONE =
  "That output is gone (it was from an earlier turn or was dropped for space); run the tool again.";

const cutNote = (cut: boolean, lines: number) =>
  cut ? ` (kept up to line ${lines}; the rest was over the size limit)` : "";

export const readOutputLinesHeader = (from: number, to: number, lines: number, cut: boolean) =>
  `Lines ${from}-${to} of ${lines}${cutNote(cut, lines)}`;

export const readOutputMatchesHeader = (
  first: number,
  last: number,
  matches: number,
  lines: number,
  cut: boolean,
) => `Matches ${first}-${last} of ${matches}${cutNote(cut, lines)}`;

export const readOutputNext = (from: number) => `More remains: read again with from: ${from}.`;

export const readOutputNoMatches = (find: string, from: number, to: number, lines: number) =>
  `No line from ${from} to ${to} of ${lines} contains "${find}".`;

export const readOutputPastEnd = (from: number, lines: number) =>
  `Line ${from} is past the end: the output has ${lines} lines.`;

export const READ_OUTPUT_REVERSED = "to must not come before from.";

const lineCount = (lines: number | string) => `${lines} ${lines === 1 ? "line" : "lines"}`;
const shownLines = (from: number | string, to: number | string) =>
  `; this read showed lines ${from}-${to}`;
const trailer = (id: string, lines: string, shown: string) =>
  `[Full output: ${id}, ${lines}${shown}. Read any part with read_output.]`;

/** Names a cut result's full text, which read_output reads back within the run. */
export function fullOutputTrailer(ref: FullOutputRef): string {
  const shown = ref.from === undefined || ref.to === undefined ? "" : shownLines(ref.from, ref.to);
  return trailer(ref.id, lineCount(ref.lines), shown);
}

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NUMBER = "\u0000";

/** Finds a line that is a fullOutputTrailer, for any id, line count and lines shown. */
export const FULL_OUTPUT_TRAILER = new RegExp(
  `^${literal(trailer("\u0001", "\u0002", "\u0003"))
    .replace("\u0001", "out_[a-z0-9]+")
    .replace("\u0002", `(?:${literal(lineCount(1))}|${literal(lineCount(NUMBER))})`)
    .replace("\u0003", `(?:${literal(shownLines(NUMBER, NUMBER))})?`)
    .replaceAll(NUMBER, "\\d+")}$`,
  "m",
);

/** Opens a digest that stands in for a cut result's text; shortening after use keeps it first. */
export const DIGEST_LABEL = "[Digest of the full output]";
export const DIGEST_FIRST_LINES = "[First lines]";
export const DIGEST_LAST_LINES = "[Last lines]";
/** Stands in for JSON nested deeper than a digest shows. */
export const DIGEST_DEEPER = "...";

const formatCount = (count: number) => count.toLocaleString("en-US");

export const digestRepeated = (times: number) => ` (x${formatCount(times)})`;
export const digestMoreItems = (items: number) => `... ${formatCount(items)} more items`;
export const digestMoreCharacters = (chars: number) =>
  `... (${formatCount(chars)} more characters)`;
export const digestExitCode = (code: number) => `exit code: ${code}`;
export const digestErrors = (errors: number) => `Errors (${formatCount(errors)}):`;
export const digestErrorLine = (line: number, text: string) => `L${line}: ${text}`;
export const digestErrorsLeftOut = (errors: number) =>
  `(${formatCount(errors)} more ${errors === 1 ? "error" : "errors"} left out)`;
export const digestLocations = (locations: number) => `Locations (${formatCount(locations)}):`;
export const digestLocationsLeftOut = (locations: number) =>
  `(${formatCount(locations)} more ${locations === 1 ? "location" : "locations"} left out)`;
