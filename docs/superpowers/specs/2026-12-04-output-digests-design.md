# Output digests (efficient context, part 2)

Status: approved design, 2026-12-04. Branch `custom`. Builds on part 1, `2026-12-04-full-tool-outputs-design.md`.

## Why

Part 1 keeps the full text of a cut tool result for the run, and the model can read any part back with `read_output`. The model still receives the first 12,000 characters of every cut result, about 3,000 tokens. Every later model call in the run sends them again, until the result is shortened after use. Most of that is noise: progress lines, passing tests, repeated warnings, long JSON lists.

Part 2 replaces the cut text with a short digest when one can be made reliably. A digest is the errors, outcome and key values, plus a little of the start and end. The full output stays one `read_output` call away. The target is 3 to 4 times fewer characters for a cut result.

The work follows the System 1 pattern:
- Plain code makes the digest when it reliably can.
- A small extraction model, behind a new provider-neutral model role, handles the rest, and only for work output.
- The main model gets the compact view, with the original recoverable.

## Scope

- **2a, code digests:** reducers for build and test logs and for JSON, and a repetition collapse. Nothing leaves the deployment, and there is no setting.
- **2b, model digests:** a new `extract` model role and protocol, the first adapter, the settings block on web and mobile, and usage recording.

2a ships first. Each half gets its own plan.

Not in scope:
- results that are not cut (12,000 characters or fewer);
- shortening after use, which stays as it is, with no model calls;
- recipes (part 3);
- decision models (part 4).

## When a digest is made

A digest is made only for a result that part 1 keeps: a cut result from a tool that is not in `NEVER_KEPT`, in a run that offers `read_output`. It is made once, in the tool execute path, right after the result is kept and before it is returned to the model. It never changes after that, so the cached prefix stays stable.

Context-shortened results (`keepShortenedText`) get no digest.

The digest is built from the kept text, which part 1 has already rendered as lines and cleaned of secrets and credentials.

## What the model sees

When a digest exists, the result's text parts are replaced by one text part:

```
[Digest of the full output]
<digest>

[First lines]
<the first 20 lines>

[Last lines]
<the last 20 lines>
```

It is followed by part 1's unchanged trailer part:

```
[Full output: out_..., N lines. Read any part with read_output.]
```

Limits and rules:
- The first-lines and last-lines sections share a 3,000-character budget.
- The whole part is capped at 4,000 characters.
- Images in the result are kept.
- `details.fullOutput` is recorded as in part 1.
- The section labels are model-facing wording and live in `runtime/context/runtime-context.prompt.ts`.

When no digest is made, the result is exactly as in part 1.

## 2a: code digests

Reducers are pure functions that take the kept text and the tool name and return a digest or null. The first that returns a digest wins, in this order.

### 1. Build and test logs

It applies when the text has at least one error line. An error line matches one of a fixed set of patterns: `FAIL`, `✗`/`×` at a line start, `Error:`/`error:`, `error TS\d+`, `Traceback (most recent call last)`, `npm ERR!`, `panicked at`, `FAILED`, `AssertionError`, `Exception`. Plain substring or anchored-literal matching only, with no backtracking regular expressions over long lines.

The digest has:
- each error line with up to 6 following lines, stopping at a blank line or the next error line;
- each distinct `path:line[:col]` reference;
- the summary lines: lines matching `Tests?:`, `Test Files`, `passed`/`failed` counts, `exit code`.

Repeated identical lines are collapsed into one line plus ` (x40)`. The digest is capped at 2,500 characters, keeping the first error blocks whole.

### 2. JSON

It applies when the text parses as JSON (part 1 renders JSON results pretty-printed). The digest is the same JSON, reduced:
- arrays keep their first 5 items and add a string `"... 312 more items"`;
- strings over 300 characters keep their first 300 and add `"... (1,240 more characters)"`;
- nesting is cut below depth 6.

It is rendered pretty-printed and capped at 2,500 characters. If the reduced JSON is still over the cap, the reducer returns null.

### 3. Repetition

It applies when collapsing consecutive identical or near-identical lines (equal after removing digits) saves at least half the text. The digest is the collapsed text, capped at 2,500 characters. Otherwise it returns null.

The reducers live in `packages/adapters/src/runtime/full-outputs/digests/`, one file each, each with tests on real-shaped samples: vitest, jest, tsc, eslint, pytest, npm, cargo and go test output, and connector-style JSON.

## 2b: model digests

### Which outputs may go to the extraction model

Only work output, an explicit allow-list by tool name:
- `shell`, `user_computer_shell`
- `web_search`, `browser_navigate`, `browser_act`
- `run_subagent` results

Anything not on the list never goes to the model. That includes:
- email, calendar and messaging tools;
- connector and MCP results (`use_tool`);
- memory and history;
- other bots (`message_bot`);
- every tool added later, until it is put on the list.

The list lives next to the reducers with a test that pins it.

A model digest is attempted only when the tool is on the list, no code reducer produced a digest, and the run's `extract` role has a model.

### The `extract` role and protocol

- `ModelRoleSchema` gains `"extract"` (`packages/contracts/src/models/model-roles.ts`).
- `ModelCatalogEntry.protocol` gains `"extract"`.
- `modelSupportsRole` allows only `extract`-protocol models for the `extract` role, and refuses them for every other role.
- `deploymentModelRole` returns null for `extract`, so a deployment has no default and digests stay code-only until a member picks a model.
- Role choices are plain strings in the database, so no migration is needed.

`packages/adapter-kit` gets an `ExtractProvider` interface beside `decisions.ts`:
- `extract(request, context)` takes `{ model, text, fields }`.
- It returns `{ answers, usage }`.
- It has the same options shape as `DecisionProviderOptions`: `apiKey`, `zeroDataRetention`, `fetch`, `callObserver`, `onUsage`.
- It has an `ExtractProviderError` with the same kinds.

The digest asks for fixed fields:
- `what_happened`: text, at most 300 characters.
- `outcome`: enum `success` / `failure` / `partial` / `unknown`.
- `errors`: list of up to 10 objects `{ message, location, detail }`.
- `key_values`: list of up to 10 objects `{ name, value }`.

They are rendered as compact text in that order. Empty fields are left out, and a digest with nothing but `outcome: unknown` counts as no digest.

### The first adapter

Lives in `packages/adapters/src/providers/extract/cloudflare-workers-ai/`:
- the descriptor (catalog entry with `protocol: "extract"`, auth by API key, and an extra connection field for the account id, declared in the descriptor);
- the HTTP call;
- the mapping of `fields` to the model's typed field schema, and of answers back.

No vendor name appears outside the folder. It has offline conformance tests with recorded responses: a success, a provider error, a malformed body, and an over-limit body.

The call has:
- a 4-second timeout, combined with the run's abort signal;
- a response body cap;
- `redirect: "error"`.

Any failure, timeout or exhausted allowance means no model digest, and the result is exactly as in part 1. A failure is reported through `bestEffort`, never swallowed silently.

### Usage

Each call records usage with a new `UsageOperationKind` `"digest"`, through the same call-observer reservation and `recordUsage` path the decision providers use. `apps/api/src/billing/usage-breakdown.ts` labels it.

### Settings

A `ModelRoleSettings` block for `extract` sits next to the computer block, in the web model settings overlay and the mobile models screen:
- The block title is "Output summaries".
- It has one line explaining what it does: "Summarize long command and web output before the main model reads it."
- It uses the same picker as the approval role, so connections and keys use the shared connection settings.
- Like the computer block, it is reached from the settings menu rather than shown by default.

## Privacy

- **Code digests** send nothing anywhere.
- **Model digests** send cleaned work output (secrets, sensitive text and credential fields removed by part 1's cleaning) to the configured extraction provider. They happen only when a member picks a model for the role.
- **Personal data** never goes through this path: email, calendar, messaging and connector data are not on the allow-list.

## Prompt and cache

The digest layout and labels are model-facing text. That makes this a prompt change, and the repo expects an eval before and after. The `full-outputs` eval suite gains a case where the log's failure is past the cut. It checks that the model names the right test and file without rerunning the tests, reading the full output only if the digest lacks it. Grading is on tool-call structure and, for the answer, an LLM judge with a versioned rubric, never keyword matching.

The eval needs the bots' main model. It is written with the code and run when that model is available.

No tool definitions change, so the cached prefix is untouched.

## Testing

- Each reducer gets unit tests on real-shaped samples, including the null cases.
- The layout and caps are tested, including images kept and the trailer unchanged.
- The allow-list is tested: a blocked tool never reaches the provider, even when the role is set.
- The fallback is tested: timeout, error and no role all give exactly part 1's result.
- The adapter gets offline conformance tests.
- Role plumbing is tested: `modelSupportsRole`, the deployment default, and the picker showing only `extract` models.
- Usage is recorded with the `"digest"` kind.
- A live check of the first adapter with the owner's token happens by hand, outside the test suite.
- Checks: `pnpm check`, `pnpm checks`, and the web and mobile tests near the settings blocks.
