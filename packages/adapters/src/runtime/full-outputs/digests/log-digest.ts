import {
  digestErrorLine,
  digestErrors,
  digestErrorsLeftOut,
  digestExitCode,
  digestLocations,
  digestLocationsLeftOut,
} from "../../context/runtime-context.prompt.js";
import { outputLines } from "../full-outputs.js";
import { clipLine, headLines } from "./digest-text.js";

export const LOG_DIGEST_MAX_CHARS = 2_500;
const SUMMARY_MAX_LINES = 10;
const FOLLOWING_LINES = 6;
const LOCATIONS_MAX = 20;
const LINE_MAX_CHARS = 300;
const LOCATION_MAX_CHARS = 200;
/** Room kept for the line saying how many error blocks or locations were left out. */
const LEFT_OUT_ROOM = 40;

// Each pattern is anchored at the line start or opens with a literal word, so it runs in linear
// time and never matches a word in the middle of prose.
const ERROR_WORDS = /^(?:FAIL(?:ED)?|ERROR|--- FAIL|✗|×|Killed)(?:[\s:]|$)/;
const JEST_FAILURE = /^● (?!Console\b)/;
const ERROR_PREFIXES = [
  "error:",
  "fatal:",
  "npm ERR!",
  "Traceback (most recent call last)",
  // GitHub Actions' error annotation, as `gh run view --log-failed` prints it.
  "##[error]",
];
const RUST_ERROR = /^error\[E\d+\]/;
const MOCHA_FAILING = /^\d+ failing\b/;
const ESLINT_ERROR = /^\d+:\d+\s+error\s/;
const ERROR_CLASS = /^[\w.$]*(?:Error|Exception):/;
const ERROR_TOKENS = /\berror TS\d+\b|\bpanicked at\b|\bSegmentation fault\b|\bcommand not found\b/;
const MAKE_ERROR = /^make(?:\[\d+\])?: \*\*\* .*\bError \d+$/;

export function isErrorLine(line: string): boolean {
  const text = line.trimStart();
  return (
    ERROR_WORDS.test(text) ||
    JEST_FAILURE.test(text) ||
    ERROR_PREFIXES.some((prefix) => text.startsWith(prefix)) ||
    RUST_ERROR.test(text) ||
    MOCHA_FAILING.test(text) ||
    ESLINT_ERROR.test(text) ||
    ERROR_CLASS.test(text) ||
    ERROR_TOKENS.test(text) ||
    (text.startsWith("make") && MAKE_ERROR.test(text))
  );
}

const SUMMARY_PREFIXES = ["Test Files", "Test Suites:", "Tests:", "Tests ", "test result:"];
const COUNT_SUMMARY = /^(?:\d+ (?:passing|pending)|Ran \d+ tests?)\b/;

/** A test runner's closing counts; `text` is already trimmed. */
function isSummaryLine(text: string): boolean {
  return (
    SUMMARY_PREFIXES.some((prefix) => text.startsWith(prefix)) ||
    COUNT_SUMMARY.test(text) ||
    (text.startsWith("=") &&
      text.endsWith("=") &&
      (text.includes(" passed") || text.includes(" failed")))
  );
}

const TOKEN_SEPARATORS = /[\s()[\]'"`,<>]+/;
const LOCATION = /^[\w./@~+-]+\.[A-Za-z]\w{0,9}:\d+(?::\d+)?$/;

function withoutTrailing(text: string, chars: string): string {
  let end = text.length;
  while (end > 0 && chars.includes(text[end - 1]!)) end--;
  return text.slice(0, end);
}

/** The `path:line[:col]` references in a line. */
function locationsIn(line: string): string[] {
  if (!line.includes(":")) return [];
  return line.split(TOKEN_SEPARATORS).flatMap((token) => {
    const location = withoutTrailing(token, ":.;");
    return LOCATION.test(location) ? [clipLine(location, LOCATION_MAX_CHARS)] : [];
  });
}

/**
 * A build or test log's exit code and summary lines, each error line (numbered as read_output
 * numbers it) with the lines after it, and the file locations it names. Null for a clean run:
 * exit code 0, or none, and no error line.
 */
export function logDigest(text: string, exitCode: number | null | undefined): string | null {
  const lines = outputLines(text).map((line, index) => ({ n: index + 1, text: line }));
  const errorAt = lines.flatMap((line, index) => (isErrorLine(line.text) ? [index] : []));
  if (!errorAt.length && !exitCode) return null;
  const summary = lines
    .map((line) => line.text.trim())
    .filter((line) => isSummaryLine(line) && !isErrorLine(line))
    .slice(-SUMMARY_MAX_LINES)
    .map((line) => clipLine(line, LINE_MAX_CHARS));
  const head = [...(typeof exitCode === "number" ? [digestExitCode(exitCode)] : []), ...summary];
  const blocks = errorAt.map((start, index) => {
    const end = Math.min(errorAt[index + 1] ?? lines.length, start + 1 + FOLLOWING_LINES);
    const first = lines[start]!;
    const rows = [digestErrorLine(first.n, clipLine(first.text.trim(), LINE_MAX_CHARS))];
    for (let at = start + 1; at < end && lines[at]!.text.trim(); at++)
      rows.push(clipLine(lines[at]!.text, LINE_MAX_CHARS));
    return rows.join("\n");
  });
  const parts: string[] = [];
  if (blocks.length) {
    const header = digestErrors(blocks.length);
    const firstLine = blocks[0]!.split("\n", 1)[0]!;
    const errorFloor = header.length + firstLine.length + 2 + LEFT_OUT_ROOM;
    const headText = headLines(head.join("\n"), Math.max(LOG_DIGEST_MAX_CHARS - errorFloor, 0));
    if (headText) parts.push(headText);
    // At least the first error's line fits, as the head left room for it.
    let room = LOG_DIGEST_MAX_CHARS - lengthOf(parts) - header.length - LEFT_OUT_ROOM;
    const shown: string[] = [];
    for (const block of blocks) {
      if (block.length + 1 > room) {
        if (!shown.length) shown.push(headLines(block, room - 1));
        break;
      }
      shown.push(block);
      room -= block.length + 1;
    }
    const leftOut = blocks.length - shown.length;
    parts.push([header, ...shown, ...(leftOut ? [digestErrorsLeftOut(leftOut)] : [])].join("\n"));
  } else if (head.length) {
    parts.push(headLines(head.join("\n"), LOG_DIGEST_MAX_CHARS));
  }
  const locations = locationPart(
    [...new Set(lines.flatMap((line) => locationsIn(line.text)))],
    LOG_DIGEST_MAX_CHARS - lengthOf(parts),
  );
  if (locations) parts.push(locations);
  return parts.join("\n");
}

/** The length of parts joined by line breaks, with the break before the next part. */
function lengthOf(parts: readonly string[]): number {
  return parts.reduce((total, part) => total + part.length + 1, 0);
}

/** The first locations that fit `room`, under their total, saying how many were left out. */
function locationPart(locations: readonly string[], room: number): string {
  if (!locations.length) return "";
  const label = digestLocations(locations.length);
  let left = room - label.length;
  const shown: string[] = [];
  for (const [index, location] of locations.slice(0, LOCATIONS_MAX).entries()) {
    const leftOutRoom = index === locations.length - 1 ? 0 : LEFT_OUT_ROOM;
    if (location.length + 1 + leftOutRoom > left) break;
    shown.push(location);
    left -= location.length + 1;
  }
  const leftOut = locations.length - shown.length;
  const part = [label, ...shown, ...(leftOut ? [digestLocationsLeftOut(leftOut)] : [])].join("\n");
  return part.length <= room ? part : "";
}
