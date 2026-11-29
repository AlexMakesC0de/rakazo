# Clearer Chat Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a bot's work readable in the web chat: every step listed and openable to its input and output, bot replies without bubbles, a next-step box (recap, question, answer buttons) and a live task list.

**Architecture:** Step inputs and outputs are already kept per reply in the encrypted `messages.toolHistory` column; a new owner-only read exposes them, and live `agent.tool.called` events gain a one-line input summary that the stream strips for anyone but the run's owner. The next-step box extends the existing `ask_user` tool with a `recap`. The task list is a new `update_plan` built-in that emits a `thread.plan` event, shown live as its own row and saved as a `plan` block on the final reply.

**Tech Stack:** TypeScript, pnpm 12, Node 24, vitest, oRPC, Prisma, React, Tailwind, Lingui, Base UI (shadcn), Docker.

Spec: `docs/superpowers/specs/2026-11-29-clearer-chat-design.md`.

---

## Ground rules for every task

- Work on branch `custom`. Run commands from the repo root.
- Single test file: `pnpm vitest run <path>`. Package typecheck: `pnpm --filter <package> check` (packages: `@rakazo/core`, `@rakazo/contracts`, `@rakazo/adapters`, `@rakazo/api`, `@rakazo/web`).
- Format touched files before committing: `pnpm exec biome check --write <files>`.
- UI strings go through Lingui (`Trans`, `t`); never edit `messages.po`.
- No em dashes in copy. No personal paths, hostnames or emails in code, tests or commit messages (the repo is public).
- Commit messages: one plain sentence, author only, no trailers.
- Before each commit: `git diff --cached --stat` to confirm only the task's files are staged.

## File map

| Area                   | Files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bot hand-off rule      | `packages/adapters/src/runs/tools/run-tools-user-computer.ts`, `packages/adapters/src/runs/assembly/run-context.ts`                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Input summary (shared) | create `packages/core/src/messages/tool-call-summary.ts` (+ test), export from `packages/core/src/index.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Live summaries         | `packages/adapters/src/runs/turn/run-turn-tools.ts`, `packages/core/src/threads/thread-snapshot-events.ts`, `packages/core/src/messages/events.ts`, `packages/contracts/src/threads/message-blocks.ts`                                                                                                                                                                                                                                                                                                                                        |
| Owner-only filtering   | create `apps/api/src/threads/tool-summary-privacy.ts` (+ test), `apps/api/src/routes/threads.ts`, `apps/api/src/threads/thread-snapshot.ts`                                                                                                                                                                                                                                                                                                                                                                                                   |
| Step details read      | `packages/contracts/src/threads/threads-rpc.ts`, create `apps/api/src/threads/step-details.ts` (+ test), `apps/api/src/routes/threads.ts`                                                                                                                                                                                                                                                                                                                                                                                                     |
| Step rows UI           | `apps/web/src/components/messages/ToolActivityDisclosure.tsx` (+ test), create `apps/web/src/components/messages/ToolCallDetails.tsx` (+ test), `apps/web/src/pages/shell/chat/message-view.tsx`                                                                                                                                                                                                                                                                                                                                              |
| Plain bot replies      | `apps/web/src/pages/shell/chat/message-view.tsx` (+ test)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Next-step box          | `packages/adapters/src/tools/builtin-conversation.tool-definition.ts`, `packages/adapters/src/runtime/pi/tools/pi-runtime-tool-parameters.ts`, `packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts`, `packages/adapter-kit/src/types.ts`, `packages/adapters/src/runs/turn/run-turn-pause.ts`, `packages/contracts/src/threads/message-blocks.ts`, `packages/adapters/src/runs/assembly/run-instructions.prompt.ts`, `packages/adapters/src/runs/executor/executor.test.ts`, `apps/web/src/components/messages/AskCard.tsx` (+ tests) |
| Task list              | tool definition, `packages/contracts/src/bots/builtin-tools.ts`, `packages/adapters/src/tools/builtin-tool-bridge.ts`, `packages/core/src/runs/action-approval.ts`, `packages/adapters/src/runs/tools/run-tool-selection.ts`, runtime and turn files above, `packages/contracts/src/threads/events.ts`, core reducers, `packages/adapters/src/runs/lifecycle/run-complete.ts`, create `apps/web/src/components/messages/PlanBox.tsx` (+ test)                                                                                                 |
| Deployment             | the deployment folder outside this repo (compose override, launcher)                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

---

### Task 0: Baseline

**Files:** none.

- [ ] **Step 1: Install dependencies**

Run: `pnpm install --frozen-lockfile`
Expected: completes without errors.

- [ ] **Step 2: Run the test files this plan touches, before any change**

Run: `pnpm vitest run packages/core/src/messages packages/core/src/threads packages/adapters/src/runtime/pi/pi-runtime-choice.test.ts packages/adapters/src/runs/executor apps/web/src/components/messages apps/web/src/pages/shell/chat apps/api/src/threads/router-threads.test.ts`
Expected: all pass. If any fail on a clean checkout, write them down; they are not ours to fix and must not be counted as regressions later.

---

### Task 1: Let bots use computers in bot-to-bot hand-offs (replaces the start-up patch)

The deployment currently patches the built bundle at start-up. This task makes the same change in source.

**Files:**

- Modify: `packages/adapters/src/runs/tools/run-tools-user-computer.ts:52-66` and `:85`
- Modify: `packages/adapters/src/runs/assembly/run-context.ts:220-226` and `:484`
- Test: the existing test file for `userComputerOwner` (find with `git grep -ln "userComputerOwner" -- '*.test.ts'`)

- [ ] **Step 1: Write the failing tests**

Add next to the existing `userComputerOwner` cases:

```ts
it("lets a bot use its owner's computer in a run another of the owner's bots started", () => {
  expect(
    userComputerOwner({
      trigger: "bot_message",
      sourceRole: undefined,
      messagingChannelRun: false,
      runUserId: "user-1",
      botUserId: "user-1",
      ownerComputerRoutine: false,
    }),
  ).toBe("user-1");
});
```

Add next to the existing `userComputerGate` cases (copy that file's context helper):

```ts
it("asks first in a hand-off run once that run itself read outside content", async () => {
  const ctx = gateContext({ trigger: "bot_message", readOutsideThisRun: true });
  expect(await userComputerGate(ctx, false, "user_computer_shell", {}, "auto")).toBe("ask");
});

it("does not ask in a hand-off run that has read nothing outside", async () => {
  const ctx = gateContext({ trigger: "bot_message", readOutsideThisRun: false });
  expect(await userComputerGate(ctx, false, "user_computer_shell", {}, "auto")).not.toBe("ask");
});
```

`gateContext` is that file's existing helper; extend it to set `state.readOutsideThisRun`.

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run <that test file>`
Expected: the new cases fail.

- [ ] **Step 3: Implement**

In `userComputerOwner`, replace the `allowed` expression:

```ts
const allowed =
  input.trigger === "routine"
    ? input.ownerComputerRoutine
    : ((input.trigger === "user" || input.trigger === "follow_up") &&
        input.sourceRole === "user") ||
      input.trigger === "bot_message";
```

The `runUserId !== botUserId` check above it already limits this to the owner's own bots.

In `run-context.ts`, add to the state type next to `taintedBeyondOwnComputer`:

```ts
  /** Outside content entered during this run itself, not replayed or inherited at the start. */
  readOutsideThisRun?: boolean;
```

and in `markReadOutsideContent` replace line 484 with:

```ts
if (!from?.ownComputer) {
  ctx.state.taintedBeyondOwnComputer = true;
  ctx.state.readOutsideThisRun = true;
}
```

In `run-tools-user-computer.ts`, directly after line 85 add:

```ts
  if (ctx.run.trigger === "bot_message" && ctx.state.readOutsideThisRun) return "ask";
```

- [ ] **Step 4: Run the tests**

Run: `pnpm vitest run <that test file>` then `pnpm --filter @rakazo/adapters check`
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add packages/adapters/src/runs/tools/run-tools-user-computer.ts packages/adapters/src/runs/assembly/run-context.ts <that test file>
git commit -m "Let a bot use its owner's computer when another of the owner's bots hands it work"
```

---

### Task 2: One-line input summary for a tool call

A pure function used by the server (live events) and the web (finished replies), so both show the same line.

**Files:**

- Create: `packages/core/src/messages/tool-call-summary.ts`
- Create: `packages/core/src/messages/tool-call-summary.test.ts`
- Modify: `packages/core/src/index.ts` (add `export * from "./messages/tool-call-summary.js";` next to the other `messages/` exports)

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { TOOL_CALL_SUMMARY_MAX_CHARS, toolCallSummary } from "./tool-call-summary.js";

describe("toolCallSummary", () => {
  it("shows a command as typed", () => {
    expect(toolCallSummary({ command: "git status" })).toBe("git status");
  });

  it("prefers the first known field in order", () => {
    expect(toolCallSummary({ path: "notes/a.md", url: "https://example.test/x" })).toBe(
      "https://example.test/x",
    );
  });

  it("falls back to compact JSON of the arguments", () => {
    expect(toolCallSummary({ limit: 5, tags: ["a"] })).toBe('{"limit":5,"tags":["a"]}');
  });

  it("joins lines and caps the length", () => {
    const summary = toolCallSummary({ command: `echo one\necho two ${"x".repeat(400)}` });
    expect(summary).not.toContain("\n");
    expect(summary.length).toBe(TOOL_CALL_SUMMARY_MAX_CHARS);
    expect(summary.endsWith("…")).toBe(true);
  });

  it("returns an empty string for no arguments", () => {
    expect(toolCallSummary({})).toBe("");
    expect(toolCallSummary(undefined)).toBe("");
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run packages/core/src/messages/tool-call-summary.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

```ts
export const TOOL_CALL_SUMMARY_MAX_CHARS = 300;

const SUMMARY_FIELDS = ["command", "url", "query", "path", "name", "question", "task"] as const;

export function toolCallSummary(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  const field = SUMMARY_FIELDS.find((key) => typeof record[key] === "string" && record[key]);
  const raw = field
    ? (record[field] as string)
    : Object.keys(record).length
      ? JSON.stringify(record)
      : "";
  const line = raw.replace(/\s*\n\s*/g, " ").trim();
  return line.length > TOOL_CALL_SUMMARY_MAX_CHARS
    ? `${line.slice(0, TOOL_CALL_SUMMARY_MAX_CHARS - 1)}…`
    : line;
}
```

- [ ] **Step 4: Run the test**

Run: `pnpm vitest run packages/core/src/messages/tool-call-summary.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/messages/tool-call-summary.ts packages/core/src/messages/tool-call-summary.test.ts packages/core/src/index.ts
git commit -m "Add a one-line summary of a tool call's input"
```

---

### Task 3: Live step summaries

`agent.tool.called` gains `summary`; the live reducers keep one summary per call on the step, so the web can list each call as its own row while the bot works.

**Files:**

- Modify: `packages/contracts/src/threads/message-blocks.ts` (steps schema, around `:278-296`)
- Modify: `packages/adapters/src/runs/turn/run-turn-tools.ts:91-98`
- Modify: `packages/core/src/messages/events.ts` (`appendToolStep`, `appendToolCallSegment`, `splitToolHistory`; `projectMessages` around `:122-134`)
- Modify: `packages/core/src/threads/thread-snapshot-events.ts` (`reduce`, around `:304-320`; `reduceLiveMessageBlocks`)
- Test: `packages/core/src/threads/thread-snapshot-events.test.ts`, `packages/core/src/messages/events.test.ts`, `packages/adapters/src/runs/turn/run-turn-tools.test.ts` (or the existing test that asserts the `agent.tool.called` append; find with `git grep -ln '"agent.tool.called"' -- '*.test.ts'`)

- [ ] **Step 1: Write the failing tests**

In `thread-snapshot-events.test.ts`, next to the existing `agent.tool.called` cases:

```ts
it("keeps one input summary per call on a live step", () => {
  let state = emptySnapshot();
  for (const summary of ["git status", "git log -1"]) {
    state = reduceThreadSnapshot(state, toolCalledEvent({ name: "user_computer_shell", summary }));
  }
  const steps = liveSteps(state);
  expect(steps).toEqual([
    expect.objectContaining({ count: 2, inputs: ["git status", "git log -1"] }),
  ]);
});
```

Use that file's existing helpers for the empty snapshot and event construction (rename `emptySnapshot`, `toolCalledEvent`, `liveSteps` to the helpers it has).

In `events.test.ts`, next to the `splitToolHistory` cases:

```ts
it("never stores live input summaries in a saved message", () => {
  const { blocks } = splitToolHistory([
    { kind: "steps", steps: [{ label: "Run command", count: 1, inputs: ["git status"] }] },
  ]);
  expect(blocks).toEqual([{ kind: "steps", steps: [{ label: "Run command", count: 1 }] }]);
});
```

In the adapters test that asserts the `agent.tool.called` append, add:

```ts
expect(append).toHaveBeenCalledWith(
  expect.objectContaining({
    type: "agent.tool.called",
    payload: expect.objectContaining({ summary: "echo [redacted]" }),
  }),
);
```

with the run's secrets set to `["fake-secret"]` and the tool args `{ command: "echo fake-secret" }`.

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run packages/core/src/threads/thread-snapshot-events.test.ts packages/core/src/messages/events.test.ts <adapters test>`
Expected: the new cases fail.

- [ ] **Step 3: Implement**

Contract, in the steps item object add:

```ts
        /** One input summary per call while the step is live; only the run's owner receives them. */
        inputs: z.array(z.string()).optional(),
```

Adapters, `run-turn-tools.ts`, change the payload:

```ts
    payload: {
      name: event.name,
      executionId: event.executionId,
      summary: redactSecrets(toolCallSummary(event.args), ctx.secrets),
    },
```

importing `redactSecrets, toolCallSummary` from `@rakazo/core`.

Core, `events.ts`:

- Give `appendToolStep(steps, toolName, input?: string)` and `appendToolCallSegment(segments, toolName, input?: string)` an optional last parameter. When the step is bumped (same label) push `input` onto `inputs`; when a new step is created set `inputs: [input]`. Skip both when `input` is undefined or empty. Cap `inputs` at `TOOL_STEP_CALLS_KEPT` entries.
- In `splitToolHistory`, drop `inputs` together with `tool` and `calls`: `({ tool, calls, inputs: _inputs, ...step })`.
- In `projectMessages`, pass `typeof payload.summary === "string" ? payload.summary : undefined` as the input when handling `agent.tool.called`.

Core, `thread-snapshot-events.ts`: where `reduceLiveMessageBlocks` is called with `{ type: "tool", name }`, also pass `input: typeof payload.summary === "string" ? payload.summary : undefined`, and thread it through to `appendToolCallSegment`.

- [ ] **Step 4: Run the tests and typecheck**

Run: the three test files, then `pnpm --filter @rakazo/core check && pnpm --filter @rakazo/contracts check && pnpm --filter @rakazo/adapters check`
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts/src/threads/message-blocks.ts packages/adapters/src/runs/turn/run-turn-tools.ts packages/core/src/messages/events.ts packages/core/src/threads/thread-snapshot-events.ts <test files>
git commit -m "Show each live tool call's input summary on its step"
```

---

### Task 4: Live summaries reach only the run's owner

The thread stream and snapshot send the same payloads to every member of a Space. Strip `summary` (events) and `inputs` (projected steps) for anyone who did not start the run.

**Files:**

- Create: `apps/api/src/threads/tool-summary-privacy.ts`
- Create: `apps/api/src/threads/tool-summary-privacy.test.ts`
- Modify: `apps/api/src/routes/threads.ts:142-177` (`threads.subscribe`)
- Modify: `apps/api/src/threads/thread-snapshot.ts` (`threadSnapshot`, around `:291-308`)

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { withoutForeignToolInputs, withoutForeignToolSummary } from "./tool-summary-privacy.js";

const event = (payload: Record<string, unknown>) =>
  ({ type: "agent.tool.called", runId: "run-1", payload }) as const;

describe("withoutForeignToolSummary", () => {
  it("keeps the summary for the run's owner", () => {
    expect(withoutForeignToolSummary(event({ name: "x", summary: "ls" }), true).payload).toEqual({
      name: "x",
      summary: "ls",
    });
  });

  it("strips the summary for anyone else", () => {
    expect(withoutForeignToolSummary(event({ name: "x", summary: "ls" }), false).payload).toEqual({
      name: "x",
    });
  });
});

describe("withoutForeignToolInputs", () => {
  it("strips step inputs from messages of runs the viewer did not start", () => {
    const messages = [
      {
        runId: "run-1",
        blocks: [{ kind: "steps", steps: [{ label: "Run", count: 1, inputs: ["ls"] }] }],
      },
    ];
    expect(withoutForeignToolInputs(messages, () => false)[0]?.blocks).toEqual([
      { kind: "steps", steps: [{ label: "Run", count: 1 }] },
    ]);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run apps/api/src/threads/tool-summary-privacy.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

```ts
import type { MessageBlock } from "@rakazo/contracts";

export function withoutForeignToolSummary<
  E extends { type: string; payload: Record<string, unknown> },
>(event: E, viewerStartedRun: boolean): E {
  if (viewerStartedRun || event.type !== "agent.tool.called" || !("summary" in event.payload))
    return event;
  const { summary: _summary, ...payload } = event.payload;
  return { ...event, payload };
}

export function withoutForeignToolInputs<
  M extends { runId?: string | null; blocks: readonly MessageBlock[] },
>(messages: M[], viewerStartedRun: (runId: string) => boolean): M[] {
  return messages.map((message) =>
    message.runId && viewerStartedRun(message.runId)
      ? message
      : {
          ...message,
          blocks: message.blocks.map((block) =>
            block.kind === "steps"
              ? { ...block, steps: block.steps.map(({ inputs: _inputs, ...step }) => step) }
              : block,
          ),
        },
  );
}
```

In `threads.subscribe`, add a cache next to `peerRunCache`:

```ts
const runOwnerCache = new Map<string, Promise<boolean>>();
const viewerStartedRun = (runId: string | null | undefined) => {
  if (!runId) return Promise.resolve(false);
  let owned = runOwnerCache.get(runId);
  if (!owned) {
    owned = deps.prisma.run
      .findFirst({ where: { id: runId }, select: { userId: true } })
      .then((run) => run?.userId === context.actor.userId);
    runOwnerCache.set(runId, owned);
  }
  return owned;
};
```

and in the `for await` loop, before `yield event`, replace the event with `withoutForeignToolSummary(event, await viewerStartedRun(event.runId))`.

In `threadSnapshot`, after the live messages are projected, wrap them: `withoutForeignToolInputs(messages, (runId) => runUserIds.get(runId) === viewerId)`, where `runUserIds` is a `Map` built from the runs the snapshot already loads (`mapRun` exposes `userId`). When `viewerId` is undefined, every run counts as foreign.

- [ ] **Step 4: Run the tests and typecheck**

Run: `pnpm vitest run apps/api/src/threads/tool-summary-privacy.test.ts apps/api/src/threads/router-threads.test.ts && pnpm --filter @rakazo/api check`
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/threads/tool-summary-privacy.ts apps/api/src/threads/tool-summary-privacy.test.ts apps/api/src/routes/threads.ts apps/api/src/threads/thread-snapshot.ts
git commit -m "Send live tool input summaries only to the person who started the run"
```

---

### Task 5: Owner-only read of a finished reply's step details

**Files:**

- Modify: `packages/contracts/src/threads/threads-rpc.ts` (after `messages`, around `:55`)
- Create: `apps/api/src/threads/step-details.ts`
- Create: `apps/api/src/threads/step-details.test.ts`
- Modify: `apps/api/src/routes/threads.ts` (add the handler next to `messages`, around `:140`)

- [ ] **Step 1: Write the failing test**

```ts
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { loadStepDetails } from "./step-details.js";

const history = JSON.stringify({
  steps: [
    { tool: "user_computer_shell", calls: [{ arguments: '{"command":"ls"}', result: "a.txt" }] },
    null,
  ],
});

function prismaWith(message: unknown, runUserId: string) {
  return {
    message: { findFirst: vi.fn().mockResolvedValue(message) },
    run: { findFirst: vi.fn().mockResolvedValue({ userId: runUserId }) },
  } as unknown as PrismaClient;
}

describe("loadStepDetails", () => {
  it("returns the kept calls to the person who started the run", async () => {
    const prisma = prismaWith({ runId: "run-1", toolHistory: history }, "user-1");
    await expect(loadStepDetails(prisma, "thread-1", "msg-1", "user-1")).resolves.toEqual({
      steps: [
        {
          tool: "user_computer_shell",
          calls: [{ arguments: '{"command":"ls"}', result: "a.txt" }],
        },
        null,
      ],
    });
  });

  it("refuses anyone else", async () => {
    const prisma = prismaWith({ runId: "run-1", toolHistory: history }, "user-1");
    await expect(loadStepDetails(prisma, "thread-1", "msg-1", "user-2")).rejects.toMatchObject({
      kind: "FORBIDDEN",
    });
  });

  it("returns no steps for a reply without kept history", async () => {
    const prisma = prismaWith({ runId: "run-1", toolHistory: null }, "user-1");
    await expect(loadStepDetails(prisma, "thread-1", "msg-1", "user-1")).resolves.toEqual({
      steps: [],
    });
  });

  it("reports a message outside the thread as not found", async () => {
    const prisma = prismaWith(null, "user-1");
    await expect(loadStepDetails(prisma, "thread-1", "msg-x", "user-1")).rejects.toMatchObject({
      kind: "NOT_FOUND",
    });
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run apps/api/src/threads/step-details.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

Contract, in `threadsRpc.threads`:

```ts
      stepDetails: oc
        .input(threadTarget.safeExtend({ messageId: Id }))
        .output(z.object({ steps: ToolHistorySchema.shape.steps })),
```

importing `ToolHistorySchema` from `./message-blocks.js`.

`apps/api/src/threads/step-details.ts`:

```ts
import { ToolHistorySchema } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { readJsonColumn } from "@rakazo/db";

export async function loadStepDetails(
  prisma: PrismaClient,
  threadId: string,
  messageId: string,
  viewerId: string,
) {
  const message = await prisma.message.findFirst({
    where: { id: messageId, threadId, role: "bot" },
    select: { id: true, runId: true, toolHistory: true },
  });
  if (!message) throw new ClientError("NOT_FOUND", "Message not found");
  const run = message.runId
    ? await prisma.run.findFirst({ where: { id: message.runId }, select: { userId: true } })
    : null;
  if (run?.userId !== viewerId)
    throw new ClientError("FORBIDDEN", "Only the person who started this run can see its steps");
  if (!message.toolHistory) return { steps: [] };
  const history = readJsonColumn(
    ToolHistorySchema,
    JSON.parse(message.toolHistory),
    { table: "messages", column: "toolHistory", id: message.id },
    "reject",
  );
  return { steps: history.steps };
}
```

If `readJsonColumn` expects the raw column value rather than parsed JSON, pass `message.toolHistory` directly; check its signature in `packages/db` first and adjust the unit test's mock accordingly.

Route, next to `messages`:

```ts
    stepDetails: authed.threads.stepDetails.handler(async ({ context, input }) => {
      const target = await resolveThreadTarget(deps.prisma, context.actor, input, {
        includeArchived: true,
      });
      return loadStepDetails(deps.prisma, target.threadId, input.messageId, context.actor.userId);
    }),
```

- [ ] **Step 4: Run the tests and typecheck**

Run: `pnpm vitest run apps/api/src/threads/step-details.test.ts && pnpm --filter @rakazo/contracts check && pnpm --filter @rakazo/api check`
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts/src/threads/threads-rpc.ts apps/api/src/threads/step-details.ts apps/api/src/threads/step-details.test.ts apps/api/src/routes/threads.ts
git commit -m "Let the person who started a run read its kept step inputs and outputs"
```

---

### Task 6: Step rows that stay listed and open to their details

**Files:**

- Create: `apps/web/src/components/messages/ToolCallDetails.tsx`
- Create: `apps/web/src/components/messages/ToolCallDetails.test.tsx`
- Modify: `apps/web/src/components/messages/ToolActivityDisclosure.tsx`
- Modify: `apps/web/src/components/messages/ToolActivityDisclosure.test.tsx`
- Modify: `apps/web/src/pages/shell/chat/message-view.tsx:280-366`

Behavior:

- `ToolActivityDisclosure` always starts open and keeps its manual toggle (drop the `key` switch and set `defaultOpen` to `true`). The trigger still reads "Working…" or "Done", the tool count and the duration.
- `ToolSteps` drops the `limit` window: delete `LIVE_TOOL_STEP_WINDOW` and the hidden-count row.
- A step with `inputs` (live) or with kept calls (finished, from `threads.stepDetails`) renders one row per call. Each row is a button: chevron, status mark, step label, then the call summary in monospace, truncated. Clicking it opens `ToolCallDetails` under it.
- A step with neither renders as today: one row, label, `×count`.
- A failed call (kept `failed: true`, or the step's `outcomes.failed` on its only call) shows a cross in `text-destructive` and the word "failed".

- [ ] **Step 1: Write the failing tests**

`ToolCallDetails.test.tsx`:

```tsx
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: React.ReactNode }) => children,
}));

import { ToolCallDetails } from "./ToolCallDetails";

describe("ToolCallDetails", () => {
  it("shows the input and the output in monospace", () => {
    const html = renderToStaticMarkup(
      <ToolCallDetails call={{ arguments: '{"command":"ls"}', result: "a.txt\nb.txt" }} />,
    );
    expect(html).toContain("font-mono");
    expect(html).toContain("&quot;command&quot;: &quot;ls&quot;");
    expect(html).toContain("a.txt\nb.txt");
  });

  it("labels a failed call's output as the error", () => {
    const html = renderToStaticMarkup(
      <ToolCallDetails call={{ arguments: "{}", result: "not found", failed: true }} />,
    );
    expect(html).toContain("Error");
  });

  it("says so when nothing was kept", () => {
    const html = renderToStaticMarkup(<ToolCallDetails call={undefined} />);
    expect(html).toContain("Details were not kept");
  });
});
```

In `ToolActivityDisclosure.test.tsx`, replace the cases that assert the live window and the folding on finish with:

```tsx
it("lists every live call of a step as its own row", () => {
  const html = renderToStaticMarkup(
    <ToolSteps
      steps={[{ label: "Run command", count: 2, inputs: ["git status", "git log -1"] }]}
      currentIndex={0}
    />,
  );
  expect(visibleText(html)).toContain("git status");
  expect(visibleText(html)).toContain("git log -1");
  expect(html).not.toContain('data-testid="tool-rows-hidden"');
});

it("stays open after the run ends", () => {
  const html = renderToStaticMarkup(
    <ToolActivityDisclosure live={false} stepCount={1}>
      <span>rows</span>
    </ToolActivityDisclosure>,
  );
  expect(html).toMatch(OPEN_TRIGGER);
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run apps/web/src/components/messages/ToolCallDetails.test.tsx apps/web/src/components/messages/ToolActivityDisclosure.test.tsx`
Expected: the new cases fail.

- [ ] **Step 3: Implement `ToolCallDetails`**

```tsx
import { Trans } from "@lingui/react/macro";
import type { ToolStepCall } from "@rakazo/contracts";

const BLOCK =
  "rk-scroll max-h-72 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-lg border border-border bg-muted px-3 py-2 text-start font-mono text-body-sm leading-[1.6] text-foreground";

function prettyArguments(raw: string | undefined): string {
  if (!raw) return "";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export function ToolCallDetails({ call }: { call: ToolStepCall | undefined }) {
  if (!call) {
    return (
      <p className="py-1 text-body-sm text-muted-foreground">
        <Trans>Details were not kept</Trans>
      </p>
    );
  }
  return (
    <div className="space-y-1.5 py-1" dir="ltr" data-testid="tool-call-details">
      {call.arguments ? <pre className={BLOCK}>{prettyArguments(call.arguments)}</pre> : null}
      {call.result ? (
        <div>
          {call.failed ? (
            <p className="text-label text-destructive">
              <Trans>Error</Trans>
            </p>
          ) : null}
          <pre className={BLOCK}>{call.result}</pre>
        </div>
      ) : null}
    </div>
  );
}
```

- [ ] **Step 4: Implement the rows in `ToolActivityDisclosure.tsx`**

- Add an optional `calls?: readonly (ToolStepCall | undefined)[]` per step to the `ToolSteps` props, passed as `details?: readonly (readonly ToolStepCall[] | null)[]` aligned with `steps` (index i is the kept calls of step i, from `stepDetails`).
- For each step, compute its per-call summaries: `step.inputs ?? details?.[i]?.map((call) => toolCallSummary(call.arguments ? JSON.parse(call.arguments) : undefined))`. Wrap the `JSON.parse` in a `try` that falls back to `call.arguments`.
- When summaries exist, render one `ToolCallRow` per summary: a `Button variant="ghost" size="sm"` with `aria-expanded`, a `ChevronRight` that rotates when open, the status mark (current row while live: the existing pulse; failed: `X` icon in `text-destructive` plus `<Trans>failed</Trans>`; otherwise the existing check), the label in `text-muted-foreground`, and the summary in `font-mono text-body-sm truncate`. Its open state is local `useState(false)`. When open, render `<ToolCallDetails call={details?.[i]?.[callIndex]} />` under it, indented like the existing note.
- Remove `limit`, `LIVE_TOOL_STEP_WINDOW` and the hidden-count row, and update `StandaloneToolActivity` and `ToolOnlyNarration` to stop passing `limit`.
- `ToolActivityDisclosure`: remove `key`, set `defaultOpen` to `true`.

- [ ] **Step 5: Load details for finished replies in `message-view.tsx`**

- Add a hook in a new file `apps/web/src/pages/shell/chat/use-step-details.ts`:

```ts
import { useQuery } from "@tanstack/react-query";
import { useSpaceQueries } from "../../../lib/query/query";

export function useStepDetails(
  target: { botId: string } | { groupId: string },
  messageId: string,
  enabled: boolean,
) {
  const queries = useSpaceQueries();
  const query = useQuery({
    ...queries.threads.stepDetails.queryOptions({ input: { ...target, messageId } }),
    enabled,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  return query.data?.steps;
}
```

- In `MessageView`, call it with `enabled = !isLive && message.role === "bot" && message.blocks.some((b) => b.kind === "steps") && showToolActivity`, and with the chat target MessageView already knows (find how it builds the `threads.answer` target in `use-composer-actions.ts:283-312` and pass the same shape down). A FORBIDDEN answer leaves `steps` undefined, so rows fall back to label and count.
- Pass `details` into every `ToolSteps` call. Steps blocks are numbered across the message in order, matching `toolHistory.steps`; keep a running index across blocks when slicing `details` for each block.

- [ ] **Step 6: Run the tests and typecheck**

Run: `pnpm vitest run apps/web/src/components/messages apps/web/src/pages/shell/chat && pnpm --filter @rakazo/web check`
Expected: pass. Update any older assertions in `ToolActivityDisclosure.test.tsx` and `ToolActivityMotion.test.tsx` that checked the removed live window or the folded state; do not delete unrelated cases.

- [ ] **Step 7: Commit**

```bash
git add apps/web/src/components/messages/ToolCallDetails.tsx apps/web/src/components/messages/ToolCallDetails.test.tsx apps/web/src/components/messages/ToolActivityDisclosure.tsx apps/web/src/components/messages/ToolActivityDisclosure.test.tsx apps/web/src/components/messages/ToolActivityMotion.test.tsx apps/web/src/pages/shell/chat/message-view.tsx apps/web/src/pages/shell/chat/use-step-details.ts
git commit -m "List every tool call as a row that opens to its input and output"
```

---

### Task 7: Bot replies without bubbles

**Files:**

- Modify: `apps/web/src/pages/shell/chat/message-view.tsx` (the three `message-bot-bubble` wrappers at about `:299`, `:449`, `:658`)
- Test: `apps/web/src/pages/shell/chat/message-view.test.tsx`

- [ ] **Step 1: Write the failing test**

Next to the user-bubble class test (around `:278-291`):

```tsx
it("draws a bot reply as plain text, not a bubble", async () => {
  await renderMessage(botTextMessage("The repo is cloned."));
  const reply = container.querySelector('[data-testid="message-bot-bubble"]') as HTMLElement;
  expect(reply.textContent).toContain("The repo is cloned.");
  expect(reply.className).not.toContain("bg-muted");
  expect(reply.className).not.toContain("rounded-2xl");
});
```

Use the file's existing render helper and message factory names.

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run apps/web/src/pages/shell/chat/message-view.test.tsx`
Expected: the new case fails.

- [ ] **Step 3: Implement**

In all three bot wrappers, replace `rounded-2xl bg-muted px-4 py-2.5` with `py-1`, keeping `max-w-full`, `text-body-lg`, `text-foreground` and, on the narration wrapper, `space-y-2.5`. Keep `data-testid="message-bot-bubble"` so the existing tests and quoting keep working. Leave the user bubble and the `card` block styling unchanged.

In `apps/web/src/pages/shell/chat/transcript.tsx:749-771`, let bot text messages use the full frame width: where `bubbleFrameWidth(message.role)` applies, use `w-full` for `role === "bot"`. Check `transcript-render.test.tsx:221-234` still passes; update only its bot-text expectation if it asserted the narrower frame.

- [ ] **Step 4: Run the tests**

Run: `pnpm vitest run apps/web/src/pages/shell/chat`
Expected: pass.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/pages/shell/chat/message-view.tsx apps/web/src/pages/shell/chat/message-view.test.tsx apps/web/src/pages/shell/chat/transcript.tsx apps/web/src/pages/shell/chat/transcript-render.test.tsx
git commit -m "Draw bot replies as plain text instead of bubbles"
```

---

### Task 8: Next-step box (ask_user with a recap)

**Files:** as listed in the file map under "Next-step box".

- [ ] **Step 1: Write the failing tests**

In `packages/adapters/src/runtime/pi/pi-runtime-choice.test.ts`, extend the fake agent's `raw` (lines 31-35) to pass `recap: fakeAgentState.recap`, and add next to the `detail` case:

```ts
it("carries the recap above the question on the ask", async () => {
  fakeAgentState.recap = "The repo is cloned. Nothing is committed yet.";
  const runtime = new PiAgentRuntime();
  const events: AgentRuntimeEvent[] = [];
  for await (const event of runtime.run(runRequest, runContext)) events.push(event);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "ask",
      recap: "The repo is cloned. Nothing is committed yet.",
    }),
  );
});
```

In `packages/adapters/src/runs/executor/executor-user-progress.test.ts`, next to the detail case at `:1249`:

```ts
it("puts the recap on the ask block, redacted", async () => {
  const { pauseRunForInput } = await runTurn("", false, "", ["fake-secret-value"], "fyi", {
    runtimeEvents: [
      { type: "tool", name: "ask_user", args: {}, executionId: "ask-1" },
      {
        type: "ask",
        text: "Start the first task?",
        recap: "Cloned with fake-secret-value.",
        actions: [
          { id: "choice-1", label: "Yes, start" },
          { id: "choice-2", label: "Not yet" },
        ],
      },
    ],
  });
  const blocks = (pauseRunForInput.mock.calls[0] as unknown as [{ blocks: MessageBlock[] }])[0]
    .blocks;
  expect(blocks.find((block) => block.kind === "ask")).toMatchObject({
    recap: "Cloned with [redacted].",
  });
});
```

In `apps/web/src/components/messages/AskCard.test.tsx`:

```tsx
it("shows a recap above the question and the first option as the main button", async () => {
  const block: AskBlock = {
    kind: "ask",
    text: "Start the first task?",
    recap: "The repo is cloned. Nothing is committed yet.",
    status: "pending",
    actions: [
      { id: "choice-1", label: "Yes, start" },
      { id: "choice-2", label: "Not yet" },
    ],
  };
  const onAnswer = vi.fn(async () => undefined);
  await render(block, undefined, onAnswer);
  const card = container.querySelector('[data-testid="next-step-card"]') as HTMLElement;
  expect(card.textContent?.indexOf("The repo is cloned.")).toBeLessThan(
    card.textContent?.indexOf("Start the first task?") ?? 0,
  );
  await act(async () => button("Yes, start")!.click());
  expect(onAnswer).toHaveBeenCalledWith("choice-1");
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run packages/adapters/src/runtime/pi/pi-runtime-choice.test.ts packages/adapters/src/runs/executor/executor-user-progress.test.ts apps/web/src/components/messages/AskCard.test.tsx`
Expected: the new cases fail.

- [ ] **Step 3: Implement the server side**

- Tool definition: add `recap: { type: "string", maxLength: 400 }` to `properties`, and set the description to: "Ask the user one short question with tappable answers, then wait for their choice. Use it when your turn ends with a decision for the user, instead of listing choices in text; they can still type their own. Put two or three sentences on what is now done and what is not in `recap`, the recommended answer first in `options`, and the content they are deciding about, such as a draft email, in `detail`."
- `pi-runtime-tool-parameters.ts:76-86`: add `recap: Type.Optional(Type.String({ maxLength: 400 })),`.
- `pi-runtime-tools.ts` prepare (`:391-407`): add `...(typeof raw.recap === "string" && raw.recap ? { recap: redactSecrets(raw.recap, host.request.secrets).slice(0, 400) } : {}),`. Import `redactSecrets` from `@rakazo/core` if not already.
- `pi-runtime-tools.ts` execute (`:551-585`): add `...(typeof args.recap === "string" && args.recap ? { recap: args.recap } : {}),` to the pushed event.
- `pi-runtime-tools.ts` scrub (`:860-903`): next to the `detail` handling, redact `args.recap` the same way when it is a string and delete it when it is present but not a string.
- `packages/adapter-kit/src/types.ts:951-957`: add `recap?: string;` to the `ask` event.
- `packages/adapters/src/runtime/scripted-runtime.ts:109-116`: pass `recap: turn.ask.recap` through, and add `recap?: string` to that turn's ask type.
- `packages/contracts/src/threads/message-blocks.ts` ask block: add `/** What is done and what is not, shown above the question. */ recap: z.string().optional(),` next to `detail`.
- `run-turn-pause.ts`: compute `const safeRecap = event.recap ? truncate(redactSecrets(event.recap, ctx.secrets), 400) : undefined;` and add `...(safeRecap ? { recap: safeRecap } : {}),` to the block, so detail-less, recap-less blocks stay exactly as before.
- Prompt, `run-instructions.prompt.ts:336-338`: replace the sentence with "When your turn ends with a decision for the user, call ask_user with a short recap, one question and the two best answers, recommended first, instead of asking in text." Then update the matching sentence inside the hard-coded `computerLine` string in `packages/adapters/src/runs/executor/executor.test.ts:1511`.

- [ ] **Step 4: Implement the card**

In `AskCard.tsx` `PromptAskCard`, when `block.recap` is set and the card is an option question (`optionQuestion`):

- Give the card `data-testid="next-step-card"` instead of `question-card`.
- Render, in order: `<p className="text-body-sm text-muted-foreground">{block.recap}</p>`, the question through `ChatMarkdown`, the detail as today, then the options as a row of buttons (`flex flex-wrap gap-2`) instead of `OptionRow`s: the first `Button variant="default" size="sm"`, the rest `variant="secondary" size="sm"`. Each calls `submitAnswer(action.id)`, shows `Sending…` while pending and is disabled once answered, exactly as `OptionRow` is today. Keep the answered state (`opacity-50`, `aria-pressed` on the chosen button).
- Without a recap, the card renders exactly as before.

- [ ] **Step 5: Run the tests and typecheck**

Run: the three test files, `pnpm vitest run packages/adapters/src/runs/executor/executor.test.ts packages/testkit/src/runtime/pi-runtime-checkpoint.test.ts`, then `pnpm --filter @rakazo/adapters check && pnpm --filter @rakazo/web check`
Expected: pass.

- [ ] **Step 6: Commit**

```bash
git add packages/adapters packages/adapter-kit packages/contracts apps/web/src/components/messages/AskCard.tsx apps/web/src/components/messages/AskCard.test.tsx
git diff --cached --stat
git commit -m "End a turn that needs a decision with a recap and answer buttons"
```

---

### Task 9: Task list (update_plan and the plan box)

**Files:** as listed in the file map under "Task list".

Shapes used throughout:

```ts
type PlanStepStatus = "pending" | "in_progress" | "completed";
type PlanStep = { content: string; status: PlanStepStatus };
// block:   { kind: "plan"; steps: PlanStep[] }
// event:   { type: "plan"; steps: PlanStep[] }                    (runtime)
// product: { type: "thread.plan"; runId; payload: { steps } }   (thread event)
```

- [ ] **Step 1: Write the failing tests**

Create `packages/core/src/messages/plan-steps.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { nextPlan } from "./plan-steps.js";

const plan = [
  { content: "Look at the code", status: "completed" as const },
  { content: "Write the change", status: "in_progress" as const },
  { content: "Run the tests", status: "pending" as const },
];

describe("nextPlan", () => {
  it("replaces the plan with a new list", () => {
    expect(nextPlan(plan, { items: [{ content: "Only step", status: "in_progress" }] })).toEqual([
      { content: "Only step", status: "in_progress" },
    ]);
  });

  it("advance completes the current step and starts the next pending one", () => {
    expect(nextPlan(plan, { advance: true }).map((step) => step.status)).toEqual([
      "completed",
      "completed",
      "in_progress",
    ]);
  });

  it("advance on the last step leaves nothing in progress", () => {
    const last = nextPlan(nextPlan(plan, { advance: true }), { advance: true });
    expect(last.every((step) => step.status === "completed")).toBe(true);
  });

  it("rejects more than one step in progress", () => {
    expect(() =>
      nextPlan([], {
        items: [
          { content: "a", status: "in_progress" },
          { content: "b", status: "in_progress" },
        ],
      }),
    ).toThrow("one step in progress");
  });

  it("rejects an empty or oversized plan", () => {
    expect(() => nextPlan([], { items: [] })).toThrow();
    expect(() =>
      nextPlan([], {
        items: Array.from({ length: 13 }, (_, i) => ({
          content: `s${i}`,
          status: "pending" as const,
        })),
      }),
    ).toThrow();
  });
});
```

In `packages/core/src/threads/thread-snapshot-events.test.ts`:

```ts
it("shows the newest plan of a live run as its own row after the streamed reply", () => {
  let state = reduceThreadSnapshot(
    emptySnapshot(),
    progressEvent({ runId: "run-1", text: "Working" }),
  );
  state = reduceThreadSnapshot(
    state,
    planEvent({ runId: "run-1", steps: [{ content: "a", status: "in_progress" }] }),
  );
  state = reduceThreadSnapshot(
    state,
    planEvent({ runId: "run-1", steps: [{ content: "a", status: "completed" }] }),
  );
  expect(state.messages.at(-1)).toMatchObject({
    id: "plan:run-1",
    blocks: [{ kind: "plan", steps: [{ content: "a", status: "completed" }] }],
  });
});
```

(`planEvent` builds `{ type: "thread.plan", runId, payload: { steps } }` with the file's existing event helper.)

Create `apps/web/src/components/messages/PlanBox.test.tsx`:

```tsx
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Plural: ({ value, other }: { value: number; other: string }) => other.replace("#", String(value)),
  Trans: ({ children }: { children: React.ReactNode }) => children,
}));

import { PlanBox } from "./PlanBox";

const steps = [
  { content: "Look at the code", status: "completed" as const },
  { content: "Write the change", status: "in_progress" as const },
  { content: "Run the tests", status: "pending" as const },
];

describe("PlanBox", () => {
  it("marks each step by its status", () => {
    const html = renderToStaticMarkup(<PlanBox steps={steps} runningHelpers={0} />);
    expect(html).toContain('data-status="completed"');
    expect(html).toContain('data-status="in_progress"');
    expect(html).toContain('data-status="pending"');
  });

  it("shows running helpers under the step in progress", () => {
    const html = renderToStaticMarkup(<PlanBox steps={steps} runningHelpers={3} />);
    expect(html).toContain("3 subagents working");
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run packages/core/src/messages/plan-steps.test.ts packages/core/src/threads/thread-snapshot-events.test.ts apps/web/src/components/messages/PlanBox.test.tsx`
Expected: the new cases fail.

- [ ] **Step 3: Implement the pure plan logic**

`packages/core/src/messages/plan-steps.ts` (export it from `packages/core/src/index.ts`):

```ts
export type PlanStepStatus = "pending" | "in_progress" | "completed";
export type PlanStep = { content: string; status: PlanStepStatus };
export type PlanUpdate = { items: PlanStep[] } | { advance: true };

export const PLAN_MAX_STEPS = 12;

export function nextPlan(current: readonly PlanStep[], update: PlanUpdate): PlanStep[] {
  if ("items" in update) {
    const items = update.items.map((step) => ({
      content: step.content.trim(),
      status: step.status,
    }));
    if (items.length === 0 || items.length > PLAN_MAX_STEPS)
      throw new Error(`A plan needs 1 to ${PLAN_MAX_STEPS} steps`);
    if (items.some((step) => !step.content)) throw new Error("Every plan step needs a description");
    if (items.filter((step) => step.status === "in_progress").length > 1)
      throw new Error("A plan can have only one step in progress");
    return items;
  }
  const steps = current.map((step) => ({ ...step }));
  const active = steps.findIndex((step) => step.status === "in_progress");
  if (active >= 0) steps[active] = { ...steps[active]!, status: "completed" };
  const next = steps.findIndex((step) => step.status === "pending");
  if (next >= 0) steps[next] = { ...steps[next]!, status: "in_progress" };
  return steps;
}
```

- [ ] **Step 4: Contracts and tool registration**

- `message-blocks.ts`: add a block to the `MessageBlock` union:

```ts
  z.object({
    kind: z.literal("plan"),
    steps: z
      .array(
        z.object({
          content: z.string().max(200),
          status: z.enum(["pending", "in_progress", "completed"]),
        }),
      )
      .max(12),
  }),
```

- `packages/contracts/src/threads/events.ts`: add `"thread.plan",` after `"thread.subagent",`.
- Tool definition, in `conversationTools` after `message_user`:

```ts
  {
    name: "update_plan",
    description:
      "Show the user a short task list for work that takes several steps, and keep it current. Send the whole plan as `items` when you start or when it changes, then `advance` as each step finishes. Keep exactly one step in progress while working and none when done. Skip it for short answers.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          minItems: 1,
          maxItems: 12,
          items: {
            type: "object",
            properties: {
              content: { type: "string", minLength: 1, maxLength: 200 },
              status: { type: "string", enum: ["pending", "in_progress", "completed"] },
            },
            required: ["content", "status"],
          },
        },
        advance: { type: "boolean" },
      },
    },
  },
```

- Add `"update_plan"` to every list that names `"message_user"` as a built-in: `packages/contracts/src/bots/builtin-tools.ts`, `packages/adapters/src/tools/builtin-tool-bridge.ts`, the no-approval list(s) in `packages/core/src/runs/action-approval.ts` (both places `ask_user` appears), and the always-offered list in `packages/adapters/src/runs/tools/run-tool-selection.ts:77`. Run `git grep -n '"message_user"' -- '*.ts' ':!*.test.ts'` and check each hit; add `update_plan` only to lists of offered or approval-free built-ins, not to `message_user`-specific logic.
- `pi-runtime-tool-parameters.ts`: add a TypeBox schema for `update_plan` matching the JSON schema above, following the `ask_user` case.

- [ ] **Step 5: Runtime and run turn**

- `packages/adapter-kit/src/types.ts`: add `| { type: "plan"; steps: Array<{ content: string; status: "pending" | "in_progress" | "completed" }> }` to `AgentRuntimeEvent`.
- `pi-runtime-tools.ts` execute, next to the `ask_user` case: keep the current plan on `host` (`host.plan: PlanStep[] = []`, initialised where `host` is built), then

```ts
if (tool.name === "update_plan") {
  const update =
    args.advance === true
      ? ({ advance: true } as const)
      : { items: Array.isArray(args.items) ? (args.items as PlanStep[]) : [] };
  host.plan = nextPlan(host.plan, update);
  host.queue.push({ type: "plan", steps: host.plan });
  return { content: [{ type: "text", text: "Plan updated." }], details: args };
}
```

An error from `nextPlan` is thrown as the tool error the model sees, like `ask_user`'s validation.

- `run-turn.ts`, next to `event.type === "ask"`: `else if (event.type === "plan") await publishPlan(ctx, event);` with

```ts
async function publishPlan(ctx: RunContext, event: RuntimeEvent<"plan">) {
  const { deps, run, runId, bot, thread } = ctx;
  const steps = event.steps.map((step) => ({
    content: redactSecrets(step.content, ctx.secrets),
    status: step.status,
  }));
  ctx.state.reply.plan = steps;
  await deps.events.append({
    spaceId: run.spaceId,
    threadId: thread.id,
    botId: bot.id,
    type: "thread.plan",
    runId,
    payload: { steps },
  });
}
```

and add `plan?: PlanStep[]` to `ReplyState` in `run-context.ts`.

- `run-complete.ts`, after `const blocks = ...` (around `:332`): when `!ctx.state.handedOff && reply.plan?.length`, append `{ kind: "plan", steps: reply.plan }` to `blocks`. If `blocks` is a `const`, change it to `let`.
- `apps/api/src/threads/thread-snapshot.ts`: add `"thread.plan"` to both live event type lists (`:113`, `:206`).

- [ ] **Step 6: Core reducers**

- `thread-snapshot-events.ts`: add `event.type === "thread.plan"` to `isThreadSnapshotEvent`. In `reduce`, for `thread.plan`: build `liveRow(prev, event, \`plan:${event.runId}\`, [{ kind: "plan", steps }])`, remove any existing row with that id, and append it after every other message so it sits under the streamed reply. Rows starting with `plan:`are cleared when the run stops, the same way`stopsRunHelpers` clears subagent rows.
- `events.ts` `projectMessages`: mirror it with a `livePlans` map keyed by run, cleared by `clearLive(event)`, emitted after the run's progress row.

- [ ] **Step 7: The plan box**

`apps/web/src/components/messages/PlanBox.tsx`:

```tsx
import { Plural } from "@lingui/react/macro";
import type { PlanStep } from "@rakazo/core";
import { Check, Circle, LoaderCircle } from "lucide-react";

export function PlanBox({
  steps,
  runningHelpers,
}: {
  steps: readonly PlanStep[];
  runningHelpers: number;
}) {
  return (
    <div className="w-full rounded-xl border border-border px-4 py-3" data-testid="plan-box">
      <ol className="space-y-2">
        {steps.map((step, index) => (
          <li key={index} data-status={step.status} className="flex items-start gap-2.5 text-body">
            {step.status === "completed" ? (
              <Check aria-hidden size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
            ) : step.status === "in_progress" ? (
              <LoaderCircle
                aria-hidden
                size={16}
                className="mt-0.5 shrink-0 motion-safe:animate-spin"
              />
            ) : (
              <Circle
                aria-hidden
                size={16}
                strokeDasharray="3 3"
                className="mt-0.5 shrink-0 text-muted-foreground"
              />
            )}
            <div className="min-w-0">
              <p
                className={
                  step.status === "in_progress" ? "text-foreground" : "text-muted-foreground"
                }
              >
                {step.content}
              </p>
              {step.status === "in_progress" && runningHelpers > 0 ? (
                <p className="text-body-sm text-foreground">
                  <Plural
                    value={runningHelpers}
                    one="# subagent working"
                    other="# subagents working"
                  />
                </p>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
```

In `message-view.tsx`, render a `plan` block with `PlanBox`. `runningHelpers` is the number of messages in the transcript with id starting `subagent:`, the same `runId`, and a `subagent` block whose `status` is `"running"`; compute it in `transcript.tsx` and pass it down with the message. For a saved reply it is 0. Treat `plan` like the other card blocks so a message holding only a plan block is not treated as narration (check `isNarration` at `message-view.tsx:160-165`; `plan` is not in its list, so nothing to change there).

- [ ] **Step 8: Prompt**

In `run-instructions.prompt.ts` `toolUsageLine`, after the `ask_user` clause:

```ts
    builtinOffered(disabled, "update_plan")
      ? "For work that takes several steps, call update_plan with the whole plan when you start and advance it as each step finishes; skip it for short answers."
      : undefined,
```

Then update the hard-coded `computerLine` in `packages/adapters/src/runs/executor/executor.test.ts:1511` to include this sentence in the same position.

- [ ] **Step 9: Run the tests and typecheck**

Run: `pnpm vitest run packages/core/src packages/adapters/src/runtime/pi packages/adapters/src/runs apps/api/src/threads apps/web/src/components/messages apps/web/src/pages/shell/chat`
then `pnpm --filter @rakazo/core check && pnpm --filter @rakazo/contracts check && pnpm --filter @rakazo/adapters check && pnpm --filter @rakazo/api check && pnpm --filter @rakazo/web check`
Expected: pass.

- [ ] **Step 10: Commit**

```bash
git add packages apps/api apps/web
git diff --cached --stat
git commit -m "Show a live task list that a bot checks off as it works"
```

---

### Task 10: Whole-repo checks

- [ ] **Step 1: Lint, checks and the full unit suite**

Run: `pnpm lint && pnpm checks && pnpm test`
Expected: pass, apart from the failures written down in Task 0. Fix anything this work broke (folder-size, max-file-lines, vendor-name and control-height checks are the likely ones).

- [ ] **Step 2: Commit any fixes**

```bash
git add -A
git diff --cached --stat
git commit -m "Fix checks after the clearer chat changes"
```

---

### Task 11: Build the image and switch the deployment

Runs outside the repo in the deployment folder. Nothing here is committed to the fork.

- [ ] **Step 1: Back up the database**

Run (in the deployment folder): `docker exec rakazo-postgres-1 sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "${POSTGRES_DB:-rakazo}"' > rakazo-backup-$(date +%Y%m%d-%H%M).dump`
Expected: a non-empty `.dump` file.

- [ ] **Step 2: Build the image from the fork**

Run (in the repo): `docker build -f infra/compose/Dockerfile --build-arg GIT_SHA="$(git rev-parse HEAD)" -t rakazo-app:custom .`
Expected: the build finishes and `docker image ls rakazo-app:custom` lists it.

- [ ] **Step 3: Point the deployment at it**

Set in the deployment's `.env`: `RAKAZO_IMAGE=rakazo-app` and `RAKAZO_IMAGE_TAG=custom`. Remove the start-up patch override from the launcher's compose file list, since Task 1 now carries that change. Keep the override file on disk until the switch is verified.

- [ ] **Step 4: Restart**

Run the launcher's stop, then start. Expected: migrate finishes, api, worker, web and supervisor become healthy, and the health URL answers.

- [ ] **Step 5: Verify in the app**

- Send a bot a task that runs a few commands on a paired computer. Each command shows as its own row while it runs, with its command text. After the turn, rows stay listed; opening one shows the input and output.
- Ask a bot something that ends with a decision. The next-step box shows a recap, the question and two buttons; tapping one continues the run.
- Give a bot a multi-step task. The task list appears, checks itself off and stays after the turn.
- Bot replies have no bubble; your messages still do.
- Hand work from one bot to another that needs a computer. It runs without asking.

- [ ] **Step 6: If anything fails**

Set `RAKAZO_IMAGE_TAG` back to the previous value, restore the start-up patch override in the launcher, and restart. Restore the database from the backup only if the new migrations left it unusable for the old image.
