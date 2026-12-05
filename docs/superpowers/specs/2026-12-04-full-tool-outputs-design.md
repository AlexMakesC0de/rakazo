# Full tool outputs within a run (efficient context, part 1)

Status: design, 2026-12-04, revised after two reviews. Branch `custom`.

## Why

When a tool result is longer than the context allows, the runtime cuts it and the cut text is gone. A test run's result keeps its first 12,000 characters followed by "…" (`clipToolResultText`), or a head and tail around a marker that says the omitted evidence is unavailable (`shortenToolResultText`). The error usually sits after the cut. The model's only way back is to rerun the tool and hope, which costs a turn and the whole output again. Results the model has already read are later shortened to 1,024 characters with advice to rerun the tool.

Part 1 keeps the full text of a cut result for the rest of the run and gives the model a cheap way to read any part of it. It adds no model calls, no table and no stored data.

## The larger plan

The work follows the System 1 pattern: plain code where it is reliable, small fast models for bounded reading and deciding, the main model for open-ended work, and the original always recoverable.

1. **Full outputs** (this spec): never lose the middle of a long result within a run; `read_output` reads it back.
2. **Digests**: plain-code reducers for build and test logs and for JSON. Behind a new provider-neutral `extract` model role, an extraction model handles what code cannot reduce. The model sees a digest plus the full-output id. When the role is unset or the call fails, it falls back to part 1.
3. **Recipes**: fixed code paths for known jobs, first "CI failed on a pull request": code fetches checks and logs, part 2 digests them, the main model starts from the errors.
4. **Decision models**: a decision model behind the existing `approval` role, and the Part 2 watcher of `2026-12-04-unstick-watcher-design.md`.

Each part gets its own spec and plan.

## Decisions

**In memory, for one run.** The failure that costs most is in-run: the model loses the middle of output it just produced.

Later turns replay tool history that is already cut to about 1,000 characters (`keptToolResult`), so an id stored across turns would rarely be reachable. An in-memory store also avoids a table, encryption, retention and access rules, and the risk of one member's run reading another member's output in a shared chat.

A paused and resumed run starts with an empty store. Stored outputs across turns are added only if an eval shows the need.

**Only cut results.** A result is kept only when the model's copy is cut, either when it is delivered or later when an older result is shortened. Small results and results the model can already page or observe again are not kept.

**"Full output", not "kept".** "Kept" already names the tool-history copy (`keptToolResult`, "[N characters not kept]").

## Behavior

### The store

Each run's tool host holds a `FullOutputs` store, in its own module next to the Pi tools (`pi-runtime-tools.ts` is near its 1,000-line limit). The Pi and ACP runtimes share it, because ACP calls the same tool `execute`. It is keyed by a short id (`out_` plus 8 base36 characters of a sha256 of the tool name and the stored text, so the same text kept again, even after it was dropped, gets the same id and already-sent context stays byte-identical; a different text whose id is taken in the run gets more characters of its hash), and each entry records:

- the tool name;
- the namespaced tool call id, which part 2 uses to pick a reducer, and which `agentNamespace` keeps unique across helpers;
- the text, in its line-oriented rendering;
- the line count.

Limits:

- 2,000 characters per line. A longer line (minified JSON, a one-line API response) continues on the next lines, split where no character pair is broken, so every part fits one read. Line numbers and the trailer's line count refer to this wrapped text.
- 2 MB of text per entry. Longer text is cut at the last line break before 2 MB, and the entry records that it was cut there.
- 16 MB per run. When a new entry would pass that, the oldest entries are dropped.

A dropped or unknown id reads back as gone.

A run whose tools do not include `read_output` (a bot that disabled it, or a run it is not offered in) gets no store: nothing is kept and no trailer names a tool the model cannot call.

### What is rendered and kept

Text is rendered line-oriented before anything is cut:

- A shell-shaped result `{stdout, stderr, code}` becomes `stdout:` then its text, `stderr:` then its text, and `exit code: N`.
- Other JSON results become the same JSON, pretty-printed with two-space indents, so their string values with newlines stay readable as lines.
- `agent_tool_result` text parts are joined with blank lines.

The rendered text is cleaned exactly as the model's copy is (`cleanToolText`: secret redaction, sensitive-text sanitizing and credential-named fields), before it is stored.

Keeping happens inside the execute path:

- for JSON results, before `serializeToolResult` clips;
- for `agent_tool_result` results, before `boundAgentToolResult` clips.

The full text exists only at those points.

Never kept:

- results that are never shortened (`VERBATIM_TOOL_RESULTS`, `verbatimMcpServers`, `UNSHORTENED_TOOL_RESULTS`);
- the secret tool and meeting transcripts (the exclusions `keptToolResult` already applies; transcripts are re-read through their access policy);
- tools that already page or can be observed again: `read_file`, `web_fetch`, `browser_snapshot`, `computer_observe`, `read_history`, `search_history`;
- `read_output` itself.

Finished background shells are kept too, one entry per cut stream. `deliverFinishedShells` shortens stdout and stderr separately, and has no tool call id of its own.

### What the model sees

When a delivered result was kept, one trailer line is added after the result's own text:

> `[Full output: out_7f3k2m9q, 612 lines. Read any part with read_output.]`

The trailer replaces nothing, so every existing clipping strategy and its markers stay as they are:

- head plus "…";
- head and tail;
- per-leaf JSON cuts;
- dropped later text parts.

The full-output id and line count are also recorded in the tool result's `details` (`fullOutput: { id, lines }`).

Results shortened after use, in `shortenOlderResults` and in `selectContext` truncation, read `details.fullOutput`. Such a result gets the same trailer after its shortened text. If the result was not kept yet and is long enough to need shortening, it is kept at that moment from the text in context. That text has already been cleaned, and is the full text for results under 12,000 characters.

The after-use marker keeps the `OMITTED_AFTER_USE` text, so `shortenToolResultText` still recognizes a result it already shortened. Marker and trailer wording lives in `runtime/context/runtime-context.prompt.ts`.

### `read_output`

A new built-in tool, defined in a `*.tool-definition.ts` file:

- `id` (required).
- `from`, `to` (optional): a 1-based line range. Without either, the result starts at line 1.
- `find` (optional, at most 200 characters): every line that contains this text, ignoring case. Each match comes with `context` lines around it (default 3, at most 10). Overlapping windows are merged, and at most 50 matches are returned. It is a plain substring match, never a regular expression.

The result has numbered lines and starts with `Lines X-Y of N` (or `Matches 1-50 of M`). It is capped at 12,000 characters. When more remains, it ends with the next `from` to ask for.

A gone id returns: "That output is gone (it was from an earlier turn or was dropped for space); run the tool again."

`read_output` results are shortened after use like any other result. The after-use trailer names the same id and range, so a long read does not stay in context for good.

`read_output` is answered inside the runtime from the run's own store. No run-side handler reads a database. It reads only text this run already received, so it adds no outside-content exposure, and the run's taint state stays whatever the original call set.

### Registration

A built-in tool is listed in several places, and `read_output` joins each:

- `BUILTIN_TOOL_NAMES`;
- the built-in tool bridge;
- `READ_ONLY_AGENT_TOOLS`;
- `OUTSIDE_RUN_SAFE_BUILTIN_TOOLS`, so runs started by webhooks or routines don't need approval to read their own output;
- the helper-run built-ins, so helper runs can use it;
- the activity label ("Reading output");
- `READING_TOOLS`.

The plan lists exact files.

## Prompt and cache

- `read_output` adds about 300 bytes to the tool list. This changes the cached prefix once, then it is stable. The tool byte budget test is raised to the measured size.
- The trailer and markers are per-result text after the prefix.
- These are prompt changes, so the repo expects an eval before and after. The eval gives a model a cut log whose error is past the cut, and checks that it reads the error back with `read_output` rather than rerunning the tool.
- The eval needs the bots' main model. It is written with the code and run when that model is available. The PR says whether it was run.

## Testing

Unit tests:

- rendering: shell-shaped, JSON, agent text parts;
- cleaning matches the model's copy;
- which results are kept, and the exclusions;
- the trailer on delivery and after use, including `selectContext` truncation, and that re-shortening is still detected;
- `read_output`: ranges, `find` with merged context and the 50-match cap, the 12,000-character cap and the next `from`, gone ids;
- store limits and dropping the oldest entries;
- background shell streams;
- registration: the tool is offered to helper and webhook runs without approval.

Checks: `pnpm check`, `pnpm checks`, the tool byte budget.

There are no Postgres tests, because nothing is stored.
