# Show how bots work: switches for the clearer chat features

Status: approved direction, 2026-12-06. Branch `custom`. Builds on `2026-11-29-clearer-chat-design.md` and the task list in `2026-12-04-unstick-watcher-design.md`.

## Why

The fork changed how a chat looks so a person can follow a bot's work: each tool call is a row that opens to its command and output, bot replies are plain text, a turn that needs a decision ends with a recap and answer buttons, and a live task list shows what the bot is doing. Official Rakazo shows none of this. Some people want the plain chat. The owner chose to make every one of these features a switch, off by default, with one switch that turns them all on or off.

## What the person sees

Settings → General, each switch in the group it belongs to:

- **Preferences** (beside Appearance and Bot style): **Plain-text replies**.
- **Chat** (beside Show tool activity), in this order:
  - **Show how bots work**: the master switch. It is on only when all four features are on. Turning it on turns all four on; turning it off turns all four off.
  - **Step details**
  - **Next-step box**
  - **Live task list**

All four start off for every account, existing ones included. A person's choices are saved with their account, so they follow them to every device. The phone app never drew these features and keeps the official look whatever the switches say.

## What each switch changes

Each switch changes only what that person sees. What bots do is the same either way: their instructions are shared by everyone, so they cannot differ per viewer.

| Feature            | On                                                                                      | Off (the official look)                                                        |
| ------------------ | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Step details       | Each tool call is a row with its input summary that opens to the kept input and output. | Upstream's tool activity: the steps summary, with no per-call rows or details. |
| Plain-text replies | Bot replies without a bubble.                                                           | Bot replies in bubbles.                                                        |
| Next-step box      | The question card shows the bot's recap above the question.                             | The question card without the recap. The bot still writes it.                  |
| Live task list     | The task list box in the chat.                                                          | No task list box. The bot still saves its list; the watcher needs it.          |

Step details applies only where tool activity is shown at all: with Show tool activity off, no tool rows appear either way, as today. Show tool activity is saved per device and starts off, so turning **Show how bots work** on also turns Show tool activity on for that device; turning it off leaves Show tool activity as it is.

## Storage

The four choices are stored as Labs features (`packages/contracts/src/labs.ts`): `step_details`, `plain_replies`, `next_step_box`, `task_list`. Labs is the account's existing list of opt-in features (`users.labs`, a string list), synced to every client through the account read and saved through the existing Labs update. Adding values needs no migration, and a value an older release does not know is dropped by `parseLabs`, as today.

These four do not appear on the Settings → Labs page: they are shown only in General. The Labs page lists the features it already lists.

## Keeping upstream merges small

Where the fork rewrote an official component, the off path is upstream's component restored unchanged, and the fork's version moves to its own file; the caller picks one by the switch. Where the fork's change is a few lines (the bubble class, the recap block, the task list box), the switch wraps those lines. Upstream can then change its own files freely and our features stay in files it never touches.

## Testing

- `labs.ts`: the four new values parse, survive `withLab`, and an unknown value is still dropped.
- General settings (web): the master switch is on only when all four are; turning it on or off saves all four at once; each feature switch saves only itself; a failed save shows the existing error and rolls back.
- Chat rendering (web): for each feature, on renders the fork's look and off renders upstream's, using the existing component tests where they exist.
- The Labs page does not list the four.
- `pnpm check`, `pnpm checks`, the affected web tests. The web e2e suite is left to CI per AGENTS.md.

## Rollout

Build, test, deploy as before, with a rollback image first. After deploy every account, the owner's included, sees the official look until it turns Show how bots work on.
