# CI repair recipe (efficient context, part 3)

Status: approved direction, 2026-12-05, revised the same day after two reviews (one against the code, one against OpenSRE and for safety). Branch `custom`. Builds on part 2a (`2026-12-04-output-digests-design.md`). Repair behavior follows OpenSRE (`tracer-cloud/opensre`, Apache 2.0: its "Fix GitHub CI" tool, `ci_fix` package and `repair-github-ci` skill) wherever it has made a choice; the owner asked for that instead of new questions.

## Why

When CI fails on a pull request, a bot today has to be told, then spends several model turns (and, in a webhook-started run, as many approval checks) finding the PR, listing checks, finding the failed jobs and paging through logs. Plain code can do that from the event itself, and can also decide when there is nothing to do. The model should start with the failure in hand and spend its calls on the fix.

The owner chose:

- automatic start when CI fails, through Rakazo's existing Git event routine trigger;
- automatic fix, pushed to the PR branch with no prompts, as OpenSRE does at its default autonomy;
- a general mechanism, like a Claude Code mod or a Codex hook: code that runs at an event, before the model, with the CI recipe as its first use.

## Scope

1. **Trigger filter:** a Git event routine can start only for failed CI runs on a same-repository pull request.
2. **Run first:** an optional routine command run in the bot's computer before the model's first turn. Its output opens the run, digested like any long shell result. A reserved exit code ends the run with no model call.
3. **Repair limits:** one run per failing commit, at most 3 repair runs in a row per pull request, and a newer commit cancels the repair of an older one.
4. **The CI repair recipe:** a plugin skill with OpenSRE's rules, a run-first script, and a one-time setup.

Not in scope:

- a GitHub API client in Rakazo's server (the script uses `gh`, which the Docker computer image includes; other computer kinds need `gh` installed by the owner);
- repairs on branches with no pull request, and pushes straight to a base branch;
- CI health reports (OpenSRE's reliability agent);
- the public address for webhooks, which exists (`INGRESS_PROVIDER`: Tailscale now, the `manual` provider on the owner's own network later);
- waiting for the pushed commit's checks inside the run (see "After the push").

## 1. Trigger filter

Today every delivery reaches every active Git event routine of the bot (`take: 5`), all bundled into one message.

The routine gains `gitEventFilter`: `"all"` (default, today's behavior) or `"failed_ci"`. It is part of the routine query's `where`, so `failed_ci` routines are never cut off by the `take`.

`"failed_ci"` matches a delivery only when, read from the raw payload in `github-webhook.ts`:

- the event is `workflow_run` and the action is `completed`;
- `workflow_run.conclusion` is `failure`, `timed_out` or `startup_failure` (OpenSRE's failed set; `cancelled` is noise beside a real failure, and `action_required` means waiting for someone's approval, not a code failure);
- at least one entry of `workflow_run.pull_requests` has its head repo and base repo equal to the delivery's repository, and its `head.sha` equal to `workflow_run.head_sha`. Fork pull requests (GitHub lists none for them) and stale deliveries for an older head are left out.

All GitHub payload parsing stays in `github-webhook.ts`; the names elsewhere (`gitEventFilter`, `"failed_ci"`, `EVENT_*`) are neutral.

The metadata the model sees gains `conclusion` (from the set above) and `pullRequestNumbers` (integers; the metadata value type is widened for this one list). Author-written text stays out, as today.

## 2. Run first

A routine gains `runFirst`: a shell command, at most 8,000 characters, validated with `commandRefusal` on create and update, as command watches are.

### Delivery

A matched routine that has `runFirst`, or uses `failed_ci`, is delivered as its own message, not bundled with other routines:

- with `allowParallelRun: true`, so a busy chat (a repair still running) never turns it into held text with no run (`sendUserMessage` would otherwise make a `steeringMessage` with no task);
- with `Run.routineId` set (the code that assumes `trigger === "routine"` whenever `routineId` is set is checked and adjusted: `run-assembly-context.ts`, routine history, the failure pause);
- with the routine id in the delivery nonce key.

The parallel run still waits for the bot's computer lease, as runs do today.

The task gains one nullable JSON column, `inbound`, written in the same `tx.task.create`:

- `routineId`;
- `runFirst`: the command text as it was when the event arrived (a routine edit afterwards does not change what runs);
- `eventEnv`: the event variables below;
- later, `runFirstResult`: `{ text, exitCode, status }`.

It holds repository names and log text, so it is content-encrypted (`ENCRYPTED_MODELS.Task`, hidden, no plain keys) and added to the content migration. It is read with `readJsonColumn`.

Scheduled routines with `runFirst` are forced to `inChat: false`, as command watches are, so a busy chat never hands the run over as text. A change to `runFirst` also clears `computerPromptHash`, like other routine changes the database trigger tracks.

### Event variables

Set only for the command, never in model text:

- `EVENT_NAME`, `EVENT_ACTION`, `EVENT_CONCLUSION`;
- `EVENT_REPOSITORY`: `owner/name`, validated against `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`, else omitted;
- `EVENT_RUN_ID` (digits), `EVENT_HEAD_SHA` (40 or 64 hex characters);
- `EVENT_PULL_REQUESTS`: the matching pull request numbers, space-separated;
- `BOT_COMMIT_EMAIL`: the bot's commit identity, `bot-<botId>@users.noreply.invalid`, so its commits can be told from people's (section 3).

Generic webhook deliveries set `EVENT_NAME` and `BOT_COMMIT_EMAIL`; scheduled runs set only `BOT_COMMIT_EMAIL`.

### Running it

In a new module, `runs/assembly/run-first-step.ts`, after `createRunContext` and before `buildTurnPrompt`, once per task:

- through the run's own computer (`getRunComputer`), which takes the run's computer lease, provisions, and records use; if the computer cannot start, the run fails as any run does today;
- reusing the run shell tool's code: per-run `shellCommandEnvironment` with the run's secrets registered for redaction, the desktop guard, `nativeShellCommandArgv` for native shells, `appendComputerCommand` so it shows in the computer panel, and vault-use recording;
- 120-second timeout and the run's abort signal; output capped while streaming at 256 KB.

The result is saved to `inbound.runFirstResult` with an update that only writes when none is saved, after checking the run's fence. A retry or resume reuses it. Two attempts at once may both run the command (delivery is at-least-once); run-first commands are meant to read, and the recipe's only reads.

### Exit code 78: nothing to do

If the command exits with 78, the run ends without a model call. If the last line of its stdout is not empty, it is posted in the bot's chat as a plain note; otherwise nothing is posted. This is where code refuses what OpenSRE refuses without spending a model call: a closed or merged pull request, a moved head, a pull request waiting on a person's decision.

### What the model receives

Any other exit, a timeout, or a failure to run gives the model:

- the output as a shell result (stdout, stderr, exit code), cleaned with 2a's terminal cleaning and `cleanToolText`;
- digested by 2a when long, with its full text kept for `read_output`. The runtimes create the full-output store, so the saved text is passed to the runtime as a new request field, `openingOutputs: [{ toolName: "shell", text, exitCode }]`; both runtimes keep and digest it at start. Ids come from the content hash, so a resumed run gets the same `out_` id;
- rendered in `buildTurnPrompt` right after the task prompt, fenced as untrusted data with `escapePromptData` (CI logs are written by whoever pushed). The wording lives in a new `run-first.prompt.ts`; it is a prompt change.

The owner's words stay those of the routine prompt: the output never enters `task.prompt`, so neither `inboundRoutinePrompts` nor `routineTaskInstructions` sees it. Webhook runs already start tainted; a scheduled run calls `markReadOutsideContent` with the output, so approvals treat it as outside text.

If the command fails or times out, the model is told so, with the exit code or reason, and the run continues.

### Who may set it

`runFirst` runs a command with no model and no approval, so it follows the command watch rule:

- a bot setting or changing it (`schedule_create`, `schedule_update`, `create_child_routine`) needs a person's approval once (`unattendedWatch` extended to `args.runFirst`);
- the owner setting it in the routine editor needs none;
- copying a routine, importing an agent, or copying across a fleet drops `runFirst`, since a copy would run with the copier's credentials.

The schedule tools' definitions and `routine-triggers.prompt.ts` gain the field. That is a prompt change, covered by the eval below.

### Settings

- Web: the Git event card gets an `OptionSelect` with "Any event" and "Failed CI runs"; the editor gets a "Run first" command field with an example placeholder, under the triggers.
- Mobile: the Git row's menu gets the two filter choices; a native text row for "Run first", hidden when the routine is locked.
- The routine list's trigger summary shows the filter.
- No explainer text.

## 3. Repair limits

A new table, `RoutineEventRun`: `routineId`, `repository`, `pullRequest`, `headSha`, `runAttempt`, `botCommit` (boolean), `runId`, `createdAt`, `stopNotedAt`. Unique on (`routineId`, `repository`, `pullRequest`, `headSha`, `runAttempt`). No "attempt", "claim" or "lease" in column names other than `runAttempt`, which is GitHub's own field name for the workflow run's attempt; if the `no-hand-rolled-leases` check refuses it, it becomes `rerunNumber`.

Applied in the `claim` hook of `sendUserMessage`, which runs inside the send transaction after the thread lock, so concurrent deliveries for one bot are already serialized:

- **One run per failing commit:** a row for the same routine, repository, pull request, head SHA and run attempt means the delivery is ignored. Several failing workflows on one commit become one run, and the run-first script reads all of them. A rerun of the failed jobs is a new run attempt, so if it fails again it starts a run.
- **At most 3 repair runs in a row:** the head commit's author email is compared with `BOT_COMMIT_EMAIL`. A commit by anyone else resets the count. The fourth run after the last person's commit is not started; the chat gets one plain note, at most once (`stopNotedAt` set in the same transaction), that repairs for that pull request stopped after 3 attempts and wait for a new commit. This is OpenSRE's rule: three failed attempts, then skip until new commits land.
- **A newer commit wins:** a matching delivery for a pull request whose routine run on an older head is still active cancels that run.
- Rows older than 30 days are deleted in the same transaction.
- A lost claim (`SendClaimLostError`) is answered as ignored, not as a server error.

## 4. The CI repair recipe

A plugin, `ci-repair`, in the fork's `plugins/`, with a NOTICE crediting OpenSRE, holding:

- the skill `repair-ci`;
- `run-first.sh`, the script to paste into the routine's "Run first" field;
- a README with the setup below.

### The run-first script

For each pull request in `EVENT_PULL_REQUESTS`:

1. `gh pr view` with `number,state,isCrossRepository,headRefName,baseRefName,headRefOid,mergeStateStatus,url`. Exit 78 with a one-line note if it is not open, is cross-repository, or its head is no longer `EVENT_HEAD_SHA`.
2. Look for a decision-needed marker comment (`<!-- ci-repair: needs-person <sha> -->`) on that head, from an author whose association is owner, member or collaborator, so a pasted copy cannot block repairs. Exit 78 if found.
3. Print the pull request's facts.

Then list every failed run for the commit (`gh run list --commit "$EVENT_HEAD_SHA" --json databaseId,name,conclusion,status`) and print `gh run view <id> --log-failed` for each, with the `job<TAB>step<TAB>timestamp` prefix stripped so lines start with the log text. Runs still in progress are not waited for.

Part 2a's log reducer gains GitHub's `##[error]` marker, with a test on a real `--log-failed` sample, so the digest finds the errors.

### The skill's rules (from OpenSRE)

1. Use the run-first output; do not fetch the logs again.
2. Check out exactly `EVENT_HEAD_SHA`'s branch head in a separate checkout in the bot's workspace; if the branch has moved, stop.
3. If the branch is behind its base or conflicts with it, merge the base in first; a failure already fixed there needs no other change. Regenerate lockfiles rather than hand-merging them. A conflict needing a person's choice: comment on the pull request with the files, the choice, and the marker comment for that head; then stop.
4. Tell CI-caused failures from code-caused ones. A runner that died, a network or registry outage, a rate limit, or a test failing with no related change is CI-caused: re-run the failed jobs once (`gh run rerun --failed`), change no code, and say in the chat that a second failure will start one more repair.
5. For a code-caused failure, fix the cause: no skipped tests, loosened assertions or disabled checks. Run the failing test or check locally when possible.
6. Never edit `.github/workflows`; if the fix belongs there, report it instead.
7. Commit only the fix, with `BOT_COMMIT_EMAIL` as author, and push to the head branch without force. A rejected push means someone pushed meanwhile: stop.
8. Push nothing if nothing is failing any more.
9. Report in a few lines: what failed, why, what changed, the pushed commit, and that CI will report back.

### After the push

The push starts new CI. A failure arrives as a new delivery and starts the next attempt within the limits; a pass ends it silently. Not covered, and accepted: a pull request that conflicts after the push (GitHub starts no checks) and CI that never starts. The skill's closing line ("CI will report back") makes silence readable.

### Approvals and the bot

Webhook-started runs gate every tool outside a short safe list, so each shell command is a check in Auto mode and a card in Ask mode. OpenSRE's default runs without prompts. The setup is therefore:

- **a dedicated CI bot**, whose only command credential is `GH_TOKEN`, so text injected through a CI log can reach nothing else;
- an **Always allow rule on `shell`** for that bot, so the repair runs unattended and pays no approval call per command;
- the bot's cheaper model, set on the routine.

Secret masking: Rakazo hides the values it knows (the bot's credentials, the run's secrets); it does not mask secret-looking patterns in logs as OpenSRE optionally does. GitHub already masks the repository's own secrets in logs. Accepted, noted.

### Setup the owner does once

1. The public address (`INGRESS_PROVIDER`, Tailscale now).
2. A GitHub webhook on each repository: the bot's Git event URL, its secret, the `workflow_run` event only.
3. A fine-grained token for the chosen repositories only, saved as the CI bot's command credential `GH_TOKEN`: contents read and write, pull requests read and write, actions read and write, metadata read; no workflows permission. The token is the owner's, so pushes show as the owner and, unlike Actions' own token, start CI.
4. Base branches protected so they need a pull request.
5. In the CI bot's computer, once: `gh auth setup-git`, so `git push` uses the token.
6. The routine: Git event, "Failed CI runs", "Run first" from `run-first.sh`, the prompt "CI failed on a pull request. Use the repair-ci skill to fix it and push to the pull request's branch.", the cheaper model.

## Efficiency

Versus today: the 2 to 5 model turns and as many approval checks spent finding the failure are gone, refusals cost no model call, and the failure arrives as a digest instead of up to 12,000 characters of setup noise resent every turn. The eval measures model calls and approval calls before and after.

## Testing

- Filter: each failed conclusion; `cancelled` and `action_required` ignored; fork, other-repo and stale-head pull requests ignored; non-`workflow_run` events ignored; `"all"` unchanged; `failed_ci` routines found despite `take`.
- Delivery: a busy chat still gets a run; one message per run-first routine; `Run.routineId` set; `inbound` written, encrypted, and read back.
- Run first: runs once and is reused on resume; event variables set and validated; credentials loaded and redacted; output capped, digested, kept for `read_output` with a stable id, fenced after the task prompt; owner words unchanged; scheduled runs tainted; failure and timeout still reach the model; exit 78 ends the run with the note, and with no note when the last line is empty.
- Who may set it: a bot setting or changing `runFirst` asks once; copies drop it; `commandRefusal` applies.
- Limits: same commit twice gives one run; a rerun attempt gives a run; three bot-commit runs then a stop note once; a person's commit resets; a newer head cancels the older run; concurrent deliveries start one; a lost claim answers ignored.
- 2a: `##[error]` lines found in a real `--log-failed` sample.
- Recipe: the script checked offline against recorded `gh` output shapes (open, closed, cross-repository, moved head, marker present, two failed runs).
- Eval: a failed-CI opening output; the model fixes the named file and pushes to the head branch without fetching logs again; model calls and approval calls counted. Graded on tool-call structure and an LLM judge; written, run when the bots' model is available.
- Checks: `pnpm check`, `pnpm checks`, web and mobile tests near the routine editor.

## Rollout risk

All schema changes are additive and nullable or defaulted. During a deploy, the previous worker runs new tasks without their run-first step and the previous API ignores the filter for a few seconds.
