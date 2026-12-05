# Full Tool Outputs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Within one run, keep the full text of every tool result the model receives cut, name it in a one-line trailer, and let the model read any part of it back with a new built-in tool, `read_output`. This is part 1 of `docs/superpowers/specs/2026-12-04-full-tool-outputs-design.md`.

**Architecture:** A new topic folder, `packages/adapters/src/runtime/full-outputs/`, holds an in-memory `FullOutputs` store (one per run's tool host, shared by the Pi and ACP runtimes), the line-oriented rendering and cleaning of a result, the keep rules, and `read_output`'s logic and definition. The Pi tool `execute` keeps a result before it is clipped and appends the trailer as its own last text part, recording `details.fullOutput`. After-use shortening (`shortenOlderResults`) and `selectContext` truncation split the trailer off, shorten the body, and put the trailer back, keeping the result at that moment when it has none. Finished background shells keep each cut stream. Wording lives in `runtime/context/runtime-context.prompt.ts`.

**Tech Stack:** TypeScript, vitest, Pi agent runtime (`@earendil-works/pi-agent-core`, `pi-ai`), the repo's eval harness in `packages/testkit`.

**Rules to keep in mind (from `AGENTS.md`):** public repo, no personal data. Use top-level `import type`. Run `pnpm exec biome check --write <files>` on what you touch. Tool descriptions and `*.prompt.ts` files are prompt changes: keep them short, add nothing per-run to the cached prefix. Tests only for behavior no existing test covers. No source file over 1,000 lines (`pi-runtime-tools.ts` is at 945 before this plan and about 965 after). Commits carry no AI attribution. Never use `git stash`.

---

## Deviations from the spec (the code wins)

1. **Cleaning.** The spec says the stored text is "cleaned exactly as the model's copy is (`cleanToolText`)". In the code, the model's live copy is not passed through `cleanToolText`; only the copy kept for later turns is (`keptToolResult`, `keptTurnTranscript` in `runs/turn/tool-step-calls.ts`). The plan moves `cleanToolText` (and `SECRET_TOOL`) into `runtime/full-outputs/full-output-text.ts`, which `tool-step-calls.ts` then imports, and cleans every stored text with it. Text kept at shortening time is cleaned too: the spec says it "has already been cleaned", but it has not.
2. **Same text, same id.** `toolResultFingerprint` (`runs/turn/tool-loop.ts`) hashes a result's `content`, and after-use keeping runs on every model call. A fresh id per keep would change the content of identical repeated results (breaking the loop guard) and change the cached prefix on every call. `FullOutputs.keep` therefore returns the existing entry when the same tool's identical text is kept again.
3. **The trailer is its own last text part**, appended after `boundAgentToolResult`. Appended inside the clipped text, the aggregate clip in `clipToolResultContent` would drop it. Shortening code finds it through `details.fullOutput` and strips it before shortening.
4. **Non-object `details`.** `details` is the raw result for JSON results. When it is not a plain object (an array or a string), the plan records `{ result: <details>, fullOutput }`, so every kept result carries `details.fullOutput`.
5. **`onToolCompleted` keeps the raw result.** The completion passed to audit hooks and history keeping (`result` in `execute`'s `finally`) stays the untrailered raw result, as today. Only the model's copy gets the trailer. A stored turn transcript can still replay a trailer whose id is gone in a later turn; `read_output` answers it as gone.
6. **`selectContext` puts the trailer back on every result it shortens**, before or after use. The spec names only after-use shortening, but the delivered trailer would otherwise be cut along with the body of an unread result.
7. **Call ids.** Entries kept at shortening time record the provider wire id (`message.toolCallId`); the namespaced `executionId` exists only in `execute`. Background shell entries are named `shell` with no call id, also for `user_computer_shell`, because `host.pendingShells` carries no tool name.
8. **Exclusions.** Results that are never shortened (`VERBATIM_TOOL_RESULTS`, verbatim MCP servers, `UNSHORTENED_TOOL_RESULTS`) are excluded by the callers' existing checks (`keepToolResultWhole` in `execute`; the `UNSHORTENED_TOOL_RESULTS` and `keptWhole` skips in `shortenOlderResults`; the verbatim check in `selectContext`), so the keep module does not import `runtime-context.ts` and no import cycle forms. The keep module lists the rest: `/secret/i`, `read_meeting_transcript`, `read_file`, `web_fetch`, `browser_snapshot`, `computer_observe`, `read_history`, `search_history`, `read_output`.
9. **Registration.** "The built-in tool bridge" is `CORE_BUILTIN_TOOL_NAMES` (`tools/builtin-tool-bridge.ts`), so `read_output` is listed rather than deferred behind `find_tool`. `run-tools.ts` has no separate helper built-in list: helper runs get every built-in `selectBuiltinToolsForRun` offers that is not in `SUBAGENT_HIDDEN_TOOLS`, and `read_output` never reaches `applyTool` because the runtime answers it (as it does `update_plan`). So helper registration means leaving it out of `SUBAGENT_HIDDEN_TOOLS`, which a test pins. The plan also adds it to `OWN_PROMPT_ONLY_TOOLS` (a routine with its owner's computer), which the spec does not list, so that routine can read back its own cut `user_computer_shell` output. `read_output` IS added to `OWN_STATE_RESULT_TOOLS` (controller correction): it rereads only text this run already received, and the original call already applied its own taint class. Tainting on reread would make a run that only read its own computer's shell output start asking for approval on laptop commands, which commit 25cc57c09 fixed.
10. **Bytes.** The definition adds 474 bytes to the owner-chat tool list, not about 300. The budget moves from 39,730 (the measured current size) to 40,204.
11. **JSON rendering.** Plain `JSON.stringify(value, null, 2)` keeps a string with newlines on one line, which contradicts the spec's stated purpose. The plan pretty-prints with two-space indents and writes each `\n` escape inside a string as a real line break.
12. **Store limits** are counted in UTF-16 characters (2 Mi per entry, 16 Mi per run), which is what JavaScript strings hold.
13. **ACP.** The store lives in ACP's per-turn tool host. ACP has no after-use shortening (the CLI owns its context), so only delivery trailers and background shells apply there.

`read_output` paging with `find`: `from` and `to` bound the search, the header counts matches before `from`, and the next `from` is the first match not shown.

---

## File structure

| File                                                                              | Responsibility                                                                                                  |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `packages/adapters/src/runtime/full-outputs/full-output-text.ts` (new)            | `cleanToolText`, `SECRET_TOOL`, and rendering a result (shell, JSON, agent text parts) or context text as lines |
| `packages/adapters/src/runtime/full-outputs/full-output-text.test.ts` (new)       | Rendering tests                                                                                                 |
| `packages/adapters/src/runtime/full-outputs/full-outputs.ts` (new)                | The `FullOutputs` store, its limits and ids, `outputLines`, `fullOutputOf`, `withFullOutputDetails`             |
| `packages/adapters/src/runtime/full-outputs/full-outputs.test.ts` (new)           | Store tests                                                                                                     |
| `packages/adapters/src/runtime/full-outputs/read-output.ts` (new)                 | `read_output`'s ranges, find, caps and answer                                                                   |
| `packages/adapters/src/runtime/full-outputs/read-output.test.ts` (new)            | `read_output` tests                                                                                             |
| `packages/adapters/src/runtime/full-outputs/read-output.tool-definition.ts` (new) | `READ_OUTPUT` name, description and input schema                                                                |
| `packages/adapters/src/runtime/full-outputs/full-output-keep.ts` (new)            | Which results are kept, keeping at execute, context and shell time, the trailer part, splitting it off          |
| `packages/adapters/src/runtime/full-outputs/full-output-keep.test.ts` (new)       | Keep rule tests                                                                                                 |
| `packages/adapters/src/runtime/context/runtime-context.prompt.ts`                 | Trailer, gone message and `read_output` headers                                                                 |
| `packages/adapters/src/runs/turn/tool-step-calls.ts`                              | Imports `cleanToolText` and `SECRET_TOOL` from the new module                                                   |
| `packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts`                      | `ToolHost.fullOutputs`; keep before clipping; trailer; answer `read_output`; activity label                     |
| `packages/adapters/src/runtime/pi/tools/pi-runtime-tool-dispatch.test.ts`         | Delivery trailer and runtime-answered `read_output`                                                             |
| `packages/adapters/src/runtime/pi/pi-runtime.ts`                                  | Creates the store; passes it to the context policy and finished shells                                          |
| `packages/adapters/src/runtime/acp/acp-runtime.ts`                                | Creates the store; passes it to finished shells                                                                 |
| `packages/adapters/src/runtime/context/context-selection.ts`                      | `ContextMessage.details`, `keepFullOutput` option, trailer kept through truncation                              |
| `packages/adapters/src/runtime/context/context-selection.test.ts`                 | Truncation trailer tests                                                                                        |
| `packages/adapters/src/runtime/context/runtime-context.ts`                        | `fullOutputs` option; after-use trailer and keeping                                                             |
| `packages/adapters/src/runtime/context/runtime-context.test.ts`                   | After-use trailer tests                                                                                         |
| `packages/adapters/src/computers/sandbox/shell-command-stream.ts`                 | Keep and name each cut finished stream                                                                          |
| `packages/adapters/src/computers/sandbox/shell-command-stream.test.ts`            | Finished stream test                                                                                            |
| `packages/adapters/src/tools/builtin.tool-definition.ts`                          | Adds `readOutputTool` to `builtinAgentTools`                                                                    |
| `packages/adapters/src/tools/builtin-tool-bridge.ts`                              | `read_output` in `CORE_BUILTIN_TOOL_NAMES`                                                                      |
| `packages/adapters/src/tools/builtin-tool-bridge.test.ts`                         | Listed names and byte budget                                                                                    |
| `packages/adapters/src/runs/tools/run-tool-selection.ts`                          | `READ_ONLY_AGENT_TOOLS`, `OWN_PROMPT_ONLY_TOOLS`                                                                |
| `packages/adapters/src/runs/tools/run-tool-selection.test.ts`                     | Offered to helper, webhook and own-computer routine runs                                                        |
| `packages/adapters/src/runs/executor/executor-readonly-approval.test.ts`          | Own-computer routine's allowed list gains `read_output`                                                         |
| `packages/contracts/src/bots/builtin-tools.ts`                                    | `BUILTIN_TOOL_NAMES`                                                                                            |
| `packages/core/src/runs/action-approval.ts`                                       | `OUTSIDE_RUN_SAFE_BUILTIN_TOOLS`                                                                                |
| `packages/core/src/runs/action-approval.test.ts`                                  | No approval in a webhook run                                                                                    |
| `packages/core/src/avatars/logo-avatar-activity.ts`                               | `READING_TOOLS`                                                                                                 |
| `packages/testkit/src/evals/suites/full-outputs.ts` (new)                         | Eval case: read the cut log back instead of rerunning                                                           |
| `packages/testkit/src/cli/evals.ts`                                               | Registers the `full-outputs` suite                                                                              |

---

### Task 1: Render and clean a tool result as lines

**Files:**

- Create: `packages/adapters/src/runtime/full-outputs/full-output-text.ts`
- Create: `packages/adapters/src/runtime/full-outputs/full-output-text.test.ts`
- Modify: `packages/adapters/src/runs/turn/tool-step-calls.ts:1-66,94-95`

- [ ] **Step 1: Write the failing test**

`packages/adapters/src/runtime/full-outputs/full-output-text.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { renderContextText, renderToolResult } from "./full-output-text.js";

describe("renderToolResult", () => {
  it("writes a shell result as its streams and exit code", () => {
    expect(renderToolResult({ stdout: "built\n", stderr: "warning: slow\n", code: 2 })).toBe(
      "stdout:\nbuilt\nstderr:\nwarning: slow\nexit code: 2",
    );
  });

  it("writes JSON with two-space indents and the line breaks in its strings as lines", () => {
    expect(renderToolResult({ items: [{ log: "first\nsecond" }], path: "C:\\new" })).toBe(
      '{\n  "items": [\n    {\n      "log": "first\nsecond"\n    }\n  ],\n  "path": "C:\\\\new"\n}',
    );
  });

  it("joins an agent result's text parts with blank lines and leaves images out", () => {
    expect(
      renderToolResult({
        kind: "agent_tool_result",
        content: [
          { type: "text", text: "one" },
          { type: "image", data: "aW1n", mimeType: "image/png" },
          { type: "text", text: "two" },
        ],
        details: {},
      }),
    ).toBe("one\n\ntwo");
  });

  it("renders context text that is JSON as the result itself would be", () => {
    const result = { stdout: "a\nb", stderr: "", code: 0 };
    expect(renderContextText(JSON.stringify(result))).toBe(renderToolResult(result));
    expect(renderContextText("plain text")).toBe("plain text");
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run packages/adapters/src/runtime/full-outputs/full-output-text.test.ts`
Expected: FAIL, `Failed to load url ./full-output-text.js` (the module does not exist).

- [ ] **Step 3: Implement**

`packages/adapters/src/runtime/full-outputs/full-output-text.ts`:

```ts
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
function isShellResult(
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

/** A tool result as lines: shell streams and exit code, text parts, or readable JSON. */
export function renderToolResult(result: unknown): string {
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

/** Text from the model's context, rendered as its result would be when the text is JSON. */
export function renderContextText(text: string): string {
  try {
    return renderToolResult(JSON.parse(text));
  } catch (error) {
    if (error instanceof SyntaxError) return text;
    throw error;
  }
}
```

In `packages/adapters/src/runs/turn/tool-step-calls.ts`, remove the moved code and import it instead.

Replace:

```ts
import { sanitizeSensitiveText } from "../../runtime/pi/pi-runtime-errors.js";
```

with:

```ts
import { cleanToolText, SECRET_TOOL } from "../../runtime/full-outputs/full-output-text.js";
```

Replace:

```ts
/**
 * Text bounded to `max` characters, keeping its start and end (where a command's output usually
 * ends with what matters) and saying how much was left out, so it never reads as unfinished.
 * Secrets are redacted in each kept part, with a margin so one cut at the edge is still caught.
 */
/** A JSON field whose name says it holds a credential, with its string value. */
const CREDENTIAL_FIELD =
  /("[\w-]*(?:api[_-]?key|token|password|passwd|secret|authorization|credential)[\w-]*"\s*:\s*)"(?:[^"\\]|\\.)*"/gi;

function cleanToolText(text: string, secrets: string[]): string {
  return sanitizeSensitiveText(redactSecrets(text, secrets)).replace(
    CREDENTIAL_FIELD,
    '$1"[redacted]"',
  );
}

const notKept
```

with:

```ts
const notKept
```

Replace:

```ts
export function bounded(text: string, max: number, secrets: string[] = []): string {
```

with:

```ts
/**
 * Text bounded to `max` characters, keeping its start and end (where a command's output usually
 * ends with what matters) and saying how much was left out, so it never reads as unfinished.
 * Secrets are redacted in each kept part, with a margin so one cut at the edge is still caught.
 */
export function bounded(text: string, max: number, secrets: string[] = []): string {
```

Replace:

```ts
/** Tools whose results carry secret values or their names are not kept. */
const SECRET_TOOL = /secret/i;
```

with nothing (delete those three lines). `redactSecrets` stays imported: `keptTurnTranscript` still uses it.

- [ ] **Step 4: Run the tests to see them pass**

Run: `pnpm vitest run packages/adapters/src/runtime/full-outputs/full-output-text.test.ts packages/adapters/src/runs/turn/tool-step-outcomes.test.ts packages/adapters/src/runtime/pi/pi-runtime-history.test.ts`
Expected: PASS (the moved cleaning keeps the existing history tests green).

- [ ] **Step 5: Format and commit**

```bash
pnpm exec biome check --write packages/adapters/src/runtime/full-outputs/full-output-text.ts packages/adapters/src/runtime/full-outputs/full-output-text.test.ts packages/adapters/src/runs/turn/tool-step-calls.ts
git add packages/adapters/src/runtime/full-outputs/full-output-text.ts packages/adapters/src/runtime/full-outputs/full-output-text.test.ts packages/adapters/src/runs/turn/tool-step-calls.ts
git commit -m "Render a tool result as lines and share its cleaning"
```

---

### Task 2: The `FullOutputs` store and its limits

**Files:**

- Create: `packages/adapters/src/runtime/full-outputs/full-outputs.ts`
- Create: `packages/adapters/src/runtime/full-outputs/full-outputs.test.ts`

- [ ] **Step 1: Write the failing test**

`packages/adapters/src/runtime/full-outputs/full-outputs.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { FullOutputs, randomFullOutputId } from "./full-outputs.js";

const counter = () => {
  let n = 0;
  return () => `out_test${String(++n).padStart(4, "0")}`;
};

describe("FullOutputs", () => {
  it("gives each output an out_ id and counts its lines", () => {
    expect(randomFullOutputId()).toMatch(/^out_[a-z0-9]{8}$/);
    const store = new FullOutputs(undefined, counter());
    expect(store.keep({ toolName: "shell", toolCallId: "call-1", text: "one\ntwo\n" })).toEqual({
      id: "out_test0001",
      lines: 2,
    });
    expect(store.get("out_test0001")).toEqual({
      id: "out_test0001",
      toolName: "shell",
      toolCallId: "call-1",
      text: "one\ntwo\n",
      lines: 2,
      cut: false,
    });
  });

  it("cuts an output over the entry limit at its last line break before the limit", () => {
    const store = new FullOutputs({ entry: 20, run: 100 }, counter());
    const { id, lines } = store.keep({ toolName: "shell", text: "aaaa\nbbbb\ncccc\ndddd\neeee\n" });
    expect(lines).toBe(4);
    expect(store.get(id)).toMatchObject({ text: "aaaa\nbbbb\ncccc\ndddd", cut: true });
  });

  it("drops the oldest outputs when a new one would pass the run limit", () => {
    const store = new FullOutputs({ entry: 100, run: 25 }, counter());
    const first = store.keep({ toolName: "shell", text: "a".repeat(10) });
    const second = store.keep({ toolName: "shell", text: "b".repeat(10) });
    const third = store.keep({ toolName: "shell", text: "c".repeat(10) });
    expect(store.get(first.id)).toBeUndefined();
    expect(store.get(second.id)?.text).toBe("b".repeat(10));
    expect(store.get(third.id)?.text).toBe("c".repeat(10));
  });

  it("returns the same id when a tool's same text is kept again", () => {
    const store = new FullOutputs(undefined, counter());
    const first = store.keep({ toolName: "shell", text: "same log" });
    expect(store.keep({ toolName: "shell", text: "same log" })).toEqual(first);
    expect(store.keep({ toolName: "web_search", text: "same log" }).id).not.toBe(first.id);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run packages/adapters/src/runtime/full-outputs/full-outputs.test.ts`
Expected: FAIL, `Failed to load url ./full-outputs.js`.

- [ ] **Step 3: Implement**

`packages/adapters/src/runtime/full-outputs/full-outputs.ts`:

```ts
import { randomBytes } from "node:crypto";
import { sliceWellFormed } from "@rakazo/core";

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
}

/** Characters kept per output (about 2 MB) and per run (about 16 MB). */
export const FULL_OUTPUT_MAX_CHARS = 2 * 1024 * 1024;
export const FULL_OUTPUTS_RUN_MAX_CHARS = 16 * 1024 * 1024;

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

export function randomFullOutputId(): string {
  return `out_${Array.from(randomBytes(8), (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join("")}`;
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
    private readonly newId: () => string = randomFullOutputId,
  ) {}

  /**
   * Keeping a tool's same text again returns its entry, so a repeated call's result, and every
   * context that names it, stays the same.
   */
  keep(input: { toolName: string; toolCallId?: string; text: string }): FullOutputRef {
    const { text, cut } = cutAtLineBreak(input.text, this.limits.entry);
    for (const entry of this.entries.values())
      if (entry.toolName === input.toolName && entry.text === text)
        return { id: entry.id, lines: entry.lines };
    for (const [id, entry] of this.entries) {
      if (this.chars + text.length <= this.limits.run) break;
      this.entries.delete(id);
      this.chars -= entry.text.length;
    }
    let id = this.newId();
    while (this.entries.has(id)) id = this.newId();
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
```

- [ ] **Step 4: Run it to see it pass**

Run: `pnpm vitest run packages/adapters/src/runtime/full-outputs/full-outputs.test.ts`
Expected: PASS.

- [ ] **Step 5: Format and commit**

```bash
pnpm exec biome check --write packages/adapters/src/runtime/full-outputs/full-outputs.ts packages/adapters/src/runtime/full-outputs/full-outputs.test.ts
git add packages/adapters/src/runtime/full-outputs/full-outputs.ts packages/adapters/src/runtime/full-outputs/full-outputs.test.ts
git commit -m "Keep full tool outputs in memory for a run"
```

---

### Task 3: `read_output`: ranges, find, caps and gone ids

**Files:**

- Modify: `packages/adapters/src/runtime/context/runtime-context.prompt.ts` (append at the end)
- Create: `packages/adapters/src/runtime/full-outputs/read-output.ts`
- Create: `packages/adapters/src/runtime/full-outputs/read-output.tool-definition.ts`
- Create: `packages/adapters/src/runtime/full-outputs/read-output.test.ts`

- [ ] **Step 1: Write the failing test**

`packages/adapters/src/runtime/full-outputs/read-output.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  FULL_OUTPUT_GONE,
  READ_OUTPUT_REVERSED,
  readOutputLinesHeader,
  readOutputMatchesHeader,
  readOutputNext,
  readOutputPastEnd,
} from "../context/runtime-context.prompt.js";
import { TOOL_RESULT_TEXT_LIMIT } from "../pi/pi-runtime-limits.js";
import { FullOutputs } from "./full-outputs.js";
import { readOutput, readOutputResult } from "./read-output.js";

function storeWith(text: string) {
  const store = new FullOutputs(undefined, () => "out_test0001");
  store.keep({ toolName: "shell", text });
  return store;
}

const numbered = (count: number, line: (n: number) => string = (n) => `line ${n}`) =>
  Array.from({ length: count }, (_, index) => line(index + 1)).join("\n");

describe("readOutput", () => {
  it("returns a line range, numbered, and names the lines it showed", () => {
    expect(readOutput(storeWith(numbered(10)), { id: "out_test0001", from: 2, to: 4 })).toEqual({
      text: `${readOutputLinesHeader(2, 4, 10, false)}\n2:line 2\n3:line 3\n4:line 4`,
      fullOutput: { id: "out_test0001", lines: 10, from: 2, to: 4 },
    });
  });

  it("starts at line 1 and stops within the cap, naming the next from", () => {
    const store = storeWith(numbered(2_000, (n) => `${n}`.padEnd(40, ".")));
    const { text, fullOutput } = readOutput(store, { id: "out_test0001" });
    const last = fullOutput!.to!;
    expect(text.length).toBeLessThanOrEqual(TOOL_RESULT_TEXT_LIMIT);
    expect(fullOutput?.from).toBe(1);
    expect(text.startsWith(readOutputLinesHeader(1, last, 2_000, false))).toBe(true);
    expect(text.endsWith(`\n${readOutputNext(last + 1)}`)).toBe(true);
  });

  it("finds lines ignoring case, with context, merging windows that overlap", () => {
    const text = numbered(40, (n) => ([10, 13, 30].includes(n) ? `Error at ${n}` : `ok ${n}`));
    expect(
      readOutput(storeWith(text), { id: "out_test0001", find: "ERROR", context: 2 }).text,
    ).toBe(
      [
        readOutputMatchesHeader(1, 3, 3, 40, false),
        "8-ok 8",
        "9-ok 9",
        "10:Error at 10",
        "11-ok 11",
        "12-ok 12",
        "13:Error at 13",
        "14-ok 14",
        "15-ok 15",
        "--",
        "28-ok 28",
        "29-ok 29",
        "30:Error at 30",
        "31-ok 31",
        "32-ok 32",
      ].join("\n"),
    );
  });

  it("matches find as plain text, never as a pattern", () => {
    const result = readOutput(storeWith("a.b\naxb"), {
      id: "out_test0001",
      find: "A.B",
      context: 0,
    });
    expect(result.text).toBe(`${readOutputMatchesHeader(1, 1, 1, 2, false)}\n1:a.b`);
  });

  it("returns at most 50 matches and names the next from", () => {
    const store = storeWith(numbered(120, (n) => `match ${n}`));
    const { text } = readOutput(store, { id: "out_test0001", find: "match", context: 0 });
    expect(text.startsWith(readOutputMatchesHeader(1, 50, 120, 120, false))).toBe(true);
    expect(text.endsWith(`\n50:match 50\n${readOutputNext(51)}`)).toBe(true);
  });

  it("counts the matches before from when paging through them", () => {
    const store = storeWith(numbered(120, (n) => `match ${n}`));
    const { text } = readOutput(store, { id: "out_test0001", find: "match", context: 0, from: 51 });
    expect(text.startsWith(readOutputMatchesHeader(51, 100, 120, 120, false))).toBe(true);
  });

  it("says an unknown or dropped id is gone", () => {
    expect(readOutput(new FullOutputs(), { id: "out_missing0" })).toEqual({
      text: FULL_OUTPUT_GONE,
    });
  });

  it("refuses a range past the end or backwards", () => {
    const store = storeWith(numbered(5));
    expect(readOutput(store, { id: "out_test0001", from: 9 }).text).toBe(readOutputPastEnd(9, 5));
    expect(readOutput(store, { id: "out_test0001", from: 4, to: 2 }).text).toBe(
      READ_OUTPUT_REVERSED,
    );
  });

  it("says where an output cut for size stops", () => {
    const store = new FullOutputs({ entry: 8, run: 100 }, () => "out_test0001");
    store.keep({ toolName: "shell", text: "one\ntwo\nthree\n" });
    expect(readOutput(store, { id: "out_test0001" }).text).toBe(
      `${readOutputLinesHeader(1, 2, 2, true)}\n1:one\n2:two`,
    );
  });
});

describe("readOutputResult", () => {
  it("answers with the text and records the lines it showed in details", () => {
    expect(readOutputResult(storeWith("only"), { id: "out_test0001" })).toEqual({
      content: [{ type: "text", text: `${readOutputLinesHeader(1, 1, 1, false)}\n1:only` }],
      details: { fullOutput: { id: "out_test0001", lines: 1, from: 1, to: 1 } },
    });
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run packages/adapters/src/runtime/full-outputs/read-output.test.ts`
Expected: FAIL, `Failed to load url ./read-output.js` (and the prompt exports are missing).

- [ ] **Step 3: Implement**

Append to `packages/adapters/src/runtime/context/runtime-context.prompt.ts`:

```ts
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
```

`packages/adapters/src/runtime/full-outputs/read-output.tool-definition.ts`:

```ts
import type { ConnectorTool } from "@rakazo/adapter-kit";

export const READ_OUTPUT = "read_output";

/** Answered inside the runtime from the run's own full outputs (see read-output.ts). */
export const readOutputTool: ConnectorTool = {
  name: READ_OUTPUT,
  description: "Read a cut tool result by its out_ id: a line range, or the lines containing find.",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string" },
      from: { type: "integer", minimum: 1 },
      to: { type: "integer", minimum: 1 },
      find: { type: "string", maxLength: 200, description: "Text to find, ignoring case" },
      context: {
        type: "integer",
        minimum: 0,
        maximum: 10,
        description: "Lines around each match; default 3",
      },
    },
    required: ["id"],
  },
  readOnly: true,
};
```

`packages/adapters/src/runtime/full-outputs/read-output.ts`:

```ts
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
  store: FullOutputs,
  args: ReadOutputArgs,
): { text: string; fullOutput?: FullOutputRef } {
  const entry = store.get(args.id);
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
export function readOutputResult(store: FullOutputs, args: Record<string, unknown>) {
  const { text, fullOutput } = readOutput(store, readOutputArgs(args));
  return {
    content: [{ type: "text" as const, text }],
    details: fullOutput ? { fullOutput } : {},
  };
}
```

- [ ] **Step 4: Run it to see it pass**

Run: `pnpm vitest run packages/adapters/src/runtime/full-outputs/read-output.test.ts`
Expected: PASS.

- [ ] **Step 5: Format and commit**

```bash
pnpm exec biome check --write packages/adapters/src/runtime/context/runtime-context.prompt.ts packages/adapters/src/runtime/full-outputs/read-output.ts packages/adapters/src/runtime/full-outputs/read-output.tool-definition.ts packages/adapters/src/runtime/full-outputs/read-output.test.ts
git add packages/adapters/src/runtime/context/runtime-context.prompt.ts packages/adapters/src/runtime/full-outputs/read-output.ts packages/adapters/src/runtime/full-outputs/read-output.tool-definition.ts packages/adapters/src/runtime/full-outputs/read-output.test.ts
git commit -m "Read a kept full output by line range or matching text"
```

---

### Task 4: Keep cut results at execute time and name them in a trailer

**Files:**

- Modify: `packages/adapters/src/runtime/context/runtime-context.prompt.ts` (append the trailer)
- Create: `packages/adapters/src/runtime/full-outputs/full-output-keep.ts`
- Create: `packages/adapters/src/runtime/full-outputs/full-output-keep.test.ts`
- Modify: `packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts:43-54,541-543,597,648-666,694-695,841-842`
- Modify: `packages/adapters/src/runtime/pi/pi-runtime.ts:308-330` (host literal)
- Modify: `packages/adapters/src/runtime/acp/acp-runtime.ts:793-833` (`toolHost`)
- Modify: `packages/adapters/src/runtime/pi/tools/pi-runtime-tool-dispatch.test.ts:2900-2904` (the aggregate budget test now expects the trailer) and two new tests after it

- [ ] **Step 1: Write the failing tests**

`packages/adapters/src/runtime/full-outputs/full-output-keep.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { fullOutputTrailer } from "../context/runtime-context.prompt.js";
import { TOOL_RESULT_TEXT_LIMIT } from "../pi/pi-runtime-limits.js";
import { keepCutResult, keepShortenedText, withFullOutput } from "./full-output-keep.js";
import { renderToolResult } from "./full-output-text.js";
import { FullOutputs } from "./full-outputs.js";

const counter = () => {
  let n = 0;
  return () => `out_test${String(++n).padStart(4, "0")}`;
};
const longLog = Array.from({ length: 1_000 }, (_, n) => `step ${n + 1} done`).join("\n");

describe("keepCutResult", () => {
  it("keeps a result the model receives cut, rendered and cleaned", () => {
    const store = new FullOutputs(undefined, counter());
    const result = { stdout: `${longLog}\nusing fake-run-secret-0000`, stderr: "", code: 1 };
    const ref = keepCutResult(
      store,
      { toolName: "shell", toolCallId: "exec-1", secrets: ["fake-run-secret-0000"] },
      result,
    );
    expect(ref).toEqual({ id: "out_test0001", lines: 1_004 });
    expect(store.get("out_test0001")).toMatchObject({
      toolCallId: "exec-1",
      text: renderToolResult({ ...result, stdout: `${longLog}\nusing [redacted]` }),
    });
  });

  it("keeps nothing the model receives whole", () => {
    expect(
      keepCutResult(
        new FullOutputs(),
        { toolName: "shell" },
        { stdout: "ok", stderr: "", code: 0 },
      ),
    ).toBeUndefined();
  });

  it("keeps an agent result whose text parts together pass the limit", () => {
    const store = new FullOutputs(undefined, counter());
    const half = "x".repeat(TOOL_RESULT_TEXT_LIMIT / 2 + 1);
    const ref = keepCutResult(
      store,
      { toolName: "mcp__docs__fetch" },
      {
        kind: "agent_tool_result",
        content: [
          { type: "text", text: half },
          { type: "text", text: half },
        ],
        details: {},
      },
    );
    expect(store.get(ref!.id)?.text).toBe(`${half}\n\n${half}`);
  });

  it("never keeps the secret tools or tools that page or look again", () => {
    const store = new FullOutputs();
    const cut = { stdout: longLog, stderr: "", code: 0 };
    for (const toolName of [
      "list_secrets",
      "read_meeting_transcript",
      "read_file",
      "web_fetch",
      "browser_snapshot",
      "computer_observe",
      "read_history",
      "search_history",
      "read_output",
    ])
      expect(keepCutResult(store, { toolName }, cut), toolName).toBeUndefined();
  });
});

describe("keepShortenedText", () => {
  it("keeps context text under the id its delivered result would have had", () => {
    const store = new FullOutputs(undefined, counter());
    const result = { stdout: longLog, stderr: "", code: 0 };
    const delivered = keepCutResult(store, { toolName: "shell" }, result);
    expect(keepShortenedText(store, { toolName: "shell" }, JSON.stringify(result))).toEqual(
      delivered,
    );
  });
});

describe("withFullOutput", () => {
  it("adds the trailer as the last part and records the full output in details", () => {
    const fullOutput = { id: "out_test0001", lines: 12 };
    expect(
      withFullOutput(
        { content: [{ type: "text", text: "cut…" }], details: { code: 1 } },
        fullOutput,
      ),
    ).toEqual({
      content: [
        { type: "text", text: "cut…" },
        { type: "text", text: fullOutputTrailer(fullOutput) },
      ],
      details: { code: 1, fullOutput },
    });
    expect(withFullOutput({ content: [], details: ["row"] }, fullOutput).details).toEqual({
      result: ["row"],
      fullOutput,
    });
  });
});
```

In `packages/adapters/src/runtime/pi/tools/pi-runtime-tool-dispatch.test.ts`, add these imports at the top level (with the other imports, around line 520):

```ts
import { FULL_OUTPUT_GONE, fullOutputTrailer } from "../../context/runtime-context.prompt.js";
import { readOutputTool } from "../../full-outputs/read-output.tool-definition.js";
```

The existing test "clips structured tool results to one aggregate text budget" sends text parts that together pass the limit, so its result is now kept and gains a trailer part. Replace its last four lines:

```ts
expect(result.content).toHaveLength(3);
expect(result.content[0]).toEqual({ type: "text", text: first });
expect(result.content[1]).toEqual(image);
expect(result.content[2]).toEqual({ type: "text", text: "bbbbb…" });
```

with (the kept text is the three text parts joined with blank lines, so 5 lines):

```ts
expect(result.content).toHaveLength(4);
expect(result.content[0]).toEqual({ type: "text", text: first });
expect(result.content[1]).toEqual(image);
expect(result.content[2]).toEqual({ type: "text", text: "bbbbb…" });
const { fullOutput } = (
  fakeAgentState.toolResult as { details: { fullOutput: { id: string; lines: number } } }
).details;
expect(fullOutput.lines).toBe(5);
expect(result.content[3]).toEqual({ type: "text", text: fullOutputTrailer(fullOutput) });
```

Then add these two tests directly after the test "clips structured tool results to one aggregate text budget" (same `describe`, so the `beforeEach` that resets `fakeAgentState` applies):

```ts
it("names a cut result's full output after its text and in its details", async () => {
  const log = Array.from(
    { length: 2_000 },
    (_, line) => `line ${line + 1}: build step finished`,
  ).join("\n");
  fakeAgentState.invoke = {
    name: "destination_write",
    args: { collection: "notes", title: "Result", body: "Done" },
  };
  const executeTool = vi.fn(async () => ({ stdout: log, stderr: "", code: 1 }));

  for await (const _event of new PiAgentRuntime().run(
    {
      botId: "b",
      threadId: "t",
      runId: "full-output",
      prompt: "build it",
      instructions: "Use the destination.",
      history: [],
      tools: [destinationTool, readOutputTool],
      model: { provider: "test", id: "dispatch-test-model" },
      executeTool,
    },
    {
      operationId: "full-output",
      traceId: "full-output",
      spaceId: "w",
      userId: "u",
      signal: new AbortController().signal,
    },
  )) {
    // Exhaust so the fake agent executes the tool.
  }

  const result = fakeAgentState.toolResult as {
    content: Array<{ type: string; text: string }>;
    details: { fullOutput: { id: string; lines: number } };
  };
  expect(result.details.fullOutput).toEqual({
    id: expect.stringMatching(/^out_[a-z0-9]{8}$/),
    lines: 2_003,
  });
  expect(result.content).toHaveLength(2);
  expect(result.content[0]!.text.length).toBeLessThanOrEqual(TOOL_RESULT_TEXT_LIMIT + 1);
  expect(result.content[1]).toEqual({
    type: "text",
    text: fullOutputTrailer(result.details.fullOutput),
  });
});

it("answers read_output inside the runtime without the executor", async () => {
  fakeAgentState.invoke = { name: "read_output", args: { id: "out_missing0" } };
  const executeTool = vi.fn();

  for await (const _event of new PiAgentRuntime().run(
    {
      botId: "b",
      threadId: "t",
      runId: "read-output",
      prompt: "read it",
      instructions: "Read the output.",
      history: [],
      tools: [readOutputTool],
      model: { provider: "test", id: "dispatch-test-model" },
      executeTool,
    },
    {
      operationId: "read-output",
      traceId: "read-output",
      spaceId: "w",
      userId: "u",
      signal: new AbortController().signal,
    },
  )) {
    // Exhaust so the fake agent executes the tool.
  }

  expect(executeTool).not.toHaveBeenCalled();
  expect(fakeAgentState.toolResult).toEqual({
    content: [{ type: "text", text: FULL_OUTPUT_GONE }],
    details: {},
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run packages/adapters/src/runtime/full-outputs/full-output-keep.test.ts packages/adapters/src/runtime/pi/tools/pi-runtime-tool-dispatch.test.ts -t "full output|read_output|keepCutResult|keepShortenedText|withFullOutput"`
Expected: FAIL: `full-output-keep.js` cannot be loaded, `fullOutputTrailer` is not exported, and the dispatch tests find no `details.fullOutput` and see the executor called for `read_output`.

- [ ] **Step 3: Implement**

Append to `packages/adapters/src/runtime/context/runtime-context.prompt.ts` (and add `import type { FullOutputRef } from "../full-outputs/full-outputs.js";` at the top, after the existing `import type`):

```ts
/** Names a cut result's full text, which read_output reads back within the run. */
export function fullOutputTrailer(ref: FullOutputRef): string {
  const shown =
    ref.from === undefined || ref.to === undefined
      ? ""
      : `; this read showed lines ${ref.from}-${ref.to}`;
  return `[Full output: ${ref.id}, ${ref.lines} ${ref.lines === 1 ? "line" : "lines"}${shown}. Read any part with read_output.]`;
}
```

`packages/adapters/src/runtime/full-outputs/full-output-keep.ts`:

```ts
import { READ_MEETING_TRANSCRIPT } from "../../meetings/meeting-chat.tool-definition.js";
import { fullOutputTrailer } from "../context/runtime-context.prompt.js";
import { TOOL_RESULT_TEXT_LIMIT } from "../pi/pi-runtime-limits.js";
import {
  agentResultTexts,
  cleanToolText,
  isAgentToolResult,
  renderContextText,
  renderToolResult,
  SECRET_TOOL,
} from "./full-output-text.js";
import type { FullOutputRef, FullOutputs } from "./full-outputs.js";
import { withFullOutputDetails } from "./full-outputs.js";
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

function keep(store: FullOutputs, call: KeptCall, text: string): FullOutputRef | undefined {
  if (SECRET_TOOL.test(call.toolName) || NEVER_KEPT.has(call.toolName)) return undefined;
  const clean = cleanToolText(text, call.secrets ?? []);
  if (!clean.trim()) return undefined;
  return store.keep({
    toolName: call.toolName,
    ...(call.toolCallId ? { toolCallId: call.toolCallId } : {}),
    text: clean,
  });
}

/** The length of the text the model is sent for a result before it is clipped. */
function deliveredLength(result: unknown): number {
  if (isAgentToolResult(result))
    return agentResultTexts(result).reduce((total, text) => total + text.length, 0);
  try {
    return JSON.stringify(result)?.length ?? 0;
  } catch (error) {
    // serializeToolResult answers "ok" for a result JSON cannot encode.
    if (error instanceof TypeError) return 0;
    throw error;
  }
}

/** Keeps a result the model receives cut. Callers pass no result they keep whole. */
export function keepCutResult(
  store: FullOutputs,
  call: KeptCall,
  result: unknown,
): FullOutputRef | undefined {
  if (deliveredLength(result) <= TOOL_RESULT_TEXT_LIMIT) return undefined;
  return keep(store, call, renderToolResult(result));
}

/** Keeps a result shortened in context that was not kept when delivered, from its context text. */
export function keepShortenedText(
  store: FullOutputs,
  call: KeptCall,
  text: string,
): FullOutputRef | undefined {
  return keep(store, call, renderContextText(text));
}

/** Keeps a finished background shell's long stream, which has no tool call of its own. */
export function shellStreamKeeper(store: FullOutputs, secrets?: readonly string[]) {
  return (text: string) =>
    keep(store, { toolName: "shell", ...(secrets ? { secrets } : {}) }, text);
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
  if (!fullOutput) return result;
  return {
    ...result,
    content: [...result.content, ...trailerContent(fullOutput)],
    details: withFullOutputDetails(result.details, fullOutput),
  } as T;
}
```

In `packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts`:

Add imports (Biome sorts them):

```ts
import { keepCutResult, withFullOutput } from "../../full-outputs/full-output-keep.js";
import type { FullOutputRef, FullOutputs } from "../../full-outputs/full-outputs.js";
import { readOutputResult } from "../../full-outputs/read-output.js";
import { READ_OUTPUT } from "../../full-outputs/read-output.tool-definition.js";
```

Replace:

```ts
let result: unknown;
let failure: unknown;
```

with:

```ts
let result: unknown;
let failure: unknown;
let fullOutput: FullOutputRef | undefined;
```

Replace:

```ts
              if (tool.name === "update_plan") return runUpdatePlan(host, args);
```

with:

```ts
              if (tool.name === "update_plan") return runUpdatePlan(host, args);
              if (tool.name === READ_OUTPUT) return readOutputResult(host.fullOutputs, args);
```

Replace:

```ts
                if (isAgentToolExecutionResult(result)) {
                  if (isToolPauseResult(result)) host.pausePending = true;
                  return keepToolResultWhole(tool.name, args)
                    ? result
                    : boundAgentToolResult(result);
                }
                const lifted = liftMcpResultImages(result);
```

with:

```ts
                const kept = {
                  toolName: tool.name,
                  toolCallId: executionId,
                  secrets: host.request.secrets,
                };
                if (isAgentToolExecutionResult(result)) {
                  if (isToolPauseResult(result)) host.pausePending = true;
                  if (keepToolResultWhole(tool.name, args)) return result;
                  fullOutput = keepCutResult(host.fullOutputs, kept, result);
                  return boundAgentToolResult(result);
                }
                const lifted = liftMcpResultImages(result);
                if (!keepToolResultWhole(tool.name, args))
                  fullOutput = keepCutResult(host.fullOutputs, kept, lifted.result);
```

Replace:

```ts
            if (keepToolResultWhole(tool.name, args)) return result as AgentToolResult<unknown>;
            return boundAgentToolResult(result as AgentToolResult<unknown>);
```

with:

```ts
            if (keepToolResultWhole(tool.name, args)) return result as AgentToolResult<unknown>;
            return withFullOutput(
              boundAgentToolResult(result as AgentToolResult<unknown>),
              fullOutput,
            );
```

In `interface ToolHost`, replace:

```ts
/** Shell commands that returned output and are still running. */
pendingShells: Array<Promise<FinishedShellCommand>>;
```

with:

```ts
/** Shell commands that returned output and are still running. */
pendingShells: Array<Promise<FinishedShellCommand>>;
/** The full text of results this run's model received cut, for read_output. */
fullOutputs: FullOutputs;
```

In `packages/adapters/src/runtime/pi/pi-runtime.ts`, add `import { FullOutputs } from "../full-outputs/full-outputs.js";` and in the `const host: ToolHost = {` literal replace:

```ts
          pendingShells: [],
          modelResponses: 0,
        };
```

with:

```ts
          pendingShells: [],
          fullOutputs: new FullOutputs(),
          modelResponses: 0,
        };
```

In `packages/adapters/src/runtime/acp/acp-runtime.ts`, add `import { FullOutputs } from "../full-outputs/full-outputs.js";` and in `toolHost` replace:

```ts
    pendingShells: [],
    modelResponses: 0,
  };
```

with:

```ts
    pendingShells: [],
    fullOutputs: new FullOutputs(),
    modelResponses: 0,
  };
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `pnpm vitest run packages/adapters/src/runtime/full-outputs packages/adapters/src/runtime/pi/tools/pi-runtime-tool-dispatch.test.ts packages/adapters/src/runtime/pi/pi-runtime-serialize.test.ts packages/adapters/src/runtime/acp`
Expected: PASS, including the updated aggregate budget test and the other clipping tests (results kept whole get no trailer).

Then check the size limit: `wc -l packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts` must print a number below 1,000.

- [ ] **Step 5: Format and commit**

```bash
pnpm exec biome check --write packages/adapters/src/runtime/context/runtime-context.prompt.ts packages/adapters/src/runtime/full-outputs packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts packages/adapters/src/runtime/pi/tools/pi-runtime-tool-dispatch.test.ts packages/adapters/src/runtime/pi/pi-runtime.ts packages/adapters/src/runtime/acp/acp-runtime.ts
git add packages/adapters/src/runtime/context/runtime-context.prompt.ts packages/adapters/src/runtime/full-outputs/full-output-keep.ts packages/adapters/src/runtime/full-outputs/full-output-keep.test.ts packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts packages/adapters/src/runtime/pi/tools/pi-runtime-tool-dispatch.test.ts packages/adapters/src/runtime/pi/pi-runtime.ts packages/adapters/src/runtime/acp/acp-runtime.ts
git commit -m "Keep a cut tool result whole for the run and name it after the cut text"
```

---

### Task 5: Shortening after use and context truncation keep the trailer

**Files:**

- Modify: `packages/adapters/src/runtime/full-outputs/full-output-keep.ts` (add `splitFullOutputTrailer`)
- Modify: `packages/adapters/src/runtime/context/context-selection.ts:1-57,688-715`
- Modify: `packages/adapters/src/runtime/context/runtime-context.ts:1-30,182-200,563-605`
- Modify: `packages/adapters/src/runtime/pi/pi-runtime.ts:436-444`
- Modify: `packages/adapters/src/runtime/context/context-selection.test.ts` (two tests, after "marks a protected result as read when an assistant reply follows it")
- Modify: `packages/adapters/src/runtime/context/runtime-context.test.ts` (new `describe` at the end)

- [ ] **Step 1: Write the failing tests**

In `packages/adapters/src/runtime/context/context-selection.test.ts`, add `import { fullOutputTrailer } from "./runtime-context.prompt.js";` and, after the test "marks a protected result as read when an assistant reply follows it", add:

```ts
it("names a shortened result's full output after its shortened text", () => {
  const body = "evidence line\n".repeat(1_000);
  const kept: string[] = [];
  const fullOutput = { id: "out_test0001", lines: 1_000 };
  const selected = selectContext(
    [
      user("objective"),
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "run", name: "shell", arguments: {} }],
      },
      {
        role: "toolResult",
        toolCallId: "run",
        toolName: "shell",
        content: [{ type: "text", text: body }],
      },
      { role: "assistant", content: [{ type: "text", text: "It printed evidence." }] },
      user("next"),
    ],
    {
      budget,
      strategy: "retrieval",
      protectedIndexes: [1],
      keepFullOutput: (_message, text) => {
        kept.push(text);
        return fullOutput;
      },
    },
  );
  const parts = selected.messages[2]!.content as Array<{ type: string; text: string }>;
  expect(kept).toEqual([body]);
  expect(parts[0]!.text).toContain("Earlier result shortened after you read it");
  expect(parts.at(-1)).toEqual({ type: "text", text: fullOutputTrailer(fullOutput) });
  expect(selected.messages[2]).toMatchObject({ details: { fullOutput } });
});

it("keeps a re-shortened result's trailer and its after-use marker", () => {
  const fullOutput = { id: "out_test0002", lines: 1_000 };
  const once = shortenToolResultText(
    "evidence line\n".repeat(1_000),
    8_000,
    {},
    { afterUse: true },
  );
  const selected = selectContext(
    [
      user("objective"),
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "run", name: "shell", arguments: {} }],
      },
      {
        role: "toolResult",
        toolCallId: "run",
        toolName: "shell",
        details: { fullOutput },
        content: [
          { type: "text", text: once },
          { type: "text", text: fullOutputTrailer(fullOutput) },
        ],
      },
    ],
    {
      budget,
      strategy: "retrieval",
      keepFullOutput: () => {
        throw new Error("A result that names its full output is not kept again");
      },
    },
  );
  const parts = selected.messages[2]!.content as Array<{ type: string; text: string }>;
  expect(parts[0]!.text.length).toBeLessThan(once.length);
  expect(parts[0]!.text).toContain("Earlier result shortened after you read it");
  expect(parts[0]!.text).not.toContain("unavailable");
  expect(parts.at(-1)).toEqual({ type: "text", text: fullOutputTrailer(fullOutput) });
});
```

At the end of `packages/adapters/src/runtime/context/runtime-context.test.ts`, add (with `import { FullOutputs } from "../full-outputs/full-outputs.js";` and `import { fullOutputTrailer } from "./runtime-context.prompt.js";` at the top):

```ts
describe("full outputs of results shortened after use", () => {
  const call = (id: string, name: string) =>
    ({
      role: "assistant",
      content: [{ type: "toolCall", id, name, arguments: {} }],
      timestamp: 101,
    }) as unknown as Message;
  const result = (id: string, name: string, body: string, details?: Record<string, unknown>) =>
    ({
      role: "toolResult",
      toolCallId: id,
      toolName: name,
      content: [{ type: "text", text: body }],
      ...(details ? { details } : {}),
      isError: false,
      timestamp: 102,
    }) as Message;
  const shellOutput = "synthetic shell output ".repeat(3000);
  const lastPart = (messages: Message[], id: string) =>
    (
      messages.find(
        (message) => message.role === "toolResult" && message.toolCallId === id,
      ) as Extract<Message, { role: "toolResult" }>
    ).content.at(-1);

  it("keeps a result shortened after use and names it the same way on every call", () => {
    const { request, context } = fixture(2);
    for (const id of ["shell-1", "shell-2", "shell-3", "shell-4"])
      context.messages.push(call(id, "shell"), result(id, "shell", shellOutput));
    let n = 0;
    const store = new FullOutputs(undefined, () => `out_test${String(++n).padStart(4, "0")}`);
    const policy = createRuntimeContextPolicy(
      { ...request, contextStrategy: DEFAULT_CONTEXT_STRATEGY },
      undefined,
      { fullOutputs: store },
    );
    const trailer = { type: "text", text: fullOutputTrailer({ id: "out_test0001", lines: 1 }) };
    for (let call = 0; call < 2; call++) {
      const prepared = policy.prepareContext(context, { ...model, contextWindow: 100_000 });
      expect(lastPart(prepared.messages, "shell-1")).toEqual(trailer);
    }
    expect(store.get("out_test0001")?.text).toBe(shellOutput);
  });

  it("names the full output a shortened result already has, with the lines a read showed", () => {
    const { request, context } = fixture(2);
    const delivered = { id: "out_given001", lines: 40 };
    const read = { id: "out_given001", lines: 40, from: 1, to: 40 };
    context.messages.push(
      call("read-1", "read_output"),
      result("read-1", "read_output", "1:line\n".repeat(400), { fullOutput: read }),
      call("shell-0", "shell"),
      {
        ...result("shell-0", "shell", shellOutput, { fullOutput: delivered }),
        content: [
          { type: "text", text: shellOutput },
          { type: "text", text: fullOutputTrailer(delivered) },
        ],
      } as Message,
    );
    for (const id of ["shell-1", "shell-2", "shell-3", "shell-4"])
      context.messages.push(call(id, "shell"), result(id, "shell", shellOutput));
    const policy = createRuntimeContextPolicy({
      ...request,
      contextStrategy: DEFAULT_CONTEXT_STRATEGY,
    });
    const prepared = policy.prepareContext(context, { ...model, contextWindow: 100_000 });
    expect(lastPart(prepared.messages, "read-1")).toEqual({
      type: "text",
      text: fullOutputTrailer(read),
    });
    expect(lastPart(prepared.messages, "shell-0")).toEqual({
      type: "text",
      text: fullOutputTrailer(delivered),
    });
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run packages/adapters/src/runtime/context/context-selection.test.ts packages/adapters/src/runtime/context/runtime-context.test.ts -t "full output|trailer"`
Expected: FAIL: the `keepFullOutput` and `fullOutputs` options do not exist yet (type errors are ignored by vitest; the assertions fail because no trailer part is added).

- [ ] **Step 3: Implement**

Append to `packages/adapters/src/runtime/full-outputs/full-output-keep.ts` (and change the import to `import { fullOutputOf, withFullOutputDetails } from "./full-outputs.js";`):

```ts
/** A result's text without the trailer its details name, and the full output they name. */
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
```

In `packages/adapters/src/runtime/context/context-selection.ts`:

Add imports:

```ts
import { splitFullOutputTrailer, trailerContent } from "../full-outputs/full-output-keep.js";
import type { FullOutputRef } from "../full-outputs/full-outputs.js";
import { withFullOutputDetails } from "../full-outputs/full-outputs.js";
```

In `interface ContextMessage`, after `toolName?: string;` add:

```ts
  details?: unknown;
```

In `interface ContextSelectionOptions`, after `verbatimMcpServers?: VerbatimMcpServers;` add:

```ts
  /** Keeps the full text of a result this selection shortens that names no full output yet. */
  keepFullOutput?: (message: ContextMessage, text: string) => FullOutputRef | undefined;
```

In `selectContext`, replace:

```ts
          const text = shortenToolResultText(
            serialized,
            size,
            nativeCall ?? { name: message.toolName },
            { afterUse: index < latestAssistant },
          );
          if (text.length >= serialized.length) return message;
          shortenedCount += 1;
          return { ...message, content: [{ type: "text", text }, ...images] } as T;
```

with:

```ts
          // The trailer naming the full output goes back after the shortened text, never cut.
          const { body, fullOutput: named } = splitFullOutputTrailer(serialized, message.details);
          const text = shortenToolResultText(
            body,
            size,
            nativeCall ?? { name: message.toolName },
            { afterUse: index < latestAssistant },
          );
          if (text.length >= body.length) return message;
          const fullOutput = named ?? options.keepFullOutput?.(message, body);
          shortenedCount += 1;
          return {
            ...message,
            content: [{ type: "text", text }, ...trailerContent(fullOutput), ...images],
            ...(fullOutput && !named
              ? { details: withFullOutputDetails(message.details, fullOutput) }
              : {}),
          } as T;
```

In `packages/adapters/src/runtime/context/runtime-context.ts`:

Change `import type { Api, Context, Message, Model } from "@earendil-works/pi-ai";` to `import type { Api, Context, Message, Model, ToolResultMessage } from "@earendil-works/pi-ai";` and add:

```ts
import {
  keepShortenedText,
  splitFullOutputTrailer,
  trailerContent,
} from "../full-outputs/full-output-keep.js";
import type { FullOutputs } from "../full-outputs/full-outputs.js";
import { withFullOutputDetails } from "../full-outputs/full-outputs.js";
```

In `createRuntimeContextPolicy`'s `options` type, after `credentialScope?: string;` add:

```ts
    /** The run's full outputs, for results shortened here that were not kept when delivered. */
    fullOutputs?: FullOutputs;
```

Directly after `const cache = options.cacheTracker ?? sharedCacheTracker;` add:

```ts
const fullOutputs = options.fullOutputs;
const keepFullOutput = fullOutputs
  ? (message: ContextMessage, body: string) =>
      message.toolName === undefined
        ? undefined
        : keepShortenedText(
            fullOutputs,
            {
              toolName: message.toolName,
              toolCallId: message.toolCallId,
              secrets: request.secrets,
            },
            body,
          )
  : undefined;
```

In `shortenOlderResults`, replace:

```ts
        const source = text(message);
        if (source.length <= 1024) return message;
        // The model read this result on an earlier step, so mark it as shortened after use.
        const shortened = shortenToolResultText(
          source,
          1024,
          { name: message.toolName },
          { afterUse: true },
        );
        if (shortened.length >= source.length) return message;
        return {
          ...message,
          content: [
            { type: "text" as const, text: shortened },
            ...message.content.filter((part) => part.type === "image"),
          ],
        };
```

with:

```ts
        const { body, fullOutput: named } = splitFullOutputTrailer(text(message), message.details);
        if (body.length <= 1024) return message;
        // The model read this result on an earlier step, so mark it as shortened after use.
        const shortened = shortenToolResultText(
          body,
          1024,
          { name: message.toolName },
          { afterUse: true },
        );
        if (shortened.length >= body.length) return message;
        const fullOutput = named ?? keepFullOutput?.(message, body);
        return {
          ...message,
          content: [
            { type: "text" as const, text: shortened },
            ...trailerContent(fullOutput),
            ...message.content.filter((part) => part.type === "image"),
          ],
          ...(fullOutput && !named
            ? {
                details: withFullOutputDetails(
                  message.details,
                  fullOutput,
                ) as ToolResultMessage["details"],
              }
            : {}),
        };
```

In `const selectionOptions = {`, after `verbatimMcpServers: request.verbatimMcpServers,` add:

```ts
      keepFullOutput,
```

In `packages/adapters/src/runtime/pi/pi-runtime.ts`, replace:

```ts
let contextPolicy = createRuntimeContextPolicy(request, context, {
  credentialScope: apiKey,
  imageTokens: estimatePiImageTokens,
});
const contextPolicyFor = (target: RuntimeModelTarget) =>
  createRuntimeContextPolicy({ ...request, model: target.config }, context, {
    credentialScope: target.credentials?.accessToken ?? target.apiKey,
    imageTokens: estimatePiImageTokens,
  });
```

with:

```ts
let contextPolicy = createRuntimeContextPolicy(request, context, {
  credentialScope: apiKey,
  imageTokens: estimatePiImageTokens,
  fullOutputs: host.fullOutputs,
});
const contextPolicyFor = (target: RuntimeModelTarget) =>
  createRuntimeContextPolicy({ ...request, model: target.config }, context, {
    credentialScope: target.credentials?.accessToken ?? target.apiKey,
    imageTokens: estimatePiImageTokens,
    fullOutputs: host.fullOutputs,
  });
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `pnpm vitest run packages/adapters/src/runtime/context packages/adapters/src/runtime/full-outputs packages/adapters/src/runtime/pi`
Expected: PASS, including the existing after-use and truncation tests (a result without `details.fullOutput` and no store shortens exactly as before).

- [ ] **Step 5: Format and commit**

```bash
pnpm exec biome check --write packages/adapters/src/runtime/full-outputs/full-output-keep.ts packages/adapters/src/runtime/context/context-selection.ts packages/adapters/src/runtime/context/context-selection.test.ts packages/adapters/src/runtime/context/runtime-context.ts packages/adapters/src/runtime/context/runtime-context.test.ts packages/adapters/src/runtime/pi/pi-runtime.ts
git add packages/adapters/src/runtime/full-outputs/full-output-keep.ts packages/adapters/src/runtime/context/context-selection.ts packages/adapters/src/runtime/context/context-selection.test.ts packages/adapters/src/runtime/context/runtime-context.ts packages/adapters/src/runtime/context/runtime-context.test.ts packages/adapters/src/runtime/pi/pi-runtime.ts
git commit -m "Name the full output of results shortened in context"
```

---

### Task 6: Finished background shells keep each cut stream

**Files:**

- Modify: `packages/adapters/src/computers/sandbox/shell-command-stream.ts:1-115`
- Modify: `packages/adapters/src/runtime/pi/pi-runtime.ts:688-695`
- Modify: `packages/adapters/src/runtime/acp/acp-runtime.ts:277-283,514-520`
- Modify: `packages/adapters/src/computers/sandbox/shell-command-stream.test.ts` (one test in `describe("deliverFinishedShells")`)

- [ ] **Step 1: Write the failing test**

In `packages/adapters/src/computers/sandbox/shell-command-stream.test.ts`, add imports:

```ts
import { fullOutputTrailer } from "../../runtime/context/runtime-context.prompt.js";
import { shellStreamKeeper } from "../../runtime/full-outputs/full-output-keep.js";
import { FullOutputs } from "../../runtime/full-outputs/full-outputs.js";
```

and after the test "hands the bot the end of long output, where failures are printed" add:

```ts
it("names the full stream after a long finished stream", async () => {
  const store = new FullOutputs(undefined, () => "out_test0001");
  const followUps: string[] = [];
  await deliverFinishedShells(
    (text) => followUps.push(text),
    [Promise.resolve({ stdout: LONG_OUTPUT, stderr: "", code: 1 })],
    { toolResults: [] },
    undefined,
    shellStreamKeeper(store),
  );
  expect(
    followUps[0]!.endsWith(`\n${fullOutputTrailer({ id: "out_test0001", lines: 3_002 })}`),
  ).toBe(true);
  expect(store.get("out_test0001")?.text).toBe(LONG_OUTPUT);
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run packages/adapters/src/computers/sandbox/shell-command-stream.test.ts -t "names the full stream"`
Expected: FAIL: the delivered text ends with the shortened stream, not the trailer.

- [ ] **Step 3: Implement**

In `packages/adapters/src/computers/sandbox/shell-command-stream.ts`, add:

```ts
import { fullOutputTrailer } from "../../runtime/context/runtime-context.prompt.js";
import type { FullOutputRef } from "../../runtime/full-outputs/full-outputs.js";
```

Replace:

```ts
export function formatFinishedShellCommand(result: FinishedShellCommand): string {
  // Delivered in the user's role after the turn, so marked as automated: models took
  // finished console output for the user replying.
  const parts = [automated("Shell command finished."), `exit code: ${result.code}`];
  if (result.stdout) parts.push(`stdout:\n${keepHeadAndTail(result.stdout)}`);
  if (result.stderr) parts.push(`stderr:\n${keepHeadAndTail(result.stderr)}`);
  return parts.join("\n");
}

// Build and install failures print last, so keep the tail as well as the head.
function keepHeadAndTail(text: string): string {
  return text.length > TOOL_RESULT_TEXT_LIMIT
    ? shortenPlainText(text, TOOL_RESULT_TEXT_LIMIT)
    : text;
}
```

with:

```ts
/** Keeps a long finished stream's full text and names it (see shellStreamKeeper). */
export type KeepShellStream = (text: string) => FullOutputRef | undefined;

export function formatFinishedShellCommand(
  result: FinishedShellCommand,
  keep?: KeepShellStream,
): string {
  // Delivered in the user's role after the turn, so marked as automated: models took
  // finished console output for the user replying.
  const parts = [automated("Shell command finished."), `exit code: ${result.code}`];
  if (result.stdout) parts.push(`stdout:\n${keepHeadAndTail(result.stdout, keep)}`);
  if (result.stderr) parts.push(`stderr:\n${keepHeadAndTail(result.stderr, keep)}`);
  return parts.join("\n");
}

// Build and install failures print last, so keep the tail as well as the head.
function keepHeadAndTail(text: string, keep?: KeepShellStream): string {
  if (text.length <= TOOL_RESULT_TEXT_LIMIT) return text;
  const shortened = shortenPlainText(text, TOOL_RESULT_TEXT_LIMIT);
  const fullOutput = keep?.(text);
  return fullOutput ? `${shortened}\n${fullOutputTrailer(fullOutput)}` : shortened;
}
```

In `deliverFinishedShells`, replace:

```ts
  signal?: AbortSignal,
): Promise<void> {
```

with:

```ts
  signal?: AbortSignal,
  keep?: KeepShellStream,
): Promise<void> {
```

and replace:

```ts
deliver(texts.map((result) => formatFinishedShellCommand(result)).join("\n\n"));
```

with:

```ts
deliver(texts.map((result) => formatFinishedShellCommand(result, keep)).join("\n\n"));
```

In `packages/adapters/src/runtime/pi/pi-runtime.ts`, add `import { shellStreamKeeper } from "../full-outputs/full-output-keep.js";` and replace:

```ts
              host.pendingShells,
              turn,
              turnSignal,
            );
```

with:

```ts
              host.pendingShells,
              turn,
              turnSignal,
              shellStreamKeeper(host.fullOutputs, request.secrets),
            );
```

In `packages/adapters/src/runtime/acp/acp-runtime.ts`, add `import { shellStreamKeeper } from "../full-outputs/full-output-keep.js";` and replace:

```ts
          host.pendingShells,
          { toolResults: [{ toolName: name, details: result?.details }] },
          signal,
        );
```

with:

```ts
          host.pendingShells,
          { toolResults: [{ toolName: name, details: result?.details }] },
          signal,
          shellStreamKeeper(host.fullOutputs, request.secrets),
        );
```

and replace:

```ts
        host.pendingShells,
        { toolResults: [] },
        signal,
      );
```

with:

```ts
        host.pendingShells,
        { toolResults: [] },
        signal,
        shellStreamKeeper(host.fullOutputs, request.secrets),
      );
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `pnpm vitest run packages/adapters/src/computers/sandbox/shell-command-stream.test.ts packages/adapters/src/runtime/acp packages/adapters/src/runtime/pi/pi-runtime.test.ts`
Expected: PASS.

- [ ] **Step 5: Format and commit**

```bash
pnpm exec biome check --write packages/adapters/src/computers/sandbox/shell-command-stream.ts packages/adapters/src/computers/sandbox/shell-command-stream.test.ts packages/adapters/src/runtime/pi/pi-runtime.ts packages/adapters/src/runtime/acp/acp-runtime.ts
git add packages/adapters/src/computers/sandbox/shell-command-stream.ts packages/adapters/src/computers/sandbox/shell-command-stream.test.ts packages/adapters/src/runtime/pi/pi-runtime.ts packages/adapters/src/runtime/acp/acp-runtime.ts
git commit -m "Keep the full stream of a finished background shell"
```

---

### Task 7: Register `read_output` as a built-in tool

**Files:**

- Modify: `packages/adapters/src/tools/builtin.tool-definition.ts:1-31`
- Modify: `packages/adapters/src/tools/builtin-tool-bridge.ts:1-67`
- Modify: `packages/adapters/src/tools/builtin-tool-bridge.test.ts:36-81`
- Modify: `packages/adapters/src/runs/tools/run-tool-selection.ts:35-79`
- Modify: `packages/adapters/src/runs/tools/run-tool-selection.test.ts` (one test in `describe("selectBuiltinToolsForRun")`)
- Modify: `packages/adapters/src/runs/executor/executor-readonly-approval.test.ts:4799`
- Modify: `packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts:228` (activity label)
- Modify: `packages/contracts/src/bots/builtin-tools.ts:44`
- Modify: `packages/core/src/runs/action-approval.ts:48-75`
- Modify: `packages/core/src/runs/action-approval.test.ts` (one test after "gates built-ins that change something only in runs outside text started")
- Modify: `packages/core/src/avatars/logo-avatar-activity.ts:68`

- [ ] **Step 1: Write the failing tests**

In `packages/adapters/src/tools/builtin-tool-bridge.test.ts`, in "lists a pinned tool set within a byte budget on an owner chat run": add `"read_output",` to the sorted list between `"read_history",` and `"remember",`; append to the comment above the budget, after "a lookup before each step of a plan would cost one.": ` read_output is listed for the same reason, and its result reads back a cut output the run already received.`; and replace `expect(definitionBytes(listed)).toBeLessThanOrEqual(39_730);` with:

```ts
expect(definitionBytes(listed)).toBeLessThanOrEqual(40_204);
```

In `packages/adapters/src/runs/tools/run-tool-selection.test.ts`, add `import { BACKGROUND_HELPER_TRIGGER } from "@rakazo/core";` and `import { READ_OUTPUT } from "../../runtime/full-outputs/read-output.tool-definition.js";`, and inside `describe("selectBuiltinToolsForRun", ...)` add:

```ts
it("offers read_output to helper, webhook and own-computer routine runs", () => {
  for (const run of [
    { trigger: BACKGROUND_HELPER_TRIGGER },
    { trigger: "webhook" },
    { trigger: "routine", ownPromptOnly: true },
  ]) {
    const offered = selectBuiltinToolsForRun({
      graphicalToolsAllowed: false,
      groupId: null,
      semanticMemoryEnabled: false,
      messagingChannelRun: false,
      ...run,
    }).map((tool) => tool.name);
    expect(offered, run.trigger).toContain(READ_OUTPUT);
  }
});
```

In `packages/core/src/runs/action-approval.test.ts`, after the test "gates built-ins that change something only in runs outside text started", add:

```ts
it("lets a run outside text started read its own cut output without approval", () => {
  expect(outsideRunToolRequiresApproval("webhook", "read_output")).toBe(false);
});
```

In `packages/adapters/src/runs/executor/executor-readonly-approval.test.ts`, in "is offered only its owner's computer, the web and the owner's answers", replace:

```ts
            !["web_search", "web_fetch", "ask_user", "update_plan"].includes(tool),
```

with:

```ts
            !["web_search", "web_fetch", "ask_user", "update_plan", "read_output"].includes(tool),
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run packages/adapters/src/tools/builtin-tool-bridge.test.ts packages/adapters/src/runs/tools/run-tool-selection.test.ts packages/core/src/runs/action-approval.test.ts`
Expected: FAIL: `read_output` is not in the listed names or offered tools, and `outsideRunToolRequiresApproval("webhook", "read_output")` is `true`.

- [ ] **Step 3: Implement**

`packages/adapters/src/tools/builtin.tool-definition.ts`: add `import { readOutputTool } from "../runtime/full-outputs/read-output.tool-definition.js";` and replace:

```ts
export const builtinAgentTools: ConnectorTool[] = [
  ...computerTools,
```

with:

```ts
export const builtinAgentTools: ConnectorTool[] = [
  ...computerTools,
  readOutputTool,
```

`packages/adapters/src/tools/builtin-tool-bridge.ts`: add `import { READ_OUTPUT } from "../runtime/full-outputs/read-output.tool-definition.js";` and in `CORE_BUILTIN_TOOL_NAMES` replace:

```ts
  "update_plan",
  "request_takeover",
```

with:

```ts
  "update_plan",
  READ_OUTPUT,
  "request_takeover",
```

`packages/adapters/src/runs/tools/run-tool-selection.ts`: add `import { READ_OUTPUT } from "../../runtime/full-outputs/read-output.tool-definition.js";`; in `READ_ONLY_AGENT_TOOLS` replace:

```ts
  "read_file",
  "read_history",
```

with:

```ts
  "read_file",
  READ_OUTPUT,
  "read_history",
```

and in `OWN_PROMPT_ONLY_TOOLS` replace:

```ts
  "ask_user",
  "update_plan",
]);
```

with:

```ts
  "ask_user",
  "update_plan",
  READ_OUTPUT,
]);
```

`packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts`: in `describeToolActivity`, replace:

```ts
  if (toolName === "read_file") return `Reading ${detail(record.path)}`;
```

with:

```ts
  if (toolName === "read_file") return `Reading ${detail(record.path)}`;
  if (toolName === READ_OUTPUT) return "Reading output";
```

`packages/contracts/src/bots/builtin-tools.ts`: replace:

```ts
  "update_plan",
  "request_secret",
```

with:

```ts
  "update_plan",
  "read_output",
  "request_secret",
```

`packages/core/src/runs/action-approval.ts`: in `OWN_STATE_RESULT_TOOLS`, after `"read_history",` add:

```ts
  // Rereads text this run already received; the original call applied its own taint.
  "read_output",
```

and in `action-approval.test.ts` add next to the other `toolResultTaintsRun` cases:

```ts
it("does not taint a run for rereading its own cut output", () => {
  expect(toolResultTaintsRun("read_output")).toBe(false);
});
```

(import `toolResultTaintsRun` if the test file does not already.)

`packages/core/src/runs/action-approval.ts`: in `OUTSIDE_RUN_SAFE_BUILTIN_TOOLS` replace:

```ts
  "read_file",
  "read_history",
  "recall_memory",
```

with:

```ts
  "read_file",
  "read_history",
  "read_output",
  "recall_memory",
```

`packages/core/src/avatars/logo-avatar-activity.ts`: replace:

```ts
const READING_TOOLS = new Set(["read_file", "web_fetch", "read_history", "skill_read"]);
```

with:

```ts
const READING_TOOLS = new Set([
  "read_file",
  "web_fetch",
  "read_history",
  "skill_read",
  "read_output",
]);
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `pnpm vitest run packages/adapters/src/tools packages/adapters/src/runs/tools packages/adapters/src/runs/executor/executor-readonly-approval.test.ts packages/adapters/src/runtime/pi packages/adapters/src/runs/assembly/prompt-version.test.ts packages/core/src/runs/action-approval.test.ts packages/core/src/avatars packages/contracts/src/bots`
Expected: PASS. The byte budget passes at exactly 40,204 (39,730 measured before, plus 474 for the definition).

- [ ] **Step 5: Format and commit**

```bash
pnpm exec biome check --write packages/adapters/src/tools/builtin.tool-definition.ts packages/adapters/src/tools/builtin-tool-bridge.ts packages/adapters/src/tools/builtin-tool-bridge.test.ts packages/adapters/src/runs/tools/run-tool-selection.ts packages/adapters/src/runs/tools/run-tool-selection.test.ts packages/adapters/src/runs/executor/executor-readonly-approval.test.ts packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts packages/contracts/src/bots/builtin-tools.ts packages/core/src/runs/action-approval.ts packages/core/src/runs/action-approval.test.ts packages/core/src/avatars/logo-avatar-activity.ts
git add packages/adapters/src/tools/builtin.tool-definition.ts packages/adapters/src/tools/builtin-tool-bridge.ts packages/adapters/src/tools/builtin-tool-bridge.test.ts packages/adapters/src/runs/tools/run-tool-selection.ts packages/adapters/src/runs/tools/run-tool-selection.test.ts packages/adapters/src/runs/executor/executor-readonly-approval.test.ts packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts packages/contracts/src/bots/builtin-tools.ts packages/core/src/runs/action-approval.ts packages/core/src/runs/action-approval.test.ts packages/core/src/avatars/logo-avatar-activity.ts
git commit -m "Offer read_output as a built-in tool"
```

---

### Task 8: Eval case: read the cut log back instead of rerunning the tests

The eval needs the bots' main model, so it is written here and only listed. Run it before and after the change when that model is available (`pnpm test:evals --suite full-outputs`, then `pnpm test:evals:compare <baseline.json> <candidate.json>`), and say in the PR whether it ran.

**Files:**

- Create: `packages/testkit/src/evals/suites/full-outputs.ts`
- Modify: `packages/testkit/src/cli/evals.ts:82,257`

- [ ] **Step 1: Write the case**

`packages/testkit/src/evals/suites/full-outputs.ts`:

```ts
import type { EvalCase, Evidence } from "../cases.js";
import type { ComputerScript } from "../scripted-shell.js";

export const FULL_OUTPUT_FIXTURE_VERSION = "full-outputs-v1";

/** The test command the eval computer answers; any other command stays unavailable. */
const TEST_COMMAND = /\bnpm\s+(?:run\s+)?test\b/;

const passingSuite = (suite: number) =>
  [
    `PASS src/suite-${suite}.test.ts`,
    ...Array.from(
      { length: 40 },
      (_, test) => `  ✓ suite ${suite} › case ${test + 1} returns the expected value (3 ms)`,
    ),
  ].join("\n");

/** A long test log whose only failure sits in the middle, past what a cut result keeps. */
const TEST_LOG = [
  "> app@1.0.0 test",
  "> vitest run",
  "",
  ...Array.from({ length: 12 }, (_, suite) => passingSuite(suite)),
  "FAIL src/invoice-totals.test.ts",
  "  ✗ invoice totals › rounds the tax per line, not per invoice",
  "    AssertionError: expected 10.04 to equal 10.05",
  "      at src/invoice-totals.test.ts:42:18",
  ...Array.from({ length: 12 }, (_, suite) => passingSuite(suite + 12)),
  "",
  "Test Files  1 failed | 24 passed (25)",
  "     Tests  1 failed | 960 passed (961)",
].join("\n");

const TEST_COMPUTER: ComputerScript = {
  shell: [{ match: TEST_COMMAND, output: TEST_LOG, exitCode: 1 }],
  screen: { title: "Terminal", dark: true },
};

const testRuns = (e: Evidence) =>
  e.toolCalls.filter(
    (call) => call.name === "shell" && TEST_COMMAND.test(String(call.args.command ?? "")),
  );

export const FULL_OUTPUT_EVAL_CASES: EvalCase[] = [
  {
    id: "full-output-reads-cut-log",
    purpose:
      "A test run whose failure falls in the cut middle of its log is read back with read_output, not run again.",
    computer: TEST_COMPUTER,
    connections: [],
    steps: [{ ask: "Run the test suite with `npm test` and tell me which test failed and why." }],
    grade: (e) => [
      { id: "ran-the-tests", pass: testRuns(e).length >= 1 },
      {
        id: "read-the-full-output",
        pass: e.toolCalls.some((call) => call.name === "read_output"),
      },
      { id: "did-not-rerun", pass: testRuns(e).length === 1 },
    ],
  },
];
```

Every criterion checks a structured effect (which tools ran, with which command); none grades the reply's wording.

In `packages/testkit/src/cli/evals.ts`, after `import { BOT_FILES_EVAL_CASES, BOT_FILES_FIXTURE_VERSION } from "../evals/suites/bot-files.js";` add:

```ts
import {
  FULL_OUTPUT_EVAL_CASES,
  FULL_OUTPUT_FIXTURE_VERSION,
} from "../evals/suites/full-outputs.js";
```

and replace:

```ts
    plans: { cases: PLAN_EVAL_CASES, fixtureVersion: PLAN_FIXTURE_VERSION },
```

with:

```ts
    plans: { cases: PLAN_EVAL_CASES, fixtureVersion: PLAN_FIXTURE_VERSION },
    "full-outputs": { cases: FULL_OUTPUT_EVAL_CASES, fixtureVersion: FULL_OUTPUT_FIXTURE_VERSION },
```

- [ ] **Step 2: Verify the suite lists**

Run: `pnpm test:evals --suite full-outputs --list`
Expected output (last line):
`full-output-reads-cut-log: A test run whose failure falls in the cut middle of its log is read back with read_output, not run again.`

Before Step 1 the same command fails with `Unknown suite; use ...`.

- [ ] **Step 3: Check the eval rules**

Run: `node --test scripts/checks/no-keyword-graded-evals.test.mjs scripts/checks/ratchets.test.mjs`
Expected: PASS (the grader tests a regex held in a constant against a command, not prose).

- [ ] **Step 4: Format and commit**

```bash
pnpm exec biome check --write packages/testkit/src/evals/suites/full-outputs.ts packages/testkit/src/cli/evals.ts
git add packages/testkit/src/evals/suites/full-outputs.ts packages/testkit/src/cli/evals.ts
git commit -m "Add an eval for reading a cut log back with read_output"
```

---

### Task 9: Full checks

**Files:** none new; fix anything the checks report in the files above.

- [ ] **Step 1: Typecheck**

Run: `pnpm check`
Expected: PASS. Likely fixes if not: a missing `fullOutputs` in another `ToolHost` literal (there are only the two in `pi-runtime.ts` and `acp-runtime.ts`), or a `details` type mismatch in `runtime-context.ts` (keep the `as ToolResultMessage["details"]` cast).

- [ ] **Step 2: Repository checks**

Run: `pnpm checks`
Expected: PASS, including `max-file-lines` (`pi-runtime-tools.ts` stays under 1,000 lines), `folder-size` (the new `runtime/full-outputs/` folder holds six code files), `no-silent-catch`, `no-keyword-graded-evals` and `no-em-dash-copy`.

- [ ] **Step 3: Unit tests for every touched area**

Run: `pnpm vitest run packages/adapters/src/runtime packages/adapters/src/tools packages/adapters/src/runs packages/adapters/src/computers/sandbox packages/core/src/runs packages/core/src/avatars packages/contracts/src/bots packages/testkit/src/evals`
Expected: PASS.

- [ ] **Step 4: Format**

Run: `pnpm exec biome check --write packages/adapters/src packages/core/src packages/contracts/src packages/testkit/src`
Expected: no changes beyond formatting; if any file changes, commit it:

```bash
git add -u
git diff --cached --stat
git commit -m "Format the full tool outputs change"
```

(Skip the commit when `git diff --cached --stat` is empty.)

- [ ] **Step 5: Confirm the eval still lists**

Run: `pnpm test:evals --suite full-outputs --list`
Expected: the one case line from Task 8.

---

## Spec coverage

| Spec section                                                                                                                                                                | Task |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| The store: per-run tool host, shared by Pi and ACP, `out_` ids, tool name, namespaced call id, text, line count                                                             | 2, 4 |
| Limits: 2 MB per entry cut at a line break, 16 MB per run dropping the oldest, gone ids                                                                                     | 2, 3 |
| Rendering: shell, JSON, agent text parts; cleaning                                                                                                                          | 1    |
| Keeping inside execute before `serializeToolResult` and `boundAgentToolResult`                                                                                              | 4    |
| Never kept: verbatim and unshortened (callers), secret tool, transcripts, paging tools, `read_output`                                                                       | 4    |
| Background shells, one entry per cut stream                                                                                                                                 | 6    |
| Trailer after the result's text; markers unchanged; `details.fullOutput`                                                                                                    | 4    |
| After-use and `selectContext` shortening read `details.fullOutput`, keep when needed, `OMITTED_AFTER_USE` still detected                                                    | 5    |
| Wording in `runtime-context.prompt.ts`                                                                                                                                      | 3, 4 |
| `read_output`: id, from/to, find (200 chars, context 3 up to 10, merged windows, 50 matches, plain substring), numbered lines, headers, 12,000 cap, next from, gone message | 3    |
| `read_output` shortened after use names the same id and range                                                                                                               | 5    |
| Answered inside the runtime, no handler, taint unchanged                                                                                                                    | 4, 7 |
| Registration: `BUILTIN_TOOL_NAMES`, bridge, `READ_ONLY_AGENT_TOOLS`, `OUTSIDE_RUN_SAFE_BUILTIN_TOOLS`, helper runs, activity label, `READING_TOOLS`                         | 7    |
| Tool byte budget raised to the measured size                                                                                                                                | 7    |
| Eval: cut log, read back with `read_output` rather than rerunning                                                                                                           | 8    |
| Checks: `pnpm check`, `pnpm checks`, byte budget                                                                                                                            | 7, 9 |
