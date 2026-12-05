import { redactKeptToolText } from "../../integrations/connector-safety.js";
import { fullOutputTrailer } from "../context/runtime-context.prompt.js";
import { TOOL_RESULT_TEXT_LIMIT } from "../pi/pi-runtime-limits.js";
import { headLines } from "./digests/digest-text.js";
import { digestOutput } from "./digests/output-digest.js";
import { recordDigest } from "./full-output-keep.js";
import { renderToolResult } from "./full-output-text.js";
import { FullOutputs, wrapLongLines } from "./full-outputs.js";

/** A result the run opens with, already in its prompt (see AgentRunRequest.openingOutputs). */
export interface OpeningOutput {
  toolName: string;
  /** Rendered as the tool's result, secrets cleaned, long lines wrapped: exactly what is kept. */
  text: string;
  exitCode: number | null;
}

/** A shell command's output as a run opens with it: rendered like a shell result, cleaned. */
export function openingOutput(
  result: { stdout: string; stderr: string; exitCode: number | null },
  secrets: readonly string[],
): OpeningOutput {
  const rendered = renderToolResult({
    stdout: result.stdout,
    stderr: result.stderr,
    code: result.exitCode,
  });
  return {
    toolName: "shell",
    text: wrapLongLines(redactKeptToolText(rendered, secrets)),
    exitCode: result.exitCode,
  };
}

const openingDigest = (output: OpeningOutput) =>
  digestOutput({ toolName: output.toolName, text: output.text, exitCode: output.exitCode });

/**
 * What the prompt shows of an opening output: the text whole when it fits a tool result, else its
 * digest (or its first lines), and, when the run can read it back, the trailer naming the id the
 * runtime keeps it under. The id comes from the text, so every attempt names the same one.
 */
export function openingOutputView(
  output: OpeningOutput,
  options: { kept: boolean; digests: boolean },
): { body: string; trailer?: string } {
  if (output.text.length <= TOOL_RESULT_TEXT_LIMIT) return { body: output.text };
  const digest = options.digests ? openingDigest(output) : null;
  const body = digest?.text ?? headLines(output.text, TOOL_RESULT_TEXT_LIMIT);
  if (!options.kept) return { body };
  const ref = new FullOutputs().keep({ toolName: output.toolName, text: output.text });
  return { body, trailer: fullOutputTrailer(ref) };
}

/** Keeps a run's long opening outputs at its start, so read_output finds the ids its prompt names. */
export function keepOpeningOutputs(
  store: FullOutputs | undefined,
  outputs: readonly OpeningOutput[] = [],
): FullOutputs | undefined {
  if (!store) return store;
  for (const output of outputs) {
    if (output.text.length <= TOOL_RESULT_TEXT_LIMIT) continue;
    const ref = store.keep({ toolName: output.toolName, text: output.text });
    const digest = store.outputDigests ? openingDigest(output) : null;
    if (digest) recordDigest(store, output.toolName, ref, digest, output.text.length);
  }
  return store;
}
