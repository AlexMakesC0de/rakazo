# Kept tool outputs (efficient context, part 1)

Status: approved design, 2026-12-04. Branch `custom`.

## Why

When a tool result is longer than the context allows, the runtime cuts it and the cut text is gone. A 600-line test log keeps its start and end; the error on line 340 is lost, and the model is told only "…" or that omitted evidence is unavailable. Its only way back is to rerun the tool and hope, which costs a turn and the whole output again. Results the model has already read are later shortened to 1,024 characters with advice to rerun the tool.

Part 1 keeps the full text of every long result and gives the model a cheap way to read any part of it. It adds no model calls. It is the base the later parts build on.

## The larger plan

The work follows the System 1 pattern: plain code where it is reliable, small fast models for bounded reading and deciding, the main model for open-ended work, and the original always recoverable.

1. **Kept outputs** (this spec): never lose the middle of a long result; `read_output` reads it back.
2. **Digests**: plain-code reducers (build and test logs, JSON) and, behind a new provider-neutral `extract` model role, an extraction model for what code cannot reduce. The model sees a digest plus the kept-output id. Falls back to part 1 when the role is unset or the call fails.
3. **Recipes**: fixed code paths for known jobs, first "CI failed on a pull request": code fetches checks and logs, part 2 digests them, the main model starts from the errors.
4. **Decision models**: a decision model behind the existing `approval` role and the Part 2 watcher of `2026-12-04-unstick-watcher-design.md`.

Each part gets its own spec and plan.

## Not in scope

- Shrinking or summarizing anything (part 2). The model sees the same start and end it sees today.
- Changing the tool list per turn. Connector tools already sit behind tool search, so the listed set is stable and the prompt cache holds.
- Images in tool results. They stay as they are.

## Behavior

### Which results are kept

A tool result is kept when its text is longer than 1,024 characters, the size above which the runtime may shorten it now or later. Text means the concatenated text parts of the result. Kept are:

- every tool's result that passes through the Pi tool `execute` path (`toAgentTools` in `runtime/pi/tools/pi-runtime-tools.ts`), which the ACP runtime shares;
- finished background shells delivered by `deliverFinishedShells`.

Not kept:

- results that are never shortened (`VERBATIM_TOOL_RESULTS`, servers in `verbatimMcpServers`);
- `read_output`'s own results, which also never get shortened later (added to `UNSHORTENED_TOOL_RESULTS`).

At most 2 MB of text is kept per result. A longer result keeps its first 2 MB, and the stored line count says where it stops.

The kept text is redacted with the run's secrets (the same `redactSecrets` the model's copy gets) before it is written.

### What the model sees

The existing clipping and shortening strategies stay as they are. Only the marker changes when the result was kept. It says which lines are not shown and names the id:

> `[Lines 85-520 of 600 not shown. Full output kept as out_7f3k; read it with read_output.]`

The later shortening of results the model has already read uses the same form. These markers live in `runtime/context/runtime-context.prompt.ts`. If keeping failed or there is no keeper (scripted runs, evals without a database), the markers stay as they are today.

### `read_output`

A new built-in tool, defined in a `*.tool-definition.ts` file:

- `id` (required): the kept output's id.
- `from`, `to` (optional): a 1-based line range.
- `find` (optional, at most 200 characters): returns every line that contains this text, ignoring case, with `context` lines around each (default 3, at most 10). It is a plain substring match, never a regular expression.

The result has numbered lines and starts with `Lines X-Y of N`. It is capped at the same 12,000 characters as any tool result. When the cap or the range leaves more to read, it ends with the next `from` to ask for. An unknown or expired id returns "That output is no longer kept; run the tool again." Only the same bot in the same chat (thread) can read an output. Any other id reads as unknown, so ids leak nothing.

### Storage

A new table `tool_outputs`:

- `id`: shown to the model with an `out_` prefix.
- `spaceId`, `botId`, `threadId`, `runId`, `toolName`.
- `text`: sealed by content encryption like message blocks, and listed in `content-migration.ts`.
- `lineCount`, `createdAt`, `expiresAt`, set to 14 days.

Its access rules:

- Row-level security with the usual `_system` and `_tenant` policies, and listed in `ROW_SECURITY_MODELS`.
- Rows cascade with the bot and the thread. `clearThread` deletes them in its transaction.
- Expired rows are deleted by the deployment's existing periodic cleanup. That is a safety net, so reads also refuse expired rows.
- The migration only adds a table.

### Write path

The runtime does not touch the database. `AgentRunRequest` gains an optional `keepToolOutput(input: { toolName, toolCallId, text }) => Promise<{ id, lineCount } | null>`. `run-model-turn.ts` supplies it; it redacts, caps, writes under the run's space and returns the id.

A failed write is logged and returns null. The tool call never fails because of it, and the model gets today's marker. The write runs before the result is returned to the model, so the id exists when the model can use it. It is one insert, with no model call.

`read_output` is answered on the run side, like other built-in tools, with the same bot and thread check.

## Prompt and cache

- `read_output` adds about 300 bytes to the tool list. This is a one-time change to the cached prefix, then it is stable.
- The markers are per-result text, so they sit after the prefix.
- The tool byte budget test is raised to the measured size.
- This is a prompt change. The repo expects an eval before and after. An eval should check that a model facing a clipped log with the error in the omitted middle reads it back with `read_output` instead of rerunning the tool. It needs the bots' main model, so it is written but run only when that model is available; the plan says so.

## Testing

Unit:
- which results are kept;
- the marker text with and without an id;
- `read_output` ranges, `find` with context, the cap and the next `from`, and unknown or expired ids;
- a failed keep falls back to today's marker;
- background shells are kept.

Postgres:
- write and read back sealed;
- the bot and thread scope;
- cleared chats drop their outputs;
- expired rows refuse reads;
- row security covers the table.

Checks: `pnpm check`, `pnpm checks`, the tool byte budget.
