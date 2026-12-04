# Unstick watcher

Date: 2026-12-04. Branch: `custom`. Revised the same day after two reviews (see "Review changes").

## Goal

Keep the user's work moving without the user stepping in. When a bot stops partway through something the user asked for, the watcher sends that bot one short nudge so it continues. It does not report to the user, and it does not keep bots running when there is nothing useful to do.

Background: the "System 1 + System 2" idea (a cheap layer makes routine decisions, the main model does the real work). Here the cheap layer is plain code. The watcher makes no model calls; the nudged bot's own model does the work.

## Non-goals

- No reports, digests, notifications or "bot was stuck" notices to the user.
- No status-update nudges for long-running work.
- No separate goal object. The goal is the user's original message (see "Root").
- It never answers questions, approves or re-raises cards, pays, or works around anything that waits for the user.
- It does not duplicate what Rakazo already does: a failed or cancelled bot-to-bot request already reports back to the sender (`run-complete.ts`, `run-fail.ts`, the reconciler's stuck-work pass). Repeated identical failing calls within a run are already handled by the tool-loop guard (`runs/turn/tool-loop.ts`).

## Root

The root is the user's message that the work ultimately serves. It is stored on the run when the run is created, so nothing has to be traced later.

New nullable column `Run.rootMessageId`:

- `user` run whose source message was written by the run's owner (`Message.authorUserId === Run.userId`) and has no `bot_message_received` block: the root is its source message.
- `bot_message` run (`messaging/bot-messages.ts`): copy the sender run's `rootMessageId`. The sender run is in scope where the run is created.
- `follow_up` run from a group hand-off (`bots/group-handoff.ts`): copy the handing-off run's `rootMessageId`. The same applies to a `follow_up` the owner typed, which takes its own source message as for `user`.
- Background helper and `helper_result` runs: copy the parent run's `rootMessageId`.
- `watcher_nudge` run: copy the stalled run's `rootMessageId`.
- Every other trigger (`routine`, `webhook`, `messaging`, `tickets`, `call_end`, `reaction`, `resume`, `spawn`, `skill`, `cloud_agent`, `purchase`, `media`, `created` and any added later): null. A run with no root is never nudged.

A root older than 3 days is treated as null. A newer message from the owner in the same thread closes every older root in that thread: the user has moved on.

Runs created before this change have a null root and are ignored.

## Rules

Two rules, both checked a fixed time after a run ends.

| Rule | Fires when | Nudge |
|---|---|---|
| `unfinished_plan` | The run ended `completed`. Its last task-list update (the run's latest `thread.plan` event) has a step that is `pending` or `in_progress`. Its final text is not a loop-guard stop (`isLoopGuardStopText`). | Continue from the first unfinished step, or tell your chief what blocks you. |
| `failed_no_retry` | The run ended `failed` with an error kind of `output`, a transient error, or no kind (`normalizeRunError`). Kinds that are the user's key, credit, plan or model never fire. | Retry from where you stopped. |

Both rules also require all of these:

- The run has a root, and the root is not closed (see "Root").
- No newer run exists for the same bot and thread, in any status.
- No run for that bot and thread is waiting for the user, and none holds an open approval card, payment or purchase.
- The bot is not archived.

`cancelled` runs never fire: a cancel is the user's or the system's decision to stop.

## Scheduling

A Postgres trigger on `runs`, following the existing `runs_schedule_reply_delivery` migration (`20261214120000_run_reply_delivery_job`): `AFTER UPDATE OF status`, when the new status differs and is `completed` or `failed`, and `root_message_id` is not null. It calls `graphile_worker.add_job('watcher_check', ...)` with job key `watcher:<runId>`, run-at 10 minutes later for `completed` and 15 minutes for `failed`. Because the job is added in the same transaction as the status change, no sweep or reconciler pass is needed.

The job runs the rules for that run once. Every check reads current state, so a run that was resumed or superseded in the meantime simply doesn't fire.

## Stopping pointless runs

1. **Root required**, as above.
2. **Done means done.** A completed run with no task list, or with every step completed, never fires.
3. **Progress check.** A root's second nudge needs progress since its first: more task-list steps completed, or a different error kind or message. Watcher messages and bot replies don't count as progress. With no progress, the watcher escalates once instead (below).
4. **Caps**, checked in this order: at most 2 nudges per root; at most 3 nudges per bot in any rolling 24 hours; at most 1 escalation per root. A nudge blocked by a cap is not sent and nothing replaces it, except that hitting the per-root cap or failing the progress check leads to the escalation.

### Escalation

When a root needs a third nudge, or its second nudge would show no progress, the watcher sends one message to the bot that handed this bot the work: the sender run's bot for `bot_message`, the handing-off bot for a group `follow_up`. It names the stalled bot, the first line of the root message and the first unfinished step or the error kind. That bot decides what to do, for example re-plan or hand the work to someone else. When the user wrote to the stalled bot directly, there is no one to escalate to and the watcher stops quietly.

## The nudge

A fixed template per rule (and one for escalation), in `packages/core/src/runs/watcher-nudge.prompt.ts`. It contains only the rule's own words, the first unfinished step (the bot's own task-list text, cut to 120 characters), and the root's first line (cut to 120 characters). No shell output, error text or web content is quoted. Example for `unfinished_plan`:

> You stopped with steps left on "Fix the login redirect". Next step: "Run the auth tests". Continue from there, or tell your chief what blocks you.

### Delivery

- A thread message with role `system` and an `automated()` label (`messaging/automated-messages.prompt.ts`), as `routine-watch.ts` writes, so history never shows it as the bot's or the user's words.
- A new task and a queued run with trigger `watcher_nudge`, its source message being that system message, started with `wakeRun`.

### Authority

A nudge never carries the user's authority:

- The approval checker and the runtime treat it as an automated system message: never a user message, never a peer bot, never approval of anything.
- Computer access: `userComputerOwner` gives a `watcher_nudge` run the answer the stalled run got (re-evaluated with the stalled run's trigger and source role), never more.
- If the stalled run had read outside content (`isRunTaintedBeyondOwnComputer` on the stalled run), the nudge run starts marked as having read outside content, so computer calls ask the user as they would have in the stalled run.
- Approval cards raised in a `watcher_nudge` run expire like other unattended runs' cards (`approvalCardExpires`).

### Trigger behavior

`watcher_nudge` is added to `RUN_TRIGGERS`. Where code branches on trigger, it behaves like `follow_up` from a non-user source, with these explicit decisions: it is not owner-started (`isOwnerStartedRun` false); it keeps the conversation turn (`retainsConversationTurn` true); finishing it sends no push notification unless the bot messages the user; and its system message shows in the thread like other automated notes. The implementation plan lists every file that switches on trigger and records the decision for each.

## Storage

- `Run.rootMessageId` (nullable, indexed with `botId` and `threadId`).
- Table `watcher_nudges`: `id`, `spaceId`, `botId`, `rootMessageId`, `stalledRunId`, `rule`, `kind` (`nudge` or `escalation`), `progressKey` (completed-step count plus error kind and message hash), `createdAt`. A unique index on (`stalledRunId`, `kind`) means a retried job never sends twice for one run. The caps and the progress check read this table.

## Settings

- One env switch, `WATCHER_MODE`: `off` (default, so self-hosters opt in) or `on`.
- The time limits (10 and 15 minutes, 3 days) and caps are constants.

## Error handling

- A `watcher_check` job that throws is retried by the queue with its usual backoff. The unique index prevents doubles.
- A JSON column that fails its schema (a plan event, message blocks) skips that run, following the repository's `readJsonColumn` and `storedMessageBlocks` rules.

## Testing

- Unit tests in `packages/core` for each rule: it fires on a matching run and stays quiet when a step is missing or done, on a loop-guard stop, on a user-caused error kind, on a cancelled run, with a newer run, with a closed root, and with a waiting run.
- Unit tests for root assignment at run creation: an owner's message, a two-bot `bot_message` chain, a group hand-off, a helper, a nudge, and a routine (null).
- Unit tests for the caps, the progress check and the escalation target, including stopping quietly at the top.
- A real-Postgres test: a status change to `completed` adds the job, the job writes one row and queues one `watcher_nudge` run, and running it twice adds nothing.
- Tests that `userComputerOwner` and the outside-content mark for `watcher_nudge` match the stalled run.

## Rollout

`RunTriggerSchema` is a zod enum, so the previous release can't read a `watcher_nudge` run. For the user's single deployment, `rakazo stop` followed by `rakazo` with the new image avoids any overlap. Then set `WATCHER_MODE=on`. Keep a known-good image tag for rollback. In upstream terms, the trigger and column would ship one release before the switch is turned on.

## Review changes

Removed, because Rakazo already does it or it went against the goal: `handoff_died` (failed and cancelled hand-offs already report back; an expired card already wakes the run with a deny), `repeated_failure` (the tool-loop guard already handles it), `long_silence` (a status report; it also can't reach a hung run), steering-message nudges (read as the user), escalation to the user, the per-bot switch, env overrides for constants, and the 5-minute sweep (replaced by a database trigger).

Fixed: root tracing now stores the root at run creation, because a received bot message has role `user` and points at the receiving run. Rules now never resume cancelled work or work the user moved on from, never quote outside text, and give a nudge run no more computer access than the stalled run had.
