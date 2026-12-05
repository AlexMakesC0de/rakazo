import { getLogger } from "@rakazo/logging";
import { redactKeptToolText } from "../../integrations/connector-safety.js";
import { READ_MEETING_TRANSCRIPT } from "../../meetings/meeting-chat.tool-definition.js";
import {
  FULL_OUTPUT_TRAILER,
  fullOutputTrailer,
  OMITTED_AFTER_USE,
  OMITTED_BEFORE_USE,
  OMITTED_TEXT_BEFORE_USE,
} from "../context/runtime-context.prompt.js";
import { TOOL_RESULT_TEXT_LIMIT } from "../pi/pi-runtime-limits.js";
import type { OutputDigest } from "./digests/output-digest.js";
import { digestOutput } from "./digests/output-digest.js";
import {
  agentResultTexts,
  cleanTerminalText,
  isAgentToolResult,
  NOT_KEPT_NOTE,
  renderContextText,
  renderToolResult,
  SECRET_TOOL,
} from "./full-output-text.js";
import type { FullOutputRef, FullOutputs } from "./full-outputs.js";
import { fullOutputOf, withFullOutputDetails, wrapLongLines } from "./full-outputs.js";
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

/** A kept output and the text it was kept from. */
export interface KeptOutput {
  fullOutput: FullOutputRef;
  /** Cleaned, long lines wrapped as stored, and not yet cut at the store's entry limit. */
  text: string;
}

/** A cut result kept when delivered, with the result itself and the call's secrets for its digest. */
export interface KeptCut extends KeptOutput {
  value: unknown;
  secrets: readonly string[];
}

/**
 * Keeps a text under the call's tool, cleaned of secrets first. A run without a store does not
 * offer read_output, so nothing is kept and no trailer names a tool it cannot call.
 */
function keep(
  store: FullOutputs | undefined,
  call: KeptCall,
  text: () => string,
): KeptOutput | undefined {
  if (!store || SECRET_TOOL.test(call.toolName) || NEVER_KEPT.has(call.toolName)) return undefined;
  const clean = wrapLongLines(redactKeptToolText(text(), call.secrets ?? []));
  if (!clean.trim()) return undefined;
  const fullOutput = store.keep({
    toolName: call.toolName,
    ...(call.toolCallId ? { toolCallId: call.toolCallId } : {}),
    text: clean,
  });
  return { fullOutput, text: clean };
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
): KeptCut | undefined {
  if (deliveredLength(result) <= TOOL_RESULT_TEXT_LIMIT) return undefined;
  const kept = keep(store, call, () => renderToolResult(result));
  return kept && { ...kept, value: result, secrets: call.secrets ?? [] };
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
  return keep(store, call, () => renderContextText(text))?.fullOutput;
}

/** Marks the output as digested and logs one line, to measure what each reducer saves. */
export function recordDigest(
  store: FullOutputs,
  toolName: string,
  fullOutput: FullOutputRef,
  digest: OutputDigest,
  charsBefore: number,
) {
  store.noteDigest(fullOutput.id, digest.reducer);
  getLogger().info("full_output.digest", {
    "tool.name": toolName,
    "digest.reducer": digest.reducer,
    "digest.chars_before": charsBefore,
    "digest.chars_after": digest.text.length,
    "full_output.id": fullOutput.id,
  });
}

/**
 * Keeps a finished background shell's long stream, which has no tool call of its own, and makes
 * its digest when one applies.
 */
export function shellStreamKeeper(store: FullOutputs | undefined, secrets?: readonly string[]) {
  if (!store) return undefined;
  return (text: string, stream: { exitCode: number; deliveredChars: number }) => {
    const kept = keep(store, { toolName: "shell", ...(secrets ? { secrets } : {}) }, () =>
      cleanTerminalText(text),
    );
    if (!kept) return undefined;
    const digest = store.outputDigests
      ? digestOutput({ toolName: "shell", text: kept.text, exitCode: stream.exitCode })
      : null;
    if (!digest) return { fullOutput: kept.fullOutput };
    recordDigest(store, "shell", kept.fullOutput, digest, stream.deliveredChars);
    return { fullOutput: kept.fullOutput, digest: digest.text };
  };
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

const isTextPart = (part: unknown): part is { type: "text"; text: string } =>
  !!part &&
  typeof part === "object" &&
  (part as { type?: unknown }).type === "text" &&
  typeof (part as { text?: unknown }).text === "string";

/**
 * A delivered result whose text parts give way to one digest of its full output, images kept.
 * Applied where the result is delivered, never to the tool's own result, so the loop guard and
 * audit hooks see what the tool returned. Without a digest, or with digests off, the result is
 * returned as it is.
 */
export function withOutputDigest<T extends { content: unknown[] }>(
  result: T,
  toolName: string,
  kept: KeptCut | undefined,
  store: FullOutputs | undefined,
): T {
  if (!kept || !store?.outputDigests || !Array.isArray(result?.content)) return result;
  const digest = digestOutput({
    toolName,
    text: kept.text,
    value: kept.value,
    secrets: kept.secrets,
  });
  if (!digest) return result;
  const replaced = result.content
    .filter(isTextPart)
    .reduce((chars, part) => chars + part.text.length, 0);
  recordDigest(store, toolName, kept.fullOutput, digest, replaced);
  return {
    ...result,
    content: [
      { type: "text" as const, text: digest.text },
      ...result.content.filter((part) => !isTextPart(part)),
    ],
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
