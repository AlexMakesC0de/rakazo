# Unstick watcher

Date: 2026-12-04. Branch: `custom`.

## Goal

Keep the user's work moving without the user stepping in. When a bot's work on something the user asked for stalls, the watcher sends that bot one short nudge so it continues. It does not report to the user, and it does not keep bots running when there is nothing useful to do.

Background: the "System 1 + System 2" idea (a cheap layer makes routine decisions, the main model does the real work). Here the cheap layer is plain code, and the watcher makes no model calls: the nudged bot's own model does the work.

## Non-goals

- No reports, digests or "bot was stuck" notices to the user.
- No trial or shadow mode. The watcher acts from the start, behind a switch (see Settings).
- No separate goal object. The goal is the user's original message (see "Root message").
- It never answers questions, approves cards, pays, or works around anything that waits for the user.

## How it runs

Checks are scheduled by the events that make them due, following the repository's rule that work starts at once and the queue is the durable backup:

- When a run ends `completed` or `failed`, the transaction that records it adds a Graphile job `watcher-check` (job key `watcher:<runId>`) with a run-at of 10 minutes later for `completed` and 15 minutes for `failed`. A newer run for the same bot and thread makes the job a no-op when it fires.
- When a run starts, the same job is added with a run-at of 45 minutes later for `long_silence`. When it fires and the run is still `running`, the check runs, and it re-arms itself for another 45 minutes.
- `repeated_failure` is checked in the run's own process right after each shell tool result. No job is needed.
- `handoff_died` is checked when the receiving run ends (the same `watcher-check` job) and when an approval card expires (in `expireApprovalCard`).

The existing job reconciler (`packages/adapters/src/runs/wakeups/job-reconciler.ts`) gets a slow safety net next to `reconcileStuckWork`: every 10 minutes it re-adds missing `watcher-check` jobs for runs that ended or started without one (for example after a crash). It does not run the rules itself.

## Root message

Every candidate run is traced back to the message that started the work:

- `user` or `follow_up` run whose source message has role `user`: that message is the root.
- `bot_message` or `follow_up` run whose source message was written by a bot: follow `Message.runId` to the sender's run and repeat, at most 5 hops.
- Background helpers: follow `delegatedFromRunId`, as `loadRunOrigin` does.
- Anything else (`routine`, `webhook`, `messaging`, `tickets`, `call_end`, `reaction`, a chain that leaves the space or owner, or one longer than 5 hops) has no root and is never nudged.

The root must be a message from the run's owner (`Run.userId`), in the same space, less than 3 days old. Work that the user brings up again gets a new root.

## Rules

A rule fires on a run (the "stalled run") and names the bot to nudge. The rules below are checked in this order and at most one fires per root per check.

| Rule | Fires when | Nudged bot | Nudge content |
|---|---|---|---|
| `unfinished_plan` | The bot's latest run on the root is `completed`, its last task list (`plan` block) has unticked steps, nothing for that bot and thread is `queued`, `leased`, `running` or waiting, and 10 minutes have passed since it finished. | Same bot | Resume at the first unticked step. |
| `repeated_failure` | Within one `running` or finished run, the last two shell calls (`shell`, `user_computer_shell`) ran the same command and both exited non-zero with the same last error line. | Same bot | Stop repeating; try a different fix or ask its chief. Quotes the error line. |
| `failed_no_retry` | The bot's latest run on the root is `failed` (not `cancelled`), nothing newer exists for that bot and thread, and 15 minutes have passed. | Same bot | Retry from where it stopped. Quotes `Run.error`. |
| `handoff_died` | A run started by another bot's hand-off (`bot_message`, or `follow_up` from a group hand-off) ended `failed` or `cancelled`, or its approval card expired, and the sending bot has not been told. | Sending bot | Its hand-off to the other bot died; re-send it or change the plan. |
| `long_silence` | A run has been `running` for 45 minutes with no message to the user and no bot message sent. | Same bot, delivered as a steering message to the live run | Send its chief (or the user, if it has no chief) a one-line progress update, then continue. |

Never fires on a run that is `waiting_input` or `waiting_takeover`, or that holds an open approval card, payment or purchase. Those wait for the user, and the existing stuck-work reminders already cover them.

## Stopping pointless runs

1. **Root required.** No root, no nudge.
2. **Done means done.** No nudge when the last task list is fully ticked, or the run's final reply has no task list and the run `completed` (it is treated as finished; only `failed_no_retry`, `handoff_died` and `long_silence` can apply).
3. **Progress check.** A second nudge for the same root needs a change since the first: another step ticked, a different error line, or a newer bot message. With no change, the watcher stops nudging that root and sends one escalation instead (below).
4. **Caps.** At most 2 nudges per root, plus one escalation. At most 3 nudges per bot per calendar day in the space's time zone.
5. **Hands off approvals.** See the last paragraph under Rules.

### Escalation

When a root runs out of nudges without progress, the watcher sends one message to the stalled bot's chief, meaning the bot that handed it the work (the next hop up the root chain). If the stalled bot is at the top of the chain (the user wrote to it directly), the escalation is a single push notification to the user instead. It says which bot, which request (the root message's first line) and the last error or unticked step. One escalation per root, ever.

## Writing the nudge

A rule produces structured evidence: rule, the bot's chief (if any), the root message's first line, the next unticked step or last error line, and how long ago it stalled. A fixed template per rule turns it into at most three sentences, kept in `watcher-nudge.prompt.ts` because the bot reads it. Evidence is quoted and marked as data. Example for `unfinished_plan`:

> Your work on "Fix the login redirect" stopped 12 minutes ago with steps left. Next unticked step: "Run the auth tests". Continue from there, or tell your chief what blocks you.

The watcher makes no model call. The nudged bot's own model reads the nudge, so a model-written text would add cost and a failure point without adding information.

## Delivering the nudge

- While the stalled run is still `running` (`long_silence`, and `repeated_failure` caught mid-run): a `SteeringMessage` on the live run, the same way a person's message during a run is delivered.
- Otherwise: a thread message with role `bot`, marked as automated and labelled "Rakazo watcher" in the chat, then a new task and a queued run with a new trigger, `watcher_nudge`, whose `sourceMessageId` is the nudge.

A `watcher_nudge` run keeps exactly the computer and tool access its root allows. `userComputerOwner` treats it like the stalled run: allowed when the root is the owner's own message, otherwise not. The approval checker treats the nudge text as coming from the system, not from a peer bot or the user. It never counts as the user's approval of anything.

## Storage

New table `watcher_nudges`: `id`, `spaceId`, `botId`, `rootMessageId`, `stalledRunId`, `rule`, `kind` (`nudge` or `escalation`), `progressKey` (hash of ticked steps, last error line and latest bot message id), `text`, `dedupeKey`, `createdAt`. `dedupeKey` is unique: `<stalledRunId>:<rule>:<n>`, where `n` counts that rule's earlier nudges for the run, so a retried job or a crash cannot send the same nudge twice, while `long_silence` can still fire again later on the same long run (within the caps). The caps and the progress check read this table.

## Settings

- `WATCHER_MODE` env: `off` or `on`, default `off`, so self-hosters opt in. The user's deployment sets `on`.
- Per bot: a "Let the watcher nudge this bot" switch, on by default, in the bot's Advanced settings on web (and so desktop) and mobile. Stored as a `Bot` column `watcherNudges Boolean @default(true)`. When it's off, the bot is never nudged and is skipped as an escalation target (the escalation goes one hop further up).
- Time limits (`10`, `15`, `45` minutes, `3` days) and caps are constants with env overrides in the range one minute to seven days, like `STUCK_WORK_*`.

## Error handling

- A `watcher-check` job that throws is retried by the queue with its usual backoff. The unique index prevents doubles.
- A root that can't be resolved (deleted message, archived group) is skipped.
- When the database is down, the queue and the reconciler's existing outage back-off apply.

## Testing

- Unit tests per rule in `packages/core`. Each fires on fixed run, plan and tool-history fixtures and stays quiet on near misses: a fully ticked list, a waiting run, a routine root, a different error line, an open approval.
- Unit tests for root tracing: user, a two-bot chain, a helper, a routine, a chain from another owner, more than 5 hops, older than 3 days.
- Unit tests for caps, the progress check and the escalation target.
- A real-Postgres test: a finished run adds its `watcher-check` job in the same transaction, running the job writes the right row and queues a `watcher_nudge` run, and running it twice writes nothing more.
- A test that `userComputerOwner` grants or denies `watcher_nudge` exactly as for the stalled run.
- A test per template that evidence containing instructions is quoted, not followed as text outside the quote.

## Rollout

Build on `custom`, rebuild `rakazo-app:custom`, and set `WATCHER_MODE=on`. For the first days, check the nudges in the chats by hand and tune the time limits if bots get pushed too early or too late. Keep a known-good image tag for rollback, as with earlier releases.
