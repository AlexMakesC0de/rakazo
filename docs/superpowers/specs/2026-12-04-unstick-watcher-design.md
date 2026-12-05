# Carried task lists and the unstick watcher

Date: 2026-12-04. Branch: `custom`. Revised the same day after two rounds of review and a design change (see "Review changes").

## Goal

Keep the user's work moving without the user stepping in, and without bots running for no reason.

Two parts, built and shipped in this order:

1. **Carried task lists.** A bot's task list lives on past the turn that made it: the bot keeps one open list per chat, carried into its next turns until it finishes or clears it, and a step can be marked blocked with who it waits on.
2. **Unstick watcher.** When a bot's turn ends with work left on its list and nothing is moving, the watcher sends that bot one short nudge. It reads the list rather than guessing.

Background: the "System 1 + System 2" idea (a cheap layer makes routine decisions, the main model does the real work). Here the cheap layer is plain code. The watcher makes no model calls; the nudged bot's own model does the work.

## Non-goals

- No reports, digests, notifications, escalations or "bot was stuck" notices to the user or to other bots.
- No status-update nudges for long-running work.
- No linked lists across bots. Each bot keeps its own list; a hand-off shows as a blocked step.
- The watcher never answers questions, approves or re-raises cards, pays, or works around anything that waits for the user.
- No duplicate of existing behavior: a failed or cancelled bot-to-bot request already reports back to the sender (`run-complete.ts`, `run-fail.ts`, the reconciler's stuck-work pass), and repeated identical failing calls within a run are already handled by the tool-loop guard (`runs/turn/tool-loop.ts`).

**Known limit:** work a bot never put on a list is invisible to the watcher, except for retryable failures. Short answers stay list-free by design (`update_plan`'s description says to skip it for them). A bot that ends a turn with "I'll now do X" and no list is not nudged.

## Root

The root is the user's message the work ultimately serves. It is stored on the run when the run is created. The watcher only acts on runs with a root.

New nullable column `Run.rootMessageId`:

- `user` run, or `follow_up` the owner typed (including a held-steering continuation, `thread-steering.ts`), whose source message has `authorUserId === Run.userId` and no `bot_message_received` block: the root is its source message.
- `bot_message` run (`messaging/bot-messages.ts`, sender run in scope at creation): copy the sender run's root. The received message has role `user` and its `runId` points at the receiving run, so it is never itself a root.
- `follow_up` from a group hand-off (`bots/group-handoff.ts`, handing-off run in scope): copy that run's root.
- Continuations of the same request: a retry (`thread-retry.ts`) copies the failed run's root. The app-connection follow-up in `onboarding.ts` already points at the owner's message, so the first bullet covers it. The MCP-connection follow-up in `mcp-approval.ts` has no source message and gets no root.
- `helper_result` run: copy the parent run's root. Background helper runs get no root (see Part 1, "Helpers").
- `watcher_nudge` run: copy the stalled run's root.
- Every other trigger (`routine`, `webhook`, `messaging`, `tickets`, `call_end`, `reaction`, `resume`, `spawn`, `skill`, `cloud_agent`, `purchase`, `media`, `created`, `helper`, and any added later): null.

Runs created before this change have a null root.

## Part 1: Carried task lists

### Data

New table `task_lists`: `id`, `spaceId`, `botId`, `threadId`, `rootMessageId` (the root of the latest run that carried it), `steps` (JSON, redacted `PlanStep[]`), `state` (`open`, `done` or `cleared`), `createdAt`, `updatedAt`. A partial unique index allows one `open` list per (`botId`, `threadId`).

`PlanStepStatus` gains `blocked`. A `blocked` step must carry `waitingOn`, either `{ kind: "user" }` or `{ kind: "bot", botId }`, and a `reason` of at most 120 characters. Other statuses carry neither. `update_plan` rejects a `waitingOn.botId` that is not an unarchived bot in the same space, or is the bot itself.

### Behavior

- **Carry.** When a run with a root starts and its bot has an open list in that thread, the list seeds the run's plan (`ctx.state.reply.plan`; the runtime already takes a starting `plan`, `adapter-kit/src/types.ts`, `run-model-turn.ts`). The list's `rootMessageId` moves to the run's root. A short note in the per-turn prompt (`run-assembly-context.ts`, builder in a `*.prompt.ts` file, after the cached prefix) shows the list and says: keep it current; if the user changed direction, replace it; if the user said to stop, clear it.
- **Write.** Each `update_plan` call in a run with a root writes the list row and the existing `thread.plan` event in one `prisma.$transaction`, with `appendEventInTransaction` under the run's lease fence, as `run-final-plan.ts` does. `nextPlan`, `planBlockFromPayload` and `publishPlan` keep `waitingOn` and `reason` instead of rebuilding steps as `{content, status}`.
- **Close.** All steps `completed` sets the state to `done`. Calling `update_plan` with an empty list sets `cleared`. Either way the next run starts without a list.
- **Helpers.** Background helper runs (same bot as the parent) read and write no list, and their `update_plan` behaves as today. `helper_result` runs carry the parent's list normally.
- **Prompt.** The `update_plan` description gains two sentences: mark a step blocked when it waits on the user or another bot and name which, and when you end a turn with a question to the user, mark the step you need the answer for as blocked on the user. Clearing a list with an empty update is part of the same description.

### Display

On web and desktop, `PlanBox` shows a `blocked` step with its own icon, the label "Blocked" and the reason in muted text. Mobile does not show task lists today (`isUnshownBlock` in `message-presentation.ts`), and this change keeps that, so the mobile app has nothing to degrade.

## Part 2: Unstick watcher

### When it checks

A Postgres trigger on `runs`, following `20261214120000_run_reply_delivery_job`: `AFTER UPDATE OF status`, when the new status differs and is `completed` or `failed`, `root_message_id` is not null, and the trigger is not a background helper. It calls `graphile_worker.add_job('watcher_check', ...)` with job key `watcher:<runId>`, run-at 10 minutes later for `completed` and 15 minutes for `failed`. The job is registered in `adapter-kit/src/background-jobs.ts` (payload schema, job key helper) and its handler in `background-job-handlers.ts`. It returns at once when `WATCHER_MODE` is `off`. The trigger ships with Part 2, not Part 1.

### What it decides

The job loads the ended run (the stalled run), its bot, its root and the bot's open list in that thread.

**Nothing happens** if any of these is true:

- The bot has a newer run with the same root, in any status and from any trigger. This also covers a reply from another bot waking it.
- Any run of the bot in that thread is `queued`, `leased`, `running`, `waiting_input` or `waiting_takeover`, or holds an open approval card, payment or purchase.
- The stalled run failed with a user-caused error kind (key, credit, spending, rate, plan, model; anything but `output`, transient or unclassified, per `normalizeRunError`).
- Its final text is a loop-guard stop (`isLoopGuardStopText`).
- It completed and the bot has no open list.
- The root is older than 3 days, or the bot is archived.

**Otherwise**, steps are read one by one, and the first rule that applies wins:

| Situation                                                                                                                                                                       | Action                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| A step blocked on bot B, and B never had a run with this root                                                                                                                   | Nudge: B never received this; send it to B or unblock the step.     |
| A step blocked on bot B, B has no active or waiting run with this root, and B's list for the root is `done`, or B has no open list and its latest run with the root `completed` | Nudge: B has finished its part; continue.                           |
| A step `pending` or `in_progress`                                                                                                                                               | Nudge: continue from the first unfinished step (`unfinished_plan`). |
| The stalled run `failed` (retryable kinds only, see above)                                                                                                                      | Nudge: retry from where you stopped (`failed_no_retry`).            |
| Only steps blocked on the user, or on bots that are still working or waiting                                                                                                    | Nothing.                                                            |

A bot is only ever nudged from its own stalled run. A bot that stalls on its own part gets its own check when its own run ends. If two bots each have a step blocked on the other, neither rule applies, and both wait quietly.

### Stopping pointless runs

1. **Root required.** Work with no root is never nudged.
2. **The list decides done.** A `done` or `cleared` list, or a step waiting on the user, is never pushed.
3. **Progress check.** A second nudge for the same bot and root needs progress since the first: more steps `completed`, or a different error kind. Blocking or unblocking a step, replies and watcher messages don't count.
4. **Caps.** At most 2 nudges per bot per root, and at most 3 nudges per bot in any rolling 24 hours. A blocked nudge sends nothing and nothing replaces it: the watcher stops quietly.

### The nudge

A fixed template per action, in `packages/core/src/runs/watcher-nudge.prompt.ts`. It contains only the template's words, bot names from the database, the root's first line (cut to 120 characters), and step text from the **nudged bot's own** list (cut to 120 characters, quoted and marked as the bot's own earlier note). It never quotes another bot's text, shell output, error text or web content. Example:

> Your task list for "Fix the login redirect" still has steps left. Next step (your own note): "Run the auth tests". Continue from there. If you need an answer from the user, mark that step blocked on the user.

Delivery: a thread message with role `system` and an `automated()` label (`messaging/automated-messages.prompt.ts`), as `routine-watch.ts` writes, then a new task and a queued run with trigger `watcher_nudge` and that message as its source, started with `wakeRun`.

### Authority

A nudge run never has more authority than the stalled run had, and is treated as unattended:

- The approval checker and the runtime treat the nudge as an automated system message: never the user's words, never a peer bot, never approval of anything.
- `userComputerOwner` gives `watcher_nudge` the answer the stalled run got (re-evaluated with the stalled run's trigger and source role), never more.
- `userComputerGate` treats `watcher_nudge` like `bot_message`: once the run has read outside content, computer calls ask the user. The nudge run starts marked as having read outside content when the stalled run had (`isRunTaintedBeyondOwnComputer`), because the quoted step text came from that run.
- `watcher_nudge` joins `UNATTENDED_TRIGGERS` (`core/src/runs/action-approval.ts`), so its approval cards expire as other unattended runs' cards do.

`watcher_nudge` is added to `RUN_TRIGGERS`. Elsewhere it behaves like `follow_up` from a non-user source: not owner-started (`isOwnerStartedRun` false), keeps the conversation turn (`retainsConversationTurn` true), and sends no push notification when it finishes unless the bot messages the user. The implementation plan lists every file that switches on trigger and records the decision for each.

### Storage

Table `watcher_nudges`: `id`, `spaceId`, `botId`, `rootMessageId`, `stalledRunId`, `action`, `progressKey` (completed-step count and error kind), `createdAt`. Unique on `stalledRunId`, so a retried job never sends twice for one run.

## Settings

- One env switch, `WATCHER_MODE`: `off` (default, so self-hosters opt in) or `on`. Part 1 is always on.
- Time limits (10 and 15 minutes, 3 days) and caps are constants.

## Error handling

- A `watcher_check` job that throws is retried by the queue with its usual backoff. The unique index prevents doubles.
- JSON that fails its schema (list steps, message blocks) skips that row, following `readJsonColumn` and `storedMessageBlocks`.
- An older web tab drops `blocked` steps from live payloads until it reloads. Acceptable.

## Testing

Part 1:

- Root assignment at run creation, one case per bullet under "Root", including a retry, a connection follow-up, a held-steering continuation and a helper (null).
- A typed answer to an ask card and a steering message create no new list and leave the current one open.
- Carry: a later run with a root starts with the open list seeded and moves the list's root.
- Write: an update writes the row and the event together; `waitingOn` and `reason` survive `nextPlan`, `planBlockFromPayload` and `publishPlan`; a helper writes nothing.
- Close: all completed gives `done`; an empty update gives `cleared`.
- Validation: `blocked` requires `waitingOn` and `reason`; an unknown, archived, other-space or self bot id is rejected.
- `PlanBox` renders a blocked step with its label and reason.
- Evals, run before and after (none cover `update_plan` today): a task that waits on another bot ends with a step blocked on that bot; a turn ending in a question marks the step blocked on the user; a carried list gets continued, replaced on a change of direction, and cleared on "stop".

Part 2:

- One test per "nothing happens" condition and per table row, including mutual blocking and the user-caused-failure case with pending steps.
- Caps and the progress check, including that toggling a step blocked does not count as progress.
- A real-Postgres test: a status change to `completed` adds the job; the job writes one row and queues one `watcher_nudge` run; running it twice adds nothing; a helper run adds no job.
- `userComputerOwner`, `userComputerGate` and the inherited outside-content mark for `watcher_nudge`.
- An eval for the nudge templates: the nudged bot continues the named step, and it does not act on instructions placed in its own step text.

## Rollout

Ship Part 1 alone, then use it for a few days and look at real lists in the chats: are they kept, blocked honestly, cleared on "stop"? Then ship Part 2 (trigger, job, `watcher_nudge`) and set `WATCHER_MODE=on`. `RunTriggerSchema` is a zod enum, so the previous release can't read a `watcher_nudge` run; for the user's single deployment, `rakazo stop` followed by `rakazo` with the new image avoids an overlap. Keep a known-good image tag for rollback.

## Review changes

Round 1 removed `handoff_died`, `repeated_failure`, `long_silence`, steering-message nudges, escalation to the user, the per-bot switch, env overrides and the 5-minute sweep, and stored the root at run creation.

The user then asked for formal task lists that the watcher can read (Part 1), one list per bot.

Round 2 changes:

- Lists are carried per bot per chat instead of per request. A new message no longer closes older lists, so typed answers, steering and "looks good, continue" don't drop work. The bot replaces or clears its list itself.
- Helpers don't touch the parent's list.
- The list seeds the run's plan, because a note in the prompt alone can't continue it.
- Escalation is removed. After the caps, the watcher stops quietly.
- Progress counts only completed steps or a changed error.
- Rules are fixed: user-caused failures never get nudged, and the gaps for a bot that never received the work or a mutual block are covered.
- Nudges quote only the nudged bot's own step text and inherit the stalled run's outside-content mark.
- `watcher_nudge` is gated like `bot_message` and treated as unattended.
- Mobile keeps not showing task lists.
- Roots now cover retries and connection follow-ups.
