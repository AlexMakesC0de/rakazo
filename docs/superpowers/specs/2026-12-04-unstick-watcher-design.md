# Request task lists and the unstick watcher

Date: 2026-12-04. Branch: `custom`. Revised the same day after two reviews and a design change (see "Review changes").

## Goal

Keep the user's work moving without the user stepping in, and without bots running for no reason.

Two parts, built in this order:

1. **Request task lists.** A bot's task list belongs to the request it serves, not to one turn. It carries across the bot's turns, is saved on every change, and can mark a step as blocked and say who it waits on.
2. **Unstick watcher.** When a request's list shows work left and nobody working on it, the watcher sends the right bot one short nudge. It reads the list rather than guessing.

Background: the "System 1 + System 2" idea (a cheap layer makes routine decisions, the main model does the real work). Here the cheap layer is plain code. The watcher makes no model calls; the nudged bot's own model does the work.

## Non-goals

- No reports, digests, notifications or "bot was stuck" notices to the user.
- No status-update nudges for long-running work.
- No linked lists across bots. Each bot keeps its own list for its part; a hand-off shows as a blocked step.
- The watcher never answers questions, approves or re-raises cards, pays, or works around anything that waits for the user.
- No duplicate of existing behavior: a failed or cancelled bot-to-bot request already reports back to the sender (`run-complete.ts`, `run-fail.ts`, the reconciler's stuck-work pass), and repeated identical failing calls within a run are already handled by the tool-loop guard (`runs/turn/tool-loop.ts`).

## Root

The root is the user's message that the work ultimately serves. It is stored on the run when the run is created.

New nullable column `Run.rootMessageId`:

- `user` run whose source message was written by the run's owner (`Message.authorUserId === Run.userId`) and has no `bot_message_received` block: the root is its source message. The same applies to a `follow_up` the owner typed.
- `bot_message` run (`messaging/bot-messages.ts`): copy the sender run's `rootMessageId`. The sender run is in scope where the run is created. (The received message has role `user` and its `runId` points at the receiving run, so it is never itself a root.)
- `follow_up` run from a group hand-off (`bots/group-handoff.ts`): copy the handing-off run's `rootMessageId`.
- Background helper and `helper_result` runs: copy the parent run's `rootMessageId`.
- `watcher_nudge` run: copy the stalled run's `rootMessageId`.
- Every other trigger (`routine`, `webhook`, `messaging`, `tickets`, `call_end`, `reaction`, `resume`, `spawn`, `skill`, `cloud_agent`, `purchase`, `media`, `created` and any added later): null.

Runs created before this change have a null root.

## Part 1: Request task lists

### Data

New table `request_task_lists`: `id`, `spaceId`, `botId`, `threadId`, `rootMessageId`, `steps` (JSON, `PlanStep[]`), `state` (`open`, `done` or `superseded`), `createdAt`, `updatedAt`. Unique on (`botId`, `rootMessageId`): one list per bot per request.

`PlanStepStatus` gains `blocked`. A `blocked` step must carry `waitingOn`: `{ kind: "user" }` or `{ kind: "bot", botId }`, plus `reason` (at most 120 characters). Other statuses carry neither.

### Behavior

- `update_plan` in a run with a root writes the whole list to that bot's row for the root (create or replace) in the same transaction as the existing `thread.plan` event. In a run without a root it behaves as today and writes no row.
- A run with a root whose bot already has an open list for it gets that list in its context at the start ("Your task list for this request so far"), and is told to keep it current rather than start a new one. The text goes after the cached prefix, per the prompt rules.
- When every step is `completed`, the row's state becomes `done`.
- A newer message from the owner in the same thread marks that bot's older open lists in the thread `superseded`. The next run shows the superseded list once, so the bot can carry unfinished steps into the new request's list if they still apply.
- The `update_plan` tool definition adds `blocked`, `waitingOn` and `reason`. Its description gains one sentence: mark a step blocked when it waits on the user or another bot, and name which. This is a prompt change. No eval covers `update_plan` today; add a small eval case (a task that waits on another bot should end with a blocked step naming that bot) and run it before and after.

### Display

The chat keeps today's task-list box (`PlanBox` on web, the message presentation on mobile), snapshotted on each reply. A `blocked` step shows its reason in muted text with the same icon on both surfaces. No other UI changes.

## Part 2: Unstick watcher

### When it checks

A Postgres trigger on `runs`, following the existing `runs_schedule_reply_delivery` migration (`20261214120000_run_reply_delivery_job`): `AFTER UPDATE OF status`, when the new status differs and is `completed` or `failed`, and `root_message_id` is not null. It calls `graphile_worker.add_job('watcher_check', ...)` with job key `watcher:<runId>`, run-at 10 minutes later for `completed` and 15 minutes for `failed`. Because the job is added in the same transaction as the status change, no sweep is needed. The job reads current state when it runs, so a run that was resumed or superseded in the meantime simply doesn't fire.

### What it decides

The job looks at the ended run's bot, its root and that bot's list for the root.

Nothing happens if any of these is true:

- The run was `cancelled` (never scheduled), or the root is older than 3 days.
- The list is `done` or `superseded`, or there is no list and the run `completed`.
- A run for this bot and root is `queued`, `leased`, `running` or waiting for the user, or holds an open approval card, payment or purchase.
- The run's final text is a loop-guard stop (`isLoopGuardStopText`).
- The bot is archived.

Otherwise:

| The list or run shows | Action |
|---|---|
| A step `blocked` on the user | Nothing. It is waiting correctly. |
| A step `blocked` on bot B, B's list for the root is `done` | Nudge this bot: B finished its part, continue. |
| A step `blocked` on bot B, B's list is open and B has no active run for the root | Nudge B: continue your part. |
| A step `blocked` on bot B, B has an active run or is itself waiting for the user | Nothing. |
| Steps `pending` or `in_progress`, no blocked step | Nudge this bot: continue from the first unfinished step (`unfinished_plan`). |
| The run `failed` with error kind `output`, a transient error, or no kind (`normalizeRunError`) | Nudge this bot: retry from where it stopped (`failed_no_retry`). User-caused kinds (key, credit, spending, plan, model) do nothing. |

Rows are read in that order and the first match wins.

### Stopping pointless runs

1. **Root required.** Work with no root is never nudged.
2. **The list decides done.** A `done` or `superseded` list, or a step waiting on the user, is never pushed.
3. **Progress check.** A second nudge for the same bot and root needs progress since the first: more steps `completed`, a step newly blocked or unblocked, or a different error kind or message. Watcher messages and bot replies don't count.
4. **Caps**, checked in this order: at most 2 nudges per bot per root; at most 3 nudges per bot in any rolling 24 hours; at most 1 escalation per root.
5. **Escalation.** When a bot would need a third nudge, or its second shows no progress, the watcher sends one message to the bot that handed it the work (the sender run's bot for `bot_message`, the handing-off bot for a group `follow_up`). It names the stalled bot, the root's first line and the first unfinished or blocked step. When the user wrote to the stalled bot directly, the watcher stops quietly. A cap that blocks a nudge sends nothing else.

### The nudge

A fixed template per action, in `packages/core/src/runs/watcher-nudge.prompt.ts`. It contains only the template's words, step text from the bots' own lists (cut to 120 characters), bot names, and the root's first line (cut to 120 characters). No shell output, error text or web content is quoted. Example:

> You stopped with steps left on "Fix the login redirect". Next step: "Run the auth tests". Continue from there, or mark the step blocked and say who you are waiting on.

Delivery: a thread message with role `system` and an `automated()` label (`messaging/automated-messages.prompt.ts`), as `routine-watch.ts` writes. Then a new task and a queued run with trigger `watcher_nudge`, its source message being that system message, started with `wakeRun`.

### Authority

A nudge never carries the user's authority:

- The approval checker and the runtime treat it as an automated system message: never a user message, never a peer bot, never approval of anything.
- `userComputerOwner` gives a `watcher_nudge` run the answer the bot's last run for the root got (re-evaluated with that run's trigger and source role), never more.
- If that run had read outside content (`isRunTaintedBeyondOwnComputer`), the nudge run starts marked the same way, so computer calls ask the user as they would have.
- Approval cards in a `watcher_nudge` run expire like other unattended runs' cards (`approvalCardExpires`).

`watcher_nudge` is added to `RUN_TRIGGERS`. Where code branches on trigger, it behaves like `follow_up` from a non-user source: not owner-started (`isOwnerStartedRun` false), keeps the conversation turn (`retainsConversationTurn` true), sends no push notification on finishing unless the bot messages the user. The implementation plan lists every file that switches on trigger and records the decision for each.

### Storage

Table `watcher_nudges`: `id`, `spaceId`, `botId`, `rootMessageId`, `stalledRunId`, `action`, `kind` (`nudge` or `escalation`), `progressKey` (completed-step count, blocked-step set, error kind and message hash), `createdAt`. Unique on (`stalledRunId`, `kind`), so a retried job never sends twice for one run.

## Settings

- One env switch, `WATCHER_MODE`: `off` (default, so self-hosters opt in) or `on`. Part 1 is always on.
- The time limits (10 and 15 minutes, 3 days) and caps are constants.

## Error handling

- A `watcher_check` job that throws is retried by the queue with its usual backoff. The unique index prevents doubles.
- JSON that fails its schema (a list's steps, message blocks) skips that row, following the repository's `readJsonColumn` and `storedMessageBlocks` rules.

## Testing

Part 1:
- Root assignment at run creation: the owner's message, a two-bot `bot_message` chain, a group hand-off, a helper, a nudge, and a routine (null).
- `update_plan` writes one row per bot per root, replaces it on update, marks it `done` when complete, and writes nothing without a root.
- An owner's newer message supersedes older open lists in that thread only.
- A later run for the same root gets the open list in its context.
- `blocked` requires `waitingOn` and `reason`; other statuses reject them.
- Web and mobile render a blocked step with its reason.

Part 2:
- One test per row of the decision table, plus each "nothing happens" condition.
- Caps, the progress check and the escalation target, including stopping quietly at the top.
- A real-Postgres test: a status change to `completed` adds the job, the job writes one row and queues one `watcher_nudge` run, and running it twice adds nothing.
- `userComputerOwner` and the outside-content mark for `watcher_nudge` match the bot's last run.

## Rollout

`RunTriggerSchema` is a zod enum, so the previous release can't read a `watcher_nudge` run. For the user's single deployment, `rakazo stop` followed by `rakazo` with the new image avoids any overlap. Ship part 1 first and use it for a few days. Then ship part 2 and set `WATCHER_MODE=on`. Keep a known-good image tag for rollback.

## Review changes

After the first reviews, removed: `handoff_died` (failed and cancelled hand-offs already report back; an expired card already wakes the run with a deny), `repeated_failure` (the tool-loop guard handles it), `long_silence` (a status report; it can't reach a hung run), steering-message nudges (read as the user), escalation to the user, the per-bot switch, env overrides for constants, and the 5-minute sweep (replaced by a database trigger). Fixed: the root is stored at run creation; nothing resumes cancelled or superseded work; no outside text is quoted; a nudge run gets no more computer access than the bot's last run had.

After the user's design change: the task list now belongs to the request (part 1), with a `blocked` state that says who a step waits on, so the watcher reads the list's own status instead of inferring it from run outcomes.
