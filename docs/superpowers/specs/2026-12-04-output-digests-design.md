# Output digests (efficient context, part 2)

Status: approved design, 2026-12-04, revised the same day after two reviews (one against the code, one on the design). Branch `custom`. Builds on part 1, `2026-12-04-full-tool-outputs-design.md`.

## Why

Part 1 keeps the full text of a cut tool result for the run, and the model can read any part back with `read_output`. The model still receives the first 12,000 characters of every cut result, about 3,000 tokens. Every later model call in the run sends them again, until the result is shortened after use. Much of that is noise: progress lines, passing tests, repeated warnings, long JSON lists.

Part 2 replaces the cut text with a short digest when one can be made reliably. A digest is the errors, outcome and key values, plus a little of the start and end. The full output stays one `read_output` call away.

Two things limit the saving, so it is measured rather than assumed:

- Later model calls send earlier results from the prompt cache, at about a tenth of the price. The full saving applies once, on the turn the result arrives, and the cached share after that.
- Each time the model has to open the full output, it costs an extra turn. A digest that is often opened costs more than it saves.

The work follows the System 1 pattern: plain code makes the digest when it reliably can, the main model gets the compact view, and the original stays recoverable.

## Scope

- **2a, code digests (this design):** terminal cleaning, reducers for build and test logs and for JSON, a repetition collapse, logging to measure them, and a switch to turn them off. Nothing leaves the deployment.
- **2b, model digests (deferred):** a small extraction model behind a new model role. The reviews showed it has little to work on once private data is kept out (see "2b: deferred" below), and it needs a lot of new plumbing. It waits until 2a's measurements show what code digests miss. Its revised requirements are kept below so nothing found in review is lost.

Not in scope:

- results that are not cut (12,000 characters or fewer);
- shortening after use, which stays as it is, with no model calls;
- recipes (part 3);
- decision models (part 4).

## Terminal cleaning (part 1 rendering)

`renderToolResult` and the background shell stream get one more cleaning step, before keeping and before any digest:

- CRLF becomes LF;
- within a line, only the text after the last bare `\r` is kept (progress bars redraw with `\r`);
- ANSI escape sequences are removed.

This helps every kept result, with or without a digest. Each pattern is linear-time and tested with `expectLinearTime`.

## When a digest is made

A digest is made only for a result that part 1 keeps: a cut result from a tool that is not in `NEVER_KEPT`, in a run that offers `read_output`. Context-shortened results (`keepShortenedText`) get no digest.

It is made once, in the Pi tool execute path where `withFullOutput` wraps `boundAgentToolResult` (`runtime/pi/tools/pi-runtime-tools.ts`), after the result is bounded and before the trailer is added. It is never made inside the inner tool closure: the loop guard fingerprints the inner result, and a digest there would change what it compares. The ACP host shares this path through `tool.execute`.

A finished background shell's stream, kept through `shellStreamKeeper`, gets the same digest where it is delivered. Long builds often run in the background.

Once made, a digest never changes, so the cached prefix stays stable.

### Inputs

Reducers get:

- the tool name;
- the rendered, cleaned text before the store cuts it, so "last lines" and test summaries of an output over the store's 2 MB entry limit still come from its real end;
- for the JSON reducer, the parsed result value (the lifted result, or the single text part parsed as JSON), not the rendered text. Rendering turns `\n` escapes in strings into real line breaks, so the rendered text of JSON with multi-line strings no longer parses.

Line numbers in a digest are the line numbers of the kept text, the same ones `read_output` uses.

## What the model sees

When a digest exists, the result's text parts are replaced by one text part. For a log digest or repetition digest:

```
[Digest of the full output]
<digest>

[First lines]
<up to 1,000 characters from the start>

[Last lines]
<up to 2,000 characters from the end>
```

For a JSON digest, the reduced JSON alone, under the same first label, since its own structure already shows the start and the shape.

It is followed by part 1's unchanged trailer part:

```
[Full output: out_..., N lines. Read any part with read_output.]
```

Rules:

- First and last lines are cut at line breaks and have repeated lines collapsed (see Repetition).
- The whole part is capped at 4,000 characters for log and repetition digests and 6,000 for JSON.
- Images in the result are kept.
- `details.fullOutput` is recorded as in part 1.
- Shortening after use keeps the digest's first label and the trailer.
- The labels are model-facing wording and live in `runtime/context/runtime-context.prompt.ts`.

When no digest is made, the result is exactly as in part 1.

## 2a: code digests

Reducers are pure functions. They run in this order, and the first that returns a digest wins:

### 1. JSON

Applies to any kept tool whose result is JSON (input as above). The digest is the same JSON, reduced breadth-first within a 6,000-character budget:

- every level shows its keys before any level is cut deeper;
- arrays show as many items as fit, then a string `"... 312 more items"`;
- strings over 300 characters keep their first 300 and add `"... (1,240 more characters)"`;
- nesting below depth 6 becomes `"..."`.

It is used only when it is at most half the length of the rendered text. Otherwise it returns null.

### 2. Build and test logs

Applies only to `shell`, `user_computer_shell` and finished background shells. Email, connector and other results never go through it, since prose with "Error:" in it is not a log.

An error line matches a fixed set of anchored patterns, checked with plain string tests at the line start (after leading spaces) or as whole tokens, never a substring anywhere in prose:

- test runners: `FAIL`, `✗`, `×`, `--- FAIL`, Jest's `●`, mocha's `N failing`, pytest's `FAILED` and `ERROR` at a line start;
- compilers and tools: `error TS\d+`, `error[E\d+]`, `error:`, `Error:`, `ERROR`, `fatal:`, `npm ERR!`, `make: *** ... Error N`;
- crashes: `Traceback (most recent call last)`, `panicked at`, `Segmentation fault`, `Killed`, `command not found`, a line starting with a `...Error:` or `...Exception:` class name.

The digest, in this order, with neutral labels and counts:

1. the exit code line, and the summary lines (`Tests:`, `Test Files`, counts of passed and failed, at most 10);
2. `Errors (N):` each error line with its line number (`L412: ...`) and up to 6 following lines, stopping at a blank line or the next error line;
3. `Locations (N):` each distinct `path:line[:col]` reference, at most 20.

Capped at 2,500 characters, keeping the first error blocks whole and saying how many were left out.

It returns null when the exit code is 0 and no error line matched, so a clean run shows the usual first and last lines rather than a digest claiming nothing.

### 3. Repetition

A preprocessing step and a fallback reducer. Consecutive lines that are identical, or identical after removing digits, collapse into the first plus ` (x40)`. It is applied to the text before the log reducer reads it and to the first and last lines. As a reducer, it applies to any kept tool when collapsing alone saves at least half the text, and its digest is the collapsed text capped at 2,500 characters.

### Code rules

- The reducers live in `packages/adapters/src/runtime/full-outputs/digests/`, one file each.
- Every pattern is linear-time, tested with `expectLinearTime`.
- Each reducer has tests on real-shaped samples (vitest, jest, tsc, eslint, pytest, npm, cargo, go test, mocha, make, and connector-style JSON), including the null cases: a clean exit, prose containing "Error:", JSON that does not shrink enough.

## Measuring and switching off

- Each digest logs one line: tool name, reducer, characters before and after, and the output id. Each `read_output` call for an id that had a digest logs that id. Together they give how much each reducer saves and how often the model has to open the full output anyway.
- A reducer whose outputs are read back more than about one time in five costs more than it saves, and gets fixed or turned off.
- An operator switch turns all digests off, leaving part 1's behavior. It is read through the existing runtime settings, not a new provider-specific variable.

## Privacy

Code digests send nothing anywhere. They run inside the deployment on text part 1 has already cleaned of secrets and credentials.

## Prompt and cache

The digest layout and labels are model-facing text. That makes this a prompt change, and the repo expects an eval before and after. The `full-outputs` eval suite gains a case where the log's failure is past the cut. It checks that the model names the right test and file without rerunning the tests, reading the full output only if the digest lacks it. Grading is on tool-call structure and, for the answer, an LLM judge with a versioned rubric, never keyword matching.

The eval needs the bots' main model. It is written with the code and run when that model is available.

No tool definitions change, so the cached prefix is untouched.

## Testing

- Terminal cleaning: CRLF, bare `\r` progress lines, ANSI codes, linear time.
- Each reducer on real-shaped samples, including the null cases.
- Reducer order: JSON before logs; the log reducer never runs for non-shell tools.
- The JSON reducer works on JSON whose strings hold line breaks.
- The layout and caps, including images kept, the trailer unchanged, and shortening after use keeping the label and trailer.
- The loop guard: two identical shell calls still count as identical when both get digests.
- Last lines come from the real end of an output over the store's entry limit.
- Background shells get a digest.
- The switch: off gives exactly part 1's result.
- The log lines for a digest and for a read-back.
- Checks: `pnpm check`, `pnpm checks`.

## 2b: deferred

Model digests wait for 2a's measurements. When they are built, the reviews require:

**What may be sent.** Only `shell` (the bots' sandbox) and `web_search` results, and only in a run that has not used personal or connector tools (read from the run's taint state), and only when the text contains no email addresses or phone numbers. Not `user_computer_shell` (the member's own files), not browser snapshots (logged-in pages, and their `e1…` refs are needed for `browser_act`), not `run_subagent` answers (they can repeat what a helper read). `web_fetch` is never kept, so it never gets a digest.

**Any standard model.** The `extract` role accepts ordinary chat models through structured output, as the approval role already runs chat models through its LLM checker, and a dedicated extraction protocol stays optional. No single hosted vendor may be required.

**Reuse what exists.** The extraction vendor's chat provider id and connection already exist, with the account id as a descriptor `routingFields` entry; reuse them rather than declaring a new field. `DecisionProviderOptions` has no routing ids, so an extraction provider gets the account id from `resolveModelKey`, as the auto-review does.

**Registration points.** The catalog's extra entries (only approval today) in `apps/api/src/routes/context.ts`, `canRun` and `withServingConnections` (which special-case only `"decisions"`), `modelSupportsRole` (which accepts every approval entry), `deploymentModelRole` (which falls through to the main model's default), and the `"digest"` usage kind in `contracts/src/billing/usage.ts`, `model-credit-reconciler.ts` and `testkit/src/evals/measurement.ts`. `usage-breakdown.ts` has no per-kind labels.

**Reaching the model.** Runtime code never touches the database. One `AgentRunRequest` callback, built in run assembly with the key, credit funding (`creditOfferingId`), `registerSecrets` and the zero-data-retention refusal, as `run-auto-review.ts` does, wired into both the Pi and ACP hosts.

**Calls.** `deadlineSignal` from `@rakazo/core` for a 2.5-second timeout combined with the run's abort signal; at most 2 calls at once per run; stop for the rest of the run after a quota or rate-limit answer; input capped at 24,000 characters; extracted errors checked against the source text and dropped if absent; shown under "Summary (unchecked)". Expected timeouts and exhausted allowance are caught specifically and not reported as failures; unexpected failures go through `bestEffort`, with reports throttled.

**Settings.** A block named like its neighbors ("Summary model", with "Off" as its default label), with no explainer line, placed as the computer block is on each surface (a main-model row menu item on web, shown in the list on mobile).

**Owner's choice for the vendor.** On the owner's deployment, only the extraction provider's cheap extraction models are used, on its free plan.
