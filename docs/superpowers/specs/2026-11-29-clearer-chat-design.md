# Clearer chat: see what a bot did, and answer it in one tap

Status: design approved in conversation, waiting for review of this written spec.
Date: 29 Nov 2026.

## Why

A bot's turn currently folds into one line ("Done, 9 tools") whose rows read "Run command x3". You cannot see which command ran, what it printed, or why it failed, so it is hard to trust what the bot did. Bot replies sit in bubbles next to busy tool rows, which makes long turns messy. And when a bot ends by asking you something, you type the answer by hand.

The reference is a coding-agent desktop app: every action is listed as it happens and can be opened to show its command and output, the assistant's replies are plain text on the page, and a turn that needs a decision ends with a small box holding a recap, one question and a few answer buttons. Longer work shows a task list that checks itself off as it goes.

## Scope

Round 1 (this spec):

1. Step details: every step is its own row, listed live, that opens to show its input and output.
2. Plain bot replies: bot text renders without a bubble. User messages keep theirs.
3. Next-step box: a bot that ends its turn with a decision for the user shows a recap, one question and answer buttons; tapping one sends that answer.
4. Task list: during multi-step work the bot keeps a short plan that shows as a box under its latest message, each step marked pending, in progress or done, with a "N subagents working" line under the step that has helpers running.

Round 2 (separate spec, later): the bot's reasoning, shown as an openable "Thinking" row in the same list. The runtime discards reasoning text today (`AgentRuntimeEvent` `thinking` carries only `active`), so this needs capture, storage and streaming changes and is kept apart so it cannot hold up round 1.

Out of scope: the mobile app (it has its own native screens; the web view on a phone and the desktop app both get the change, since the desktop app hosts the web UI).

## How the fork is run

- `main` mirrors upstream and is never committed to. Our work lives on the branch `custom`, as a small number of focused commits on top of `main`.
- Syncing: fetch upstream, fast-forward `main`, rebase `custom` on it, build, test, restart. Conflicts are expected to be rare because each change stays small and, where possible, in new files.
- The app image is built locally from `infra/compose/Dockerfile` and tagged as a local image. The deployment's compose override points the api, worker, web and supervisor services at it. No hosted CI builds it.
- The existing start-up patch that lets one bot hand computer work to another becomes a normal commit on `custom`, and the start-up patch is retired once the fork image runs.
- Moving from the prebuilt image (built 23 Nov) to the fork also brings in six days of upstream changes and their database migrations. Take a database backup before the first switch; migrations are forward-only.

## 1. Step details

What you see:

- Each step is one row: status mark, step name, and a one-line summary of its input (the command, the URL, the file path). Rows appear live as the bot works and stay listed after the turn ends, instead of folding into a count. The existing "+N earlier steps" trimming while live is removed.
- Clicking a row opens it to show the input and the output, in a monospace block. Rakazo already shortens what it keeps (about 1,000 characters per input string and per output, 8,000 per reply, keeping the start and end with a "characters not kept" marker), so the panel shows that kept text.
- A failed call shows a failure mark and "failed"; its output is the error.
- What the bot wrote between steps (the step `note`) stays as normal text between the rows, in order.

Where the data comes from:

- Finished replies already store each call's arguments and result beside the message (`toolHistory`, up to `TOOL_STEP_CALLS_KEPT` = 40 calls per reply), encrypted and never sent to clients. A new authorized read returns the kept calls of one message, step by step, and the web app loads it when a row is opened. Steps beyond the 40 kept calls show their name only, with "Details were not kept". The cap is not raised, because the same history is replayed into the bot's later turns and a bigger cap would make every later turn larger.
- Live steps: the `agent.tool.called` event carries only the tool name today. It gains a one-line input summary (the command, URL or path, at most 300 characters), passed through the run's secret redaction. Outputs appear once the reply, or a mid-turn message, is saved; live output previews are left out of round 1.

Who may see it:

- Only the person who started the run sees inputs and outputs, the same rule `withOwnToolHistory` already applies when a bot replays its own history. Others in a shared Space see the step names only. This applies to both the new read for finished replies and the live summaries, which the thread stream and snapshot strip for everyone else (today they send the same payload to every member).

## 2. Plain bot replies

- Bot text blocks render as plain text on the page background, full width, with the existing markdown rendering. The bot name and time stay above the turn.
- User messages keep their bubble.
- Cards (approvals, choices, charts and the like) keep their own card styling.

## 3. Next-step box

Built on the existing `ask_user` tool, which already shows a question with two to four tappable options, pauses the run, and resumes it with the chosen answer.

- `ask_user` gains an optional `recap`: two or three short sentences on what is now true and what is not done. The card draws it as the next-step box: recap in muted text, the question, then the options as buttons with the first one emphasised. Typing a reply still works.
- The model instruction for `ask_user` changes from "when you would end your reply asking the user to choose" to: at the end of a turn whose next move is the user's decision, call `ask_user` with a recap, one question and the two most likely answers (the tool allows two to four), recommended answer first; a turn that only reports ends without it.
- Tapping a button sends the label as the user's answer, exactly as `ask_user` options do today.

This is a prompt change. It stays general (no wording tuned to one bot) and adds nothing that varies per run to the cached prefix.

## 4. Task list

What you see:

- A box under the bot's latest message in the turn listing the plan's steps in order. Each step shows a mark: an empty dashed circle for pending, a spinning circle for the one in progress, a check for done. Done and pending steps are muted; the step in progress is in full text.
- When the bot has subagents running (the existing `subagent` blocks of this run with status `running`), the step in progress shows "N subagents working" under it.
- The box updates live as the bot advances. After the turn it stays in the transcript with the final marks, so you can see what was done and what was left.
- A short task (a question, one lookup) has no list.

How it works:

- A new built-in tool, `update_plan`, defined in `builtin-conversation.tool-definition.ts`. Input: either `items` (the whole plan, 1 to 12 steps of `{ content, status }`, status one of `pending`, `in_progress`, `completed`), or `advance: true` (completes the step in progress and starts the next pending one). It does not end the turn and returns a one-line confirmation.
- The run keeps one `plan` block on the reply it is writing: a new message block kind `{ kind: "plan", steps: [{ content, status }] }`, replaced on each call. It is stored with the reply like other blocks, so it shows after the turn too.
- Model instruction (prompt change, general and stable): for work that takes several steps, call `update_plan` with the whole plan at the start, `advance` as each step finishes, and finish with no step left in progress; skip it for short answers.
- Clients that do not know the `plan` kind (the mobile app until it is updated) skip it, as they do any unknown block.

## Testing

- Unit tests next to the existing ones for: the new read (owner sees calls, another member does not, missing history shows names only), live previews being redacted and capped, and `ask_user` accepting and passing `recap`.
- Web component tests for: rows staying listed after the turn, opening a row, plain bot text, and the next-step box layout.
- Unit tests for `update_plan`: a whole plan replaces the block, `advance` moves the marks, more than one step in progress is rejected; a web test for the box's marks and the subagent line.
- A manual check in the running app on the Mac: a real bot turn that runs commands on a paired computer, opened row by row, then a turn that ends with the next-step box, answered by tapping.

## Risks

- Output can contain private content (email text, file contents). The owner-only rule and the secret redaction above are what keep it to the right person; both get tests.
- Upstream changes daily. If a rebase conflicts in the chat files, the fork keeps running its last good image until the conflict is resolved.
