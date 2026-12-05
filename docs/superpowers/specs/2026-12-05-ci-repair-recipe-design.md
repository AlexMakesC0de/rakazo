# CI repair recipe (efficient context, part 3)

Status: approved direction, 2026-12-05. Branch `custom`. Builds on part 2a (`2026-12-04-output-digests-design.md`). Behavior for the repair itself follows OpenSRE (`tracer-cloud/opensre`, Apache 2.0), its "Fix GitHub CI" tool and `repair-github-ci` skill, wherever it has made a choice.

## Why

When CI fails on a pull request, a bot today has to be told, then spends 6 to 10 model calls finding the PR, listing checks, finding the failed job and paging through its log. Plain code can do all of that from the event itself. The model should start with the failure in hand and spend its calls on the fix.

The owner chose:
- automatic start when CI fails, through Rakazo's existing Git event routine trigger;
- automatic fix, pushed to the PR branch, as OpenSRE does at its default autonomy;
- a general mechanism, like a Claude Code mod or a Codex hook: code that runs at an event, before the model, with the CI recipe as its first use.

## Scope

1. **Routine trigger filter:** a Git event routine can start only for failed CI runs.
2. **Routine first step:** an optional command run in the bot's computer before the model's first turn; its digested output opens the run.
3. **Attempt limits:** at most one run per failing commit and a bounded number of repair runs per pull request.
4. **The CI repair recipe:** a plugin skill with OpenSRE's repair rules, and a routine setup that uses 1 to 3.

Not in scope:
- a GitHub-specific tool or API client in Rakazo's server (the first step uses `gh`, already in the computer image);
- repairs on branches with no pull request, and pushes straight to a base branch (OpenSRE does these only on explicit request; a later addition);
- CI health reports and analytics (OpenSRE's reliability agent);
- the public address for webhooks, which already exists (`INGRESS_PROVIDER`; Tailscale now, the `manual` provider with the owner's own network later).

## 1. Trigger filter

Today every delivery reaches every active Git event routine of the bot (up to 5), and the model decides what to do. The routine gains one field:

- `gitEventFilter`: `"all"` (default, today's behavior) or `"failed_ci"`.

`"failed_ci"` matches a delivery only when, read from the raw payload on the server:
- the event is `workflow_run` and the action is `completed`;
- `workflow_run.conclusion` is one of `failure`, `timed_out`, `startup_failure`, `action_required` (`cancelled` is left out, as OpenSRE does: cancelled siblings of a real failure are noise);
- `workflow_run.pull_requests` names at least one pull request. GitHub leaves this list empty for pull requests from forks, so fork PRs never start a repair, matching OpenSRE's refusal of fork branches.

A routine whose filter does not match is left out of the delivery. If no routine matches, the delivery is answered as ignored, as today when no routine is enabled.

The delivery metadata the model sees gains two safe fields: `conclusion` (from the allow-list above) and `pullRequestNumbers` (integers). Author-written text (branch names, titles, commit messages) stays out of the model's text, as today.

Settings: the Git event trigger shows a picker with "Any event" and "Failed CI runs" on web and mobile. No explainer text.

## 2. First step

A routine gains one optional field:

- `firstStep`: a shell command, at most 2,000 characters.

### When it runs

Once per run, in run assembly, before the first model turn, for each routine the run came from that has one, in the order the routines appear in the task. Webhook-started runs today do not record which routines they came from (the task prompt bundles them), so the delivery records the matched routine ids for the run to read.

The output is stored with the task the first time, so a retry, a resume or a later turn reuses it and never runs the command again. This also keeps the opening message identical across attempts, so the prompt cache is unaffected.

### How it runs

Exactly as a command watch runs its command today (`routines/routine-watch.ts`):
- in the bot's computer, acquired through the run's own computer (the same lease the model's tools use), in the bot's workspace directory;
- with the bot's command credentials as environment variables, loaded through `shellCommandEnvironment`, their values registered for redaction, and their use recorded;
- with a 120-second timeout and the run's abort signal;
- with the event's details as environment variables, not as model text:
  - `EVENT_NAME`, `EVENT_ACTION`, `EVENT_CONCLUSION`
  - `EVENT_REPOSITORY` (`owner/name`, validated against `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`, else omitted)
  - `EVENT_RUN_ID`, `EVENT_HEAD_SHA` (validated as a run id and a 40-character hex SHA)
  - `EVENT_PULL_REQUESTS` (space-separated integers)

  Generic deliveries set only `EVENT_NAME`. Scheduled runs set none.

### What the model receives

The output is rendered as a shell result (stdout, stderr, exit code), cleaned (part 2a terminal cleaning and `cleanToolText`), and digested with the 2a log reducer when it is long. Its full text is kept for `read_output` like any cut result. It is added after the routine blocks (the owner's words must stay first, see `inboundRoutinePrompts`), under a marker so it never counts as owner text (the watch note's marker approach). It counts as outside content, so the run is tainted, exactly as if the model had run the command and read its output.

If the command fails, times out, or the computer cannot start, the run still starts. The opening message says the first step did not complete, with the exit code or the reason.

### Who may set it

A first step runs a command without a model or an approval, so creating or changing one follows the command watch rule: when a bot sets it, a person approves once. The owner setting it in the routine editor needs no approval.

Settings: a "First step" command field in the routine editor on web and mobile, shown under the trigger fields, with a placeholder example command. No explainer text.

## 3. Attempt limits

OpenSRE stops a repair after three failed attempts and never repeats work for one head commit. Webhook-driven repairs need the same, or a bad fix can start an endless push, fail, repair loop.

Applied on the server when a `failed_ci` delivery matches, before any run is created:
- **One run per failing commit:** a delivery for a (routine, repository, head SHA) already handled is ignored. GitHub sends one `workflow_run` delivery per workflow, so several failing workflows on one commit become one run.
- **At most 3 repair runs per pull request in 24 hours** per routine. The fourth is not started; the bot's chat gets one plain note (no model call) that repairs for that pull request stopped after 3 attempts.

The counts are kept in Postgres, keyed by routine, repository and pull request, written in the same transaction that records the delivery, so two instances receiving deliveries at once cannot both start one.

## 4. The CI repair recipe

A plugin, `ci-repair`, in the fork's `plugins/` (like `errands`), with one skill, `repair-ci`, adapted from OpenSRE's rules. The routine set up for it:
- trigger: Git event, filter "Failed CI runs";
- first step:

  ```sh
  for pr in $EVENT_PULL_REQUESTS; do
    gh pr view "$pr" --repo "$EVENT_REPOSITORY" --json number,url,state,headRefName,baseRefName,isCrossRepository,mergeStateStatus,headRefOid
  done
  gh run view "$EVENT_RUN_ID" --repo "$EVENT_REPOSITORY" --log-failed
  ```

- prompt: "CI failed on a pull request. Use the repair-ci skill to fix it and push to the pull request's branch."

The skill's rules (from OpenSRE):
1. Work only on an open pull request whose branch is in the same repository. Closed, merged or cross-repository pull requests: say so in one line and stop.
2. Work in a separate checkout of the pull request's head branch in the bot's workspace, never in another branch's working tree.
3. If the branch is behind its base or conflicts with it, merge the base branch in first; a failure already fixed on the base needs no other change. Regenerate lockfiles rather than hand-merging them. A conflict that needs a person's choice: comment on the pull request with the files and the choice, and stop.
4. Tell CI-caused failures from code-caused ones. A runner that died, a network or registry outage, a rate limit, or a test that fails without a related change is CI-caused: re-run the failed jobs once (`gh run rerun --failed`) and change no code.
5. For a code-caused failure, fix the cause, not the symptom: no skipped tests, no loosened assertions, no disabled checks. Run the failing test or check locally when the computer can.
6. Commit only the fix, and push to the pull request's head branch without force. Never push to the base branch, never open a new pull request.
7. If nothing is failing any more, push nothing.
8. Report in the chat in a few lines: what failed, why, what changed, and the pushed commit.

The repair run's own push starts new CI, whose result arrives as a new delivery: a pass ends it, a fail starts the next attempt within the limits in section 3. This replaces OpenSRE's in-process wait for checks.

### Approvals

Webhook-started runs already gate `shell` (`outsideRunToolRequiresApproval`). The recipe changes nothing there:
- in Auto mode the approval model judges each push against the routine's instructions, which ask for exactly this push;
- in Ask mode an approval card appears and expires after `UNATTENDED_APPROVAL_EXPIRE_AFTER_MS`;
- Never ask runs it.

This keeps the guard against outside text steering the bot: the CI log is written by whoever pushed the commit.

### Setup the owner does once

- A public address for webhooks (`INGRESS_PROVIDER`), the Git event URL added as a GitHub webhook with the `workflow_run` event.
- A fine-grained GitHub token for the repositories, saved as the bot's command credential `GH_TOKEN`, with: contents read and write, pull requests read and write, actions read and write (re-running jobs), metadata read.
- The repository cloned in the bot's workspace, or the skill clones it on first use.

## Testing

- Filter: each conclusion, `cancelled` ignored, empty `pull_requests` ignored, non-`workflow_run` events ignored, `"all"` unchanged.
- Metadata: `conclusion` and `pullRequestNumbers` added, no author text.
- First step: runs once and is reused on resume; event variables set and validated; credentials loaded and redacted; output digested and placed after the routine blocks under the marker; the run is tainted; failure and timeout still start the run.
- Approval: a bot setting or changing a first step asks a person once.
- Limits: same head SHA twice gives one run; the fourth run for one pull request in 24 hours is not started and the note is posted; concurrent deliveries start at most one.
- Recipe: the skill passes the plugin checks; the first-step command is checked against recorded `gh` output shapes offline.
- An eval case: a failed CI first-step output opens the run; the model fixes the named file and pushes to the head branch without rerunning the log fetch. Graded on tool-call structure and an LLM judge; written, run when the bots' model is available.
- Checks: `pnpm check`, `pnpm checks`, web and mobile tests near the routine editor.
