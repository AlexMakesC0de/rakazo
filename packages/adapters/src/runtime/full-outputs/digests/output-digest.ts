import { redactKeptToolText } from "../../../integrations/connector-safety.js";
import {
  DIGEST_FIRST_LINES,
  DIGEST_LABEL,
  DIGEST_LAST_LINES,
} from "../../context/runtime-context.prompt.js";
import { agentResultTexts, isShellResult } from "../full-output-text.js";
import { headLines, tailLines } from "./digest-text.js";
import { jsonDigest } from "./json-digest.js";
import { logDigest } from "./log-digest.js";
import { collapseRepeats, repetitionDigest } from "./repetition.js";

export type DigestReducer = "json" | "log" | "repetition";

export interface OutputDigest {
  reducer: DigestReducer;
  /** The one text part that replaces the result's text parts. */
  text: string;
}

export interface DigestInput {
  toolName: string;
  /** The kept text before the store's entry limit cuts it, so its end is the output's real end. */
  text: string;
  /** The result as the tool returned it, for JSON and a shell result's exit code. */
  value?: unknown;
  /** The run's secrets, redacted from JSON before any of it is reduced. */
  secrets?: readonly string[];
  /** A finished background stream's exit code, which its text does not carry. */
  exitCode?: number | null;
}

export const LOG_DIGEST_PART_MAX_CHARS = 4_000;
export const JSON_DIGEST_PART_MAX_CHARS = 6_000;
const FIRST_LINES_MAX_CHARS = 1_000;
const LAST_LINES_MAX_CHARS = 2_000;
/** Build and test logs come from shells; prose with "Error:" in it is not a log. */
const LOG_TOOLS: ReadonlySet<string> = new Set(["shell", "user_computer_shell"]);

/**
 * JSON text parsed once cleaned, so no reduction ever sees a secret, nor cuts one in half. A
 * secret is also redacted as JSON escapes it. Cleaning that breaks the JSON gives no value.
 */
function cleanedJson(text: string, secrets: readonly string[]): unknown {
  const start = text.trimStart()[0];
  if (start !== "{" && start !== "[") return undefined;
  const escaped = secrets.map((secret) => JSON.stringify(secret).slice(1, -1));
  try {
    return JSON.parse(redactKeptToolText(text, [...secrets, ...escaped]));
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** The JSON a result holds: the value itself, or its single text part parsed. A shell result is a log. */
function jsonValue(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") return cleanedJson(value, secrets);
  if (!value || typeof value !== "object" || isShellResult(value)) return undefined;
  const content = (value as { content?: unknown }).content;
  if (!Array.isArray(content)) return cleanedJson(JSON.stringify(value), secrets);
  const texts = agentResultTexts({ content });
  return texts.length === 1 ? cleanedJson(texts[0]!, secrets) : undefined;
}

function exitCodeOf(input: DigestInput): number | null | undefined {
  if (input.exitCode !== undefined) return input.exitCode;
  return isShellResult(input.value) ? input.value.code : undefined;
}

/** The digest under its label, then the collapsed text's first and last lines it does not already hold. */
function withEnds(digest: string, collapsed: string): string {
  const head = `${DIGEST_LABEL}\n${digest}`;
  if (collapsed === digest) return head;
  const room =
    LOG_DIGEST_PART_MAX_CHARS -
    head.length -
    DIGEST_FIRST_LINES.length -
    DIGEST_LAST_LINES.length -
    6;
  const first = headLines(collapsed, Math.min(FIRST_LINES_MAX_CHARS, Math.floor(room / 3)));
  const rest = collapsed.slice(first.length + (collapsed[first.length] === "\n" ? 1 : 0));
  const last = tailLines(rest, Math.min(LAST_LINES_MAX_CHARS, room - first.length));
  return [
    head,
    `${DIGEST_FIRST_LINES}\n${first}`,
    ...(last.trim() ? [`${DIGEST_LAST_LINES}\n${last}`] : []),
  ].join("\n\n");
}

/** The first digest a reducer makes, in order JSON, log, repetition; null when none applies. */
export function digestOutput(input: DigestInput): OutputDigest | null {
  const json = jsonDigest(
    jsonValue(input.value, input.secrets ?? []),
    input.text.length,
    JSON_DIGEST_PART_MAX_CHARS - DIGEST_LABEL.length - 1,
  );
  if (json !== null) return { reducer: "json", text: `${DIGEST_LABEL}\n${json}` };
  const collapsed = collapseRepeats(input.text);
  if (LOG_TOOLS.has(input.toolName)) {
    const log = logDigest(input.text, exitCodeOf(input));
    if (log !== null) return { reducer: "log", text: withEnds(log, collapsed) };
  }
  const repeated = repetitionDigest(input.text, collapsed);
  return repeated === null ? null : { reducer: "repetition", text: withEnds(repeated, collapsed) };
}
