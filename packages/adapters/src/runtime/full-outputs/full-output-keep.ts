import { READ_MEETING_TRANSCRIPT } from "../../meetings/meeting-chat.tool-definition.js";
import {
  FULL_OUTPUT_TRAILER,
  fullOutputTrailer,
  OMITTED_AFTER_USE,
  OMITTED_BEFORE_USE,
  OMITTED_TEXT_BEFORE_USE,
} from "../context/runtime-context.prompt.js";
import { TOOL_RESULT_TEXT_LIMIT } from "../pi/pi-runtime-limits.js";
import {
  agentResultTexts,
  cleanToolText,
  isAgentToolResult,
  NOT_KEPT_NOTE,
  renderContextText,
  renderToolResult,
  SECRET_TOOL,
} from "./full-output-text.js";
import type { FullOutputRef, FullOutputs } from "./full-outputs.js";
import { fullOutputOf, withFullOutputDetails } from "./full-outputs.js";
import { READ_OUTPUT } from "./read-output.tool-definition.js";

/**
 * Results never kept besides the secret tools: meeting transcripts, re-read through their access
 * policy; tools that page or can look again themselves; and read_output. Results kept whole
 * (verbatim and unshortened tools) are never cut, so their callers never ask.
 */
const NEVER_KEPT: ReadonlySet<string> = new Set([
  READ_MEETING_TRANSCRIPT,
  "read_file",
  "web_fetch",
  "browser_snapshot",
  "computer_observe",
  "read_history",
  "search_history",
  READ_OUTPUT,
]);

export interface KeptCall {
  toolName: string;
  /** The namespaced call id where the runtime has it; the wire id for a result kept from context. */
  toolCallId?: string;
  secrets?: readonly string[];
}

/**
 * Keeps a text under the call's tool, cleaned of secrets first. A run without a store does not
 * offer read_output, so nothing is kept and no trailer names a tool it cannot call. Keeping is
 * best effort: a failure keeps nothing, so the result goes out as it would without a full output.
 */
function keep(
  store: FullOutputs | undefined,
  call: KeptCall,
  text: () => string,
): FullOutputRef | undefined {
  if (!store || SECRET_TOOL.test(call.toolName) || NEVER_KEPT.has(call.toolName)) return undefined;
  try {
    const clean = cleanToolText(text(), call.secrets ?? []);
    if (!clean.trim()) return undefined;
    return store.keep({
      toolName: call.toolName,
      ...(call.toolCallId ? { toolCallId: call.toolCallId } : {}),
      text: clean,
    });
  } catch {
    return undefined;
  }
}

/** The length of the text the model is sent for a result before it is clipped. */
function deliveredLength(result: unknown): number {
  if (isAgentToolResult(result))
    return agentResultTexts(result).reduce((total, text) => total + text.length, 0);
  try {
    return JSON.stringify(result)?.length ?? 0;
  } catch {
    // serializeToolResult answers "ok" for a result JSON cannot encode.
    return 0;
  }
}

/** Keeps a result the model receives cut. Callers pass no result they keep whole. */
export function keepCutResult(
  store: FullOutputs | undefined,
  call: KeptCall,
  result: unknown,
): FullOutputRef | undefined {
  if (deliveredLength(result) <= TOOL_RESULT_TEXT_LIMIT) return undefined;
  return keep(store, call, () => renderToolResult(result));
}

const OMISSION_MARKERS = [OMITTED_BEFORE_USE, OMITTED_TEXT_BEFORE_USE, OMITTED_AFTER_USE];

/**
 * Whether context text is already missing part of its result: shortened to fit context, bounded
 * for later turns, clipped on delivery, or named by a trailer (a cut result replayed without the
 * details that name it). The clip leaves no marker but "…" ending the last text part, once the
 * parts reach the limit; a whole text of that length ending in "…" is still kept.
 */
function alreadyCut(text: string, parts: readonly string[]): boolean {
  if (
    OMISSION_MARKERS.some((marker) => text.includes(marker)) ||
    NOT_KEPT_NOTE.test(text) ||
    FULL_OUTPUT_TRAILER.test(text)
  )
    return true;
  const chars = parts.reduce((total, part) => total + part.length, 0);
  return (
    !!parts.at(-1)?.endsWith("…") &&
    chars >= TOOL_RESULT_TEXT_LIMIT &&
    chars <= TOOL_RESULT_TEXT_LIMIT + 1
  );
}

/** A context message's text parts, as the delivery clip measured them. */
export function contextTextParts(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((part) =>
    part && typeof part === "object" && part.type === "text" && typeof part.text === "string"
      ? [part.text]
      : [],
  );
}

/**
 * Keeps a result shortened in context that was not kept when delivered, from its context text.
 * Text already cut is not the full output, so it is never kept; `parts` are the result's text
 * parts, which tell a delivery clip apart.
 */
export function keepShortenedText(
  store: FullOutputs,
  call: KeptCall,
  text: string,
  parts: readonly string[] = [text],
): FullOutputRef | undefined {
  if (alreadyCut(text, parts)) return undefined;
  return keep(store, call, () => renderContextText(text));
}

/** Keeps a finished background shell's long stream, which has no tool call of its own. */
export function shellStreamKeeper(store: FullOutputs | undefined, secrets?: readonly string[]) {
  return store
    ? (text: string) =>
        keep(store, { toolName: "shell", ...(secrets ? { secrets } : {}) }, () => text)
    : undefined;
}

export function trailerContent(fullOutput: FullOutputRef | undefined) {
  return fullOutput ? [{ type: "text" as const, text: fullOutputTrailer(fullOutput) }] : [];
}

/**
 * A delivered result with the trailer after its own text and the full output in its details. The
 * trailer is its own last part, added after clipping, so no clip drops it.
 */
export function withFullOutput<T extends { content: unknown[]; details?: unknown }>(
  result: T,
  fullOutput: FullOutputRef | undefined,
): T {
  if (!fullOutput || !Array.isArray(result?.content)) return result;
  return {
    ...result,
    content: [...result.content, ...trailerContent(fullOutput)],
    details: withFullOutputDetails(result.details, fullOutput),
  } as T;
}

/**
 * A result's text without the trailer its details name, and the full output they name. A
 * result's text parts are joined with line breaks, so a trailer part ends the text after one.
 */
export function splitFullOutputTrailer(
  source: string,
  details: unknown,
): { body: string; fullOutput?: FullOutputRef } {
  const fullOutput = fullOutputOf(details);
  if (!fullOutput) return { body: source };
  const trailer = fullOutputTrailer(fullOutput);
  const body =
    source === trailer
      ? ""
      : source.endsWith(`\n${trailer}`)
        ? source.slice(0, -trailer.length - 1)
        : source;
  return { body, fullOutput };
}
