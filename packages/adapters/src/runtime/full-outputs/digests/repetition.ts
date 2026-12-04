import { digestRepeated } from "../../context/runtime-context.prompt.js";
import { headLines } from "./digest-text.js";

export const REPETITION_DIGEST_MAX_CHARS = 2_500;
const DIGITS = /\d+/g;

export interface NumberedLine {
  /** The line's number in the original text, from 1. */
  n: number;
  text: string;
}

/**
 * Each run of consecutive lines that match once their digits are removed, as its first line
 * with a count. Blank lines are never merged.
 */
export function collapsedLines(lines: readonly string[]): NumberedLine[] {
  const kept: NumberedLine[] = [];
  let shape: string | undefined;
  let times = 0;
  const close = () => {
    const last = kept.at(-1);
    if (last && times > 1) last.text += digestRepeated(times);
  };
  lines.forEach((line, index) => {
    const next = line.trim() ? line.replace(DIGITS, "") : undefined;
    if (next !== undefined && next === shape) {
      times++;
      return;
    }
    close();
    kept.push({ n: index + 1, text: line });
    shape = next;
    times = 1;
  });
  close();
  return kept;
}

export function collapseRepeats(text: string): string {
  return collapsedLines(text.split("\n"))
    .map((line) => line.text)
    .join("\n");
}

/** The collapsed text, capped, when collapsing alone at least halves it. */
export function repetitionDigest(text: string): string | null {
  const collapsed = collapseRepeats(text);
  return collapsed.length * 2 <= text.length
    ? headLines(collapsed, REPETITION_DIGEST_MAX_CHARS)
    : null;
}
