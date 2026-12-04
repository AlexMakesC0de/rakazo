import { redactSecrets } from "@rakazo/core";
import { sanitizeSensitiveText } from "../pi/pi-runtime-errors.js";

/** Tools whose results carry secret values or their names: never kept, here or in history. */
export const SECRET_TOOL = /secret/i;

/** A JSON field whose name says it holds a credential, with its string value. */
const CREDENTIAL_FIELD =
  /("[\w-]*(?:api[_-]?key|token|password|passwd|secret|authorization|credential)[\w-]*"\s*:\s*)"(?:[^"\\]|\\.)*"/gi;

/** Tool text with the run's secrets, sensitive-looking values and credential-named fields redacted. */
export function cleanToolText(text: string, secrets: readonly string[]): string {
  return sanitizeSensitiveText(redactSecrets(text, secrets)).replace(
    CREDENTIAL_FIELD,
    '$1"[redacted]"',
  );
}

/** Stands in for the middle of a text kept for later turns (`bounded`), saying how much went. */
export const notKeptNote = (chars: number) => `\n… [${chars} characters not kept] …\n`;

/** Finds a notKeptNote, also inside JSON, where its line breaks are escaped. */
export const NOT_KEPT_NOTE = /… \[\d+ characters not kept\] …/;

/** Terminal escape sequences: colors and cursor moves (CSI), titles (OSC), and two-byte codes. */
const TERMINAL_ESCAPE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b\n]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
const CRLF = /\r\n/g;
/** A line up to its last carriage return followed by more text: a progress bar's redraws. */
const REDRAWN = /^[^\n]*\r(?=[^\n])/gm;

/** Text as a terminal would show it: escape codes gone, CRLF as LF, only a line's last redraw. */
export function cleanTerminalText(text: string): string {
  if (!text.includes("\u001b") && !text.includes("\r")) return text;
  return text
    .replace(TERMINAL_ESCAPE, "")
    .replace(CRLF, "\n")
    .replace(REDRAWN, "")
    .replaceAll("\r", "");
}

type ContentPart = { type?: unknown; text?: unknown };

/** A runtime-neutral result with content parts (see AgentToolExecutionResult). */
export function isAgentToolResult(value: unknown): value is { content: ContentPart[] } {
  return (
    !!value &&
    typeof value === "object" &&
    (value as { kind?: unknown }).kind === "agent_tool_result" &&
    Array.isArray((value as { content?: unknown }).content)
  );
}

export function agentResultTexts(result: { content: ContentPart[] }): string[] {
  return result.content.flatMap((part) =>
    part?.type === "text" && typeof part.text === "string" ? [part.text] : [],
  );
}

/** A shell command's result: its two streams and its exit code, null while it still runs. */
export function isShellResult(
  value: unknown,
): value is Record<string, unknown> & { stdout: string; stderr: string; code: number | null } {
  if (!value || typeof value !== "object") return false;
  const { stdout, stderr, code } = value as Record<string, unknown>;
  return (
    typeof stdout === "string" &&
    typeof stderr === "string" &&
    (typeof code === "number" || code === null)
  );
}

const block = (label: string, text: string) =>
  text ? `${label}:\n${text.endsWith("\n") ? text.slice(0, -1) : text}` : `${label}:`;

/** Pretty JSON whose strings' line breaks are real ones, so each line of a log is its own line. */
function readableJson(value: unknown): string {
  return (JSON.stringify(value, null, 2) ?? "").replace(/(\\+)n/g, (match, slashes: string) =>
    slashes.length % 2 === 1 ? `${slashes.slice(1)}\n` : match,
  );
}

function renderLines(result: unknown): string {
  if (isAgentToolResult(result)) return agentResultTexts(result).join("\n\n");
  if (typeof result === "string") return result;
  if (isShellResult(result)) {
    const { stdout, stderr, code, ...rest } = result;
    return [
      block("stdout", stdout),
      block("stderr", stderr),
      `exit code: ${code === null ? "still running" : code}`,
      ...Object.entries(rest).map(
        ([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`,
      ),
    ].join("\n");
  }
  return readableJson(result);
}

/** A tool result as lines: shell streams and exit code, text parts, or readable JSON, cleaned. */
export function renderToolResult(result: unknown): string {
  return cleanTerminalText(renderLines(result));
}

/** Text from the model's context, rendered as its result would be when the text is JSON. */
export function renderContextText(text: string): string {
  try {
    return renderToolResult(JSON.parse(text));
  } catch (error) {
    if (error instanceof SyntaxError) return text;
    throw error;
  }
}
