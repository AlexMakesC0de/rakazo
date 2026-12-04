import { createHash } from "node:crypto";
import { sliceWellFormed } from "@rakazo/core";
import type { DigestReducer } from "./digests/output-digest.js";
import { READ_OUTPUT } from "./read-output.tool-definition.js";

/** A stored output's id and line count; a read_output answer also names the lines it showed. */
export interface FullOutputRef {
  id: string;
  lines: number;
  from?: number;
  to?: number;
}

export interface FullOutput {
  id: string;
  toolName: string;
  /** The namespaced call id when known; absent for a finished background shell. */
  toolCallId?: string;
  text: string;
  lines: number;
  /** The text passed the entry limit and stops at the last line break before it. */
  cut: boolean;
  /** The reducer whose digest the model received in place of the cut text, if any. */
  digest?: DigestReducer;
}

/** Characters kept per output (about 2 MB) and per run (about 16 MB). */
export const FULL_OUTPUT_MAX_CHARS = 2 * 1024 * 1024;
export const FULL_OUTPUTS_RUN_MAX_CHARS = 16 * 1024 * 1024;
/** Characters per stored line; a longer line continues on the next, so every part fits a read. */
export const FULL_OUTPUT_LINE_MAX_CHARS = 2_000;

const LONG_LINE = new RegExp(`[^\\n]{${FULL_OUTPUT_LINE_MAX_CHARS + 1},}`, "g");

/** The text with each long line split into lines of at most the line width, never inside a pair. */
export function wrapLongLines(text: string): string {
  return text.replace(LONG_LINE, (line) => {
    const rows: string[] = [];
    for (let start = 0; start < line.length; ) {
      const row = sliceWellFormed(
        line.slice(start, start + FULL_OUTPUT_LINE_MAX_CHARS + 1),
        FULL_OUTPUT_LINE_MAX_CHARS,
      );
      rows.push(row);
      start += row.length;
    }
    return rows.join("\n");
  });
}

/** Digest characters in an id; a different text whose id is taken gets more of its digest. */
const ID_CHARS = 8;

/** A tool's text as the base36 digits of its sha256, from which its id is cut. */
export function fullOutputDigest(toolName: string, text: string): string {
  const hex = createHash("sha256").update(`${toolName}\0${text}`).digest("hex");
  return BigInt(`0x${hex}`).toString(36).padStart(50, "0");
}

/** A text's lines, without the empty one after a final line break. */
export function outputLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function cutAtLineBreak(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  const at = text.lastIndexOf("\n", max);
  return { text: at > 0 ? text.slice(0, at) : sliceWellFormed(text, max), cut: true };
}

/**
 * The full text of results this run's model received cut, for read_output. In memory for one
 * run: a resumed run starts empty, and the oldest entries go once the run's limit is passed.
 */
export class FullOutputs {
  private readonly entries = new Map<string, FullOutput>();
  private chars = 0;

  constructor(
    private readonly limits = { entry: FULL_OUTPUT_MAX_CHARS, run: FULL_OUTPUTS_RUN_MAX_CHARS },
    private readonly digest = fullOutputDigest,
    /** Whether cut results get digests (see outputDigestsEnabled). */
    readonly outputDigests = true,
  ) {}

  /**
   * An id comes from the tool and text, so keeping the same text again, even after it was dropped,
   * names it the same, and every context that names it stays the same.
   */
  keep(input: { toolName: string; toolCallId?: string; text: string }): FullOutputRef {
    const { text, cut } = cutAtLineBreak(wrapLongLines(input.text), this.limits.entry);
    const digest = this.digest(input.toolName, text);
    let id = "";
    for (let chars = ID_CHARS; ; chars++) {
      if (chars > digest.length) throw new Error("Two full outputs have the same digest.");
      id = `out_${digest.slice(0, chars)}`;
      const entry = this.entries.get(id);
      if (!entry) break;
      if (entry.toolName === input.toolName && entry.text === text)
        return { id, lines: entry.lines };
    }
    for (const [dropped, entry] of this.entries) {
      if (this.chars + text.length <= this.limits.run) break;
      this.entries.delete(dropped);
      this.chars -= entry.text.length;
    }
    const lines = outputLines(text).length;
    this.entries.set(id, {
      id,
      toolName: input.toolName,
      ...(input.toolCallId ? { toolCallId: input.toolCallId } : {}),
      text,
      lines,
      cut,
    });
    this.chars += text.length;
    return { id, lines };
  }

  get(id: string): FullOutput | undefined {
    return this.entries.get(id);
  }

  /** Records that the model received a digest for this output, so a later read can be counted. */
  noteDigest(id: string, reducer: DigestReducer): void {
    const entry = this.entries.get(id);
    if (entry) entry.digest = reducer;
  }
}

/** Whether cut results get digests: `OUTPUT_DIGESTS` unset or `on` keeps them, `off` turns them off. */
export function outputDigestsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.OUTPUT_DIGESTS?.trim().toLowerCase();
  if (!raw || raw === "on") return true;
  if (raw === "off") return false;
  throw new Error(`OUTPUT_DIGESTS must be on or off, got "${raw}"`);
}

/** A run's full outputs, kept only when the run offers read_output to read them back. */
export function fullOutputsFor(
  tools: readonly { name: string }[],
  env: NodeJS.ProcessEnv = process.env,
): FullOutputs | undefined {
  return tools.some((tool) => tool.name === READ_OUTPUT)
    ? new FullOutputs(undefined, undefined, outputDigestsEnabled(env))
    : undefined;
}

/** The full output a tool result's details name, if they name one. */
export function fullOutputOf(details: unknown): FullOutputRef | undefined {
  const ref =
    details && typeof details === "object"
      ? (details as { fullOutput?: unknown }).fullOutput
      : undefined;
  if (!ref || typeof ref !== "object") return undefined;
  const { id, lines, from, to } = ref as Record<string, unknown>;
  if (typeof id !== "string" || typeof lines !== "number" || !Number.isInteger(lines))
    return undefined;
  return typeof from === "number" && typeof to === "number"
    ? { id, lines, from, to }
    : { id, lines };
}

/** A result's details with its full output added; details that are not an object are wrapped. */
export function withFullOutputDetails(
  details: unknown,
  fullOutput: FullOutputRef,
): Record<string, unknown> {
  return details && typeof details === "object" && !Array.isArray(details)
    ? { ...(details as Record<string, unknown>), fullOutput }
    : { ...(details === undefined ? {} : { result: details }), fullOutput };
}
