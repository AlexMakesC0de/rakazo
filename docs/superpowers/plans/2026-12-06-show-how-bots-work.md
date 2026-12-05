# Show how bots work Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put the fork's four clearer-chat features (step details, plain-text replies, next-step box, live task list) behind per-account switches, off by default, with a master switch "Show how bots work".

**Architecture:** The choices are Labs features stored in `users.labs` and read on web with `useLab(...)`. They are hidden from the Labs page (server leaves them out of `labsAvailable`) and shown in Settings → General. Each feature's off path is upstream's look: where the fork rewrote an upstream component, upstream's file is restored unchanged from `upstream/main` and the fork's version lives in its own file; where the fork changed a few lines, a switch wraps those lines.

**Tech Stack:** TypeScript, React (web), zod contracts, vitest. Spec: `docs/superpowers/specs/2026-12-06-show-how-bots-work-design.md`.

---

## Ground rules for every task

- Repo `~/Developer/rakazo-src`, branch `custom`. Commit after each task with only the project author (no AI trailers, no Co-Authored-By).
- Run tests with `npx vitest run --root . <files>` from the repo root (bare vitest in a package gives false failures).
- Before committing: `pnpm exec biome check --write <changed files>`, then the package check (`cd apps/web && pnpm -s check`, or `pnpm -s check` at the root for contracts/api changes) and `pnpm -s checks`.
- Read Labs on web only through `useLab("<feature>")` from `apps/web/src/lib/use-lab.ts` (a ratchet forbids `hasLab(`/`getLabs()` in web code).
- Use `git show upstream/main:<path>` to get upstream's version of a file. `upstream/main` is already fetched and merged into `custom`.
- Never print secrets; no personal paths or emails in code or commits.

## File map

| File                                                                                             | Change                                                                |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `packages/contracts/src/labs.ts`                                                                 | Add the four features and `CHAT_DETAIL_LABS`, `isChatDetailLab`       |
| `packages/contracts/src/labs.test.ts` (new or existing)                                          | Parse, `withLab`, unknown value dropped                               |
| `apps/api/src/routes/shared.ts`                                                                  | `labsAvailable` leaves the chat-detail features out                   |
| `apps/web/src/pages/settings/LabsSettingsPanel.tsx`, `apps/mobile/app/(settings)/labs.tsx`       | Copy maps typed by Labs-page features only                            |
| `apps/web/src/pages/settings/AccountSettingsOverlay.tsx` (+ test)                                | Master + three switches in Chat, Plain-text replies in Preferences    |
| `apps/web/src/pages/settings/SettingsOverlay.tsx`, `apps/web/src/pages/shell/shell-overlays.tsx` | Pass `labs` and `onLabsChange` to `GeneralSettingsPanels`             |
| `apps/web/src/components/messages/ToolActivityDisclosure.tsx` (+ test)                           | Restored to upstream's version                                        |
| `apps/web/src/components/messages/StepDetailsDisclosure.tsx` (+ test, new)                       | The fork's step rows with details (moved from ToolActivityDisclosure) |
| `apps/web/src/pages/shell/chat/message-view.tsx` (+ test)                                        | Pick the step component, bubble look, task list box by switch         |
| `apps/web/src/pages/shell/chat/transcript.tsx` (+ test)                                          | Bot row width by switch                                               |
| `apps/web/src/components/messages/AskCard.tsx` (+ test)                                          | Recap and answer buttons only with the switch                         |

---

### Task 1: Labs values and their visibility

**Files:**

- Modify: `packages/contracts/src/labs.ts`
- Test: `packages/contracts/src/labs.test.ts` (create if missing; check `ls packages/contracts/src/labs*`)
- Modify: `apps/api/src/routes/shared.ts:67`
- Modify: `apps/web/src/pages/settings/LabsSettingsPanel.tsx`, `apps/mobile/app/(settings)/labs.tsx`
- Test: `apps/web/src/pages/settings/LabsSettingsPanel.test.tsx`, any api test asserting `labsAvailable` (grep `labsAvailable` in `apps/api/src/**/*.test.ts`)

- [ ] **Step 1: Write failing tests** in `labs.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { CHAT_DETAIL_LABS, isChatDetailLab, parseLabs, withLab } from "./labs.js";

describe("chat detail labs", () => {
  it("parses the four switches and drops unknown values", () => {
    expect(
      parseLabs(["task_list", "step_details", "nope", "plain_replies", "next_step_box"]),
    ).toEqual(["step_details", "plain_replies", "next_step_box", "task_list"]);
  });

  it("turns one on or off and keeps the rest", () => {
    expect(withLab(["board", "task_list"], "step_details", true)).toEqual([
      "board",
      "step_details",
      "task_list",
    ]);
    expect(withLab(["board", "task_list"], "task_list", false)).toEqual(["board"]);
  });

  it("names exactly the four chat switches", () => {
    expect(CHAT_DETAIL_LABS).toEqual([
      "step_details",
      "plain_replies",
      "next_step_box",
      "task_list",
    ]);
    expect(isChatDetailLab("board")).toBe(false);
    expect(isChatDetailLab("plain_replies")).toBe(true);
  });
});
```

- [ ] **Step 2: Run** `npx vitest run --root . packages/contracts/src/labs.test.ts`, expect FAIL (exports missing).

- [ ] **Step 3: Implement** in `labs.ts`:

```ts
/**
 * How a chat shows a bot's work, beyond the official look: each tool call with its details, replies
 * without a bubble, a recap above a closing question, and the live task list. Set in Settings →
 * General, not on the Labs page.
 */
export const CHAT_DETAIL_LABS = ["step_details", "plain_replies", "next_step_box", "task_list"] as const;
export type ChatDetailLab = (typeof CHAT_DETAIL_LABS)[number];

/** Finished features each account opts into from Settings, so they stay out of everyone's way. */
export const LAB_FEATURES = ["board", "brief_updates", ...CHAT_DETAIL_LABS] as const;
...
/** Features the Labs page lists. */
export type LabsPageFeature = Exclude<LabFeature, ChatDetailLab>;

export function isChatDetailLab(feature: LabFeature): feature is ChatDetailLab {
  return (CHAT_DETAIL_LABS as readonly string[]).includes(feature);
}
```

- [ ] **Step 4:** In `apps/api/src/routes/shared.ts`, `labsAvailable: LAB_FEATURES.filter((feature) => !deploymentLabs.includes(feature) && !isChatDetailLab(feature))`. Add a comment: `// The chat-detail switches live in General settings, not on the Labs page.`

- [ ] **Step 5:** In both Labs pages, type the copy map `Record<LabsPageFeature, ...>` and render `available.filter((feature): feature is LabsPageFeature => !isChatDetailLab(feature))`, so an older server that still lists them never reaches a missing copy entry. Add a web test in `LabsSettingsPanel.test.tsx`: given `available={["board", "step_details"]}` only the board row renders (`lab-step_details-toggle` absent).

- [ ] **Step 6:** Run the tests above plus `npx vitest run --root . apps/api/src/routes` filtered to files mentioning `labsAvailable`; update any expectation that listed every feature. Run `pnpm -s check` (root). Commit: `Add chat detail switches as Labs values`.

### Task 2: Settings → General switches

**Files:**

- Modify: `apps/web/src/pages/settings/AccountSettingsOverlay.tsx` (`SettingsGeneralProps`, `GeneralSettingsPanels`, the Preferences and Chat groups at lines ~314–469)
- Modify: `apps/web/src/pages/settings/SettingsOverlay.tsx` (pass `labs`, `onLabsChange` to `GeneralSettingsPanels`; both props already exist on `SettingsOverlay`)
- Test: `apps/web/src/pages/settings/AccountSettingsOverlay.test.tsx`

Behaviour (spec "What the person sees"):

- Preferences group, after Bot style: `SettingsSwitchRow` label "Plain-text replies", description "Bot replies without a bubble", testid `plain-replies-toggle`.
- Chat group, directly after "Show tool activity", in this order:
  - "Show how bots work", description "Each step with its command and output, a recap before a question, and the live task list", testid `show-how-bots-work-toggle`. Checked only when all four chat-detail labs are on. Turning it on saves all four on and calls `toolActivityPreference.set(true)`; turning it off saves all four off and leaves tool activity as it is.
  - "Step details" (`step-details-toggle`), "Next-step box" (`next-step-box-toggle`), "Live task list" (`task-list-toggle`), each indented under the master with `className="ps-6"` only if `SettingsSwitchRow` accepts `className`; otherwise plain rows. Each saves only itself.
- All saves go through one `useSave({ save: (next: LabFeature[], client) => onLabsChange(next, client), failed: t\`Couldn't update chat settings\` })`, rows disabled while `save.pending`. `onLabsChange`already rolls back and rejects on failure (see`shell-overlays.tsx`).
- New props on `SettingsGeneralProps`: `labs?: readonly LabFeature[]` (default `[]`) and `onLabsChange?: (labs: LabFeature[], client: RpcClient) => Promise<void>`. Without `onLabsChange` the five rows are not rendered.
- Helper (in the same file or `apps/web/src/lib/chat/chat-detail-labs.ts`): `withChatDetailLabs(labs, enabled)` returning `CHAT_DETAIL_LABS.reduce((next, feature) => withLab(next, feature, enabled), [...labs])`.

- [ ] **Step 1: Failing tests** in `AccountSettingsOverlay.test.tsx` (follow the file's existing render helper): (a) master unchecked with three of four on, checked with all four; (b) clicking master calls `onLabsChange` once with all four added and sets `localStorage["rakazo.showToolActivity"]` to `"on"`; (c) clicking master off removes all four and leaves the tool activity key unchanged; (d) clicking "Live task list" calls `onLabsChange` with only `task_list` toggled; (e) a rejected `onLabsChange` shows the existing failure toast text "Couldn't update chat settings" (assert the way other `useSave` failures are asserted in that file); (f) Plain-text replies sits in the Preferences group.
- [ ] **Step 2:** Run, expect FAIL.
- [ ] **Step 3:** Implement as above; wire `labs={labs}` and `onLabsChange={onLabsChange}` into `<GeneralSettingsPanels>` in `SettingsOverlay.tsx`.
- [ ] **Step 4:** Run tests, `cd apps/web && pnpm -s check`, `pnpm -s checks`. Commit: `Add Show how bots work switches to General settings`.

### Task 3: Step details as its own component

**Files:**

- Restore: `apps/web/src/components/messages/ToolActivityDisclosure.tsx` and `ToolActivityDisclosure.test.tsx` from `upstream/main` (`git show upstream/main:<path> > <path>`)
- Create: `apps/web/src/components/messages/StepDetailsDisclosure.tsx` and `StepDetailsDisclosure.test.tsx` from the current (`custom`) versions of the two files above, renamed where needed
- Modify: `apps/web/src/pages/shell/chat/message-view.tsx`
- Keep: `ToolCallDetails.tsx`, `apps/web/src/pages/shell/chat/use-step-details.ts` (used only by the step-details path)

Steps:

- [ ] **Step 1:** `git show HEAD:apps/web/src/components/messages/ToolActivityDisclosure.tsx > apps/web/src/components/messages/StepDetailsDisclosure.tsx`, same for the test (`StepDetailsDisclosure.test.tsx`), fix the test's import path. The new file keeps the fork's exports under their names; in the new file, import shared helpers it needs from upstream's restored `ToolActivityDisclosure.tsx` rather than duplicating them, when upstream exports them unchanged (compare with `git diff upstream/main HEAD -- apps/web/src/components/messages/ToolActivityDisclosure.tsx`). Remove from the new file whatever is identical to and importable from upstream's.
- [ ] **Step 2:** Restore upstream's two files. Run both test files; both pass.
- [ ] **Step 3:** In `message-view.tsx`: `const stepDetailsOn = useLab("step_details");`. Import upstream's and the fork's components under distinct names (e.g. `import * as Official from ".../ToolActivityDisclosure"` and `import * as Detailed from ".../StepDetailsDisclosure"`, or named aliases). Where the message renders `ToolActivityDisclosure`, `StandaloneToolActivity`, `ToolOnlyNarration` and `ToolSteps`, use the fork's (with `details`/`detailsFor`) when `stepDetailsOn`, else upstream's with upstream's props exactly as in `git show upstream/main:apps/web/src/pages/shell/chat/message-view.tsx` (including `limit={isLive ? LIVE_TOOL_STEP_WINDOW : undefined}`). The `useStepDetails` fetch's `enabled` argument gains `stepDetailsOn &&`.
- [ ] **Step 4:** Tests in `message-view.test.tsx`: with the lab off, a saved bot reply with a steps block renders no per-call rows and never calls `threads.stepDetails`; with it on, the existing step-details tests pass. Set the lab in tests with `setLabs([...])` from `apps/web/src/lib/bootstrap.ts` (reset to `[]` in `afterEach`). Existing fork tests that assume the feature on must set the lab.
- [ ] **Step 5:** Run `npx vitest run --root . apps/web/src/components/messages apps/web/src/pages/shell/chat`, `cd apps/web && pnpm -s check`, `pnpm -s checks`. Commit: `Show step details only with its switch`.

### Task 4: Plain-text replies and the task list box

**Files:** `apps/web/src/pages/shell/chat/message-view.tsx`, `transcript.tsx`, and their tests.

Upstream's look (`git show upstream/main:<file>`): bot text bubbles use `className="max-w-full rounded-2xl bg-muted px-4 py-2.5 text-body-lg text-foreground"` (three places in message-view, plus the narration bubble with `space-y-2.5 rounded-2xl bg-muted px-4 py-2.5`); `bubbleFrameWidth("bot")` returns `"max-w-[min(88%,calc(100%_-_8rem),39rem)] [@media(hover:none)]:max-w-[min(88%,39rem)]"`; the transcript row width does not include `|| message.role === "bot"`.

- [ ] **Step 1: Failing tests:** message-view: with `plain_replies` off, a bot text reply's `message-bot-bubble` has `bg-muted`; on, it does not. transcript: `bubbleFrameWidth("bot", false)` is upstream's string and `bubbleFrameWidth("bot", true)` the fork's; the user value ignores the flag. With `task_list` off, a message whose only block is a plan renders nothing and a reply with a plan block renders no `PlanBox` (find its testid in `PlanBox.tsx`); on, both render as today.
- [ ] **Step 2:** Implement: `const plainReplies = useLab("plain_replies")` in message-view; a `botBubbleClass(plainReplies)` helper with the two class strings, used in all bot bubble spots; `bubbleFrameWidth(role, plainReplies = false)`; in transcript read the lab once in the `Transcript` component and pass it to `bubbleFrameWidth` and to the `message.role === "bot"` width condition. `const taskListOn = useLab("task_list")`; `planBox` is `null` when off, and a plan-only message (`planOnly`) returns `null` when off. Every other caller of `bubbleFrameWidth` (grep) keeps working with the default.
- [ ] **Step 3:** Run tests, `cd apps/web && pnpm -s check`, `pnpm -s checks`. Commit: `Show plain replies and the task list only with their switches`.

### Task 5: Next-step box

**Files:** `apps/web/src/components/messages/AskCard.tsx`, `AskCard.test.tsx`.

- [ ] **Step 1: Failing test:** with `next_step_box` off, an option question whose block has `recap` renders no recap paragraph, no `next-step-card` testid, and upstream's option rows (`question-card`); existing next-step tests set the lab on.
- [ ] **Step 2:** Implement: `const nextStepBox = useLab("next_step_box");` and `const nextStep = optionQuestion && nextStepBox && Boolean(block.recap);`. Nothing else changes: every next-step branch already keys off `nextStep`.
- [ ] **Step 3:** Run `npx vitest run --root . apps/web/src/components/messages/AskCard.test.tsx`, `cd apps/web && pnpm -s check`. Commit: `Show the next-step box only with its switch`.

### Task 6: Whole-branch verification

- [ ] `pnpm -s check`, `pnpm -s checks`, `pnpm -s lint` at the root.
- [ ] `npx vitest run --root . apps/web packages/contracts apps/api/src/routes`.
- [ ] Mobile: `cd apps/mobile && pnpm -s check`.
