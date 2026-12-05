# Carried Task Lists Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A bot keeps one open task list per chat that carries across its turns, can mark a step blocked on the user or another bot, and is saved with every change. This is Part 1 of `docs/superpowers/specs/2026-12-04-unstick-watcher-design.md`.

**Architecture:** Each run gets a `rootMessageId`: the owner's message the work serves. A `BEFORE INSERT` trigger fills it for owner-started runs, retries and helper results, and the hand-off code copies it from the sender's run. `update_plan` writes a `task_lists` row in the same transaction as its `thread.plan` event. A new run seeds its plan from the bot's open list in that chat and gets a short per-turn note showing it. `PlanStep` gains a `blocked` status with `waitingOn` and `reason`.

**Tech Stack:** TypeScript, zod, Prisma + Postgres (plpgsql trigger, row-level security, content encryption), vitest, React (web `PlanBox`), the repo's eval harness.

**Rules to keep in mind (from `AGENTS.md`):** this is a public repo, so no personal data in code or commits. Run `pnpm exec biome check --write <files>` on what you touch. Use top-level `import type`. Tool descriptions and `*.prompt.ts` files are prompt changes: keep them short and run an eval before and after. Don't run `intl:extract` or edit `messages.po`. Commits carry no AI attribution.

**Local test notes:** `*.postgres.test.ts` files run only with `VERIFY_DATABASE=1` and a `DATABASE_URL` (start Rakazo's Postgres first). Plain unit tests run with `pnpm vitest run <path>`. Typecheck with `pnpm check`.

---

## File map

| File                                                                                                                                                | Change                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `packages/contracts/src/threads/message-blocks.ts`                                                                                                  | `blocked` status, `PlanWaitingOn`, `reason`, step refinement                                        |
| `packages/contracts/src/threads/plan-step.test.ts`                                                                                                  | new: schema tests                                                                                   |
| `packages/core/src/messages/plan-steps.ts`                                                                                                          | `nextPlan` keeps and validates the new fields, empty list clears; `planBlockFromPayload` keeps them |
| `packages/core/src/messages/plan-steps.test.ts`                                                                                                     | cases for the above                                                                                 |
| `packages/adapter-kit/src/types.ts`                                                                                                                 | `AgentRunRequest.planBotIds`                                                                        |
| `packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts`, `pi-runtime-plan.ts`, `pi/pi-runtime.ts`, `acp/acp-runtime.ts`, `scripted-runtime.ts` | pass bot ids to `nextPlan`                                                                          |
| `packages/adapters/src/runs/turn/run-model-turn.ts`                                                                                                 | load the space's other bot ids into the request                                                     |
| `packages/adapters/src/tools/builtin-conversation.tool-definition.ts`                                                                               | `update_plan` description and schema                                                                |
| `packages/db/prisma/schema.prisma`                                                                                                                  | `Run.rootMessageId`, `TaskList` model, back-relations                                               |
| `packages/db/prisma/migrations/20270106120000_task_lists/migration.sql`                                                                             | new: column, root trigger, table, indexes, row security                                             |
| `packages/db/src/encryption/content-encryption.ts`, `content-keys.ts`                                                                               | seal `task_lists.steps`                                                                             |
| `packages/db/src/threads/task-lists.ts` (+ export in `packages/db/src/index.ts`)                                                                    | new: `taskListState`, `loadOpenTaskList`, `saveTaskList`, `carryTaskList`                           |
| `packages/db/src/threads/task-lists.test.ts`, `task-lists.postgres.test.ts`                                                                         | new                                                                                                 |
| `packages/adapters/src/runs/lifecycle/run-root.ts` (+ test)                                                                                         | new: `inheritedRoot`                                                                                |
| `packages/adapters/src/messaging/bot-messages.ts`, `packages/adapters/src/bots/group-handoff.ts`                                                    | copy the sender's root                                                                              |
| `packages/adapters/src/runs/turn/run-turn.ts`                                                                                                       | `publishPlan` writes the row and event together                                                     |
| `packages/adapters/src/runs/assembly/run-context.ts`, `packages/adapters/src/runs/lifecycle/run-progress.ts`                                        | `ReplyState.carriedPlan`, seed from the open list                                                   |
| `packages/adapters/src/runs/assembly/carried-plan.prompt.ts` (+ test)                                                                               | new: per-turn note                                                                                  |
| `packages/adapters/src/runs/assembly/run-assembly-context.ts`                                                                                       | add the note to the turn prompt                                                                     |
| `apps/web/src/components/messages/PlanBox.tsx` (+ test)                                                                                             | blocked step, empty list hidden                                                                     |
| `packages/testkit/src/evals/suites/plans.ts`, `packages/testkit/src/cli/evals.ts`                                                                   | new eval suite                                                                                      |

---

### Task 1: `PlanStep` gains `blocked`, `waitingOn` and `reason`

**Files:**

- Modify: `packages/contracts/src/threads/message-blocks.ts:123-132`
- Create: `packages/contracts/src/threads/plan-step.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { PlanStepSchema } from "./message-blocks.js";

describe("PlanStepSchema", () => {
  it("accepts a blocked step that names who it waits on and why", () => {
    expect(
      PlanStepSchema.safeParse({
        content: "Run the auth tests",
        status: "blocked",
        waitingOn: { kind: "user" },
        reason: "Needs the test login",
      }).success,
    ).toBe(true);
    expect(
      PlanStepSchema.safeParse({
        content: "Compare prices",
        status: "blocked",
        waitingOn: { kind: "bot", botId: "bot_scout" },
        reason: "Waiting on Scout's research",
      }).success,
    ).toBe(true);
  });

  it("rejects a blocked step without waitingOn or reason", () => {
    expect(
      PlanStepSchema.safeParse({ content: "x", status: "blocked", reason: "why" }).success,
    ).toBe(false);
    expect(
      PlanStepSchema.safeParse({ content: "x", status: "blocked", waitingOn: { kind: "user" } })
        .success,
    ).toBe(false);
  });

  it("rejects waitingOn or reason on a step that is not blocked", () => {
    expect(
      PlanStepSchema.safeParse({ content: "x", status: "pending", reason: "why" }).success,
    ).toBe(false);
    expect(
      PlanStepSchema.safeParse({ content: "x", status: "completed", waitingOn: { kind: "user" } })
        .success,
    ).toBe(false);
  });

  it("caps the reason at 120 characters", () => {
    expect(
      PlanStepSchema.safeParse({
        content: "x",
        status: "blocked",
        waitingOn: { kind: "user" },
        reason: "r".repeat(121),
      }).success,
    ).toBe(false);
  });
});
```

- [ ] **Step 2: Run it and check it fails**

Run: `pnpm vitest run packages/contracts/src/threads/plan-step.test.ts`
Expected: FAIL. The blocked cases are rejected, because `blocked` is not a status yet.

- [ ] **Step 3: Change the schema**

Replace lines 123-132 of `message-blocks.ts` with:

```ts
/** A task list a bot keeps while it works through several steps (see update_plan). */
export const PLAN_MAX_STEPS = 12;
export const PLAN_STEP_MAX_LENGTH = 200;
export const PLAN_BLOCKED_REASON_MAX_LENGTH = 120;
export const PlanStepStatus = z.enum(["pending", "in_progress", "completed", "blocked"]);
export type PlanStepStatus = z.infer<typeof PlanStepStatus>;
/** Who a blocked step waits on: the user, or another bot in the same space. */
export const PlanWaitingOn = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user") }),
  z.object({ kind: z.literal("bot"), botId: z.string().min(1) }),
]);
export type PlanWaitingOn = z.infer<typeof PlanWaitingOn>;
export const PlanStepSchema = z
  .object({
    content: z.string().max(PLAN_STEP_MAX_LENGTH),
    status: PlanStepStatus,
    waitingOn: PlanWaitingOn.optional(),
    reason: z.string().min(1).max(PLAN_BLOCKED_REASON_MAX_LENGTH).optional(),
  })
  .refine(
    (step) =>
      step.status === "blocked"
        ? step.waitingOn !== undefined && step.reason !== undefined
        : step.waitingOn === undefined && step.reason === undefined,
    { message: "A blocked step needs waitingOn and reason; other steps carry neither" },
  );
export type PlanStep = z.infer<typeof PlanStepSchema>;
```

- [ ] **Step 4: Run the test and the contracts package**

Run: `pnpm vitest run packages/contracts/src/threads/plan-step.test.ts && pnpm vitest run packages/contracts`
Expected: PASS. If something used `PlanStepSchema.shape` or `.extend`, typecheck will show it in the next step. Change such a use to the plain object before `.refine`.

- [ ] **Step 5: Typecheck and commit**

Run: `pnpm check`
Expected: no errors. Fix any exhaustive `switch` over `PlanStepStatus` it reports by adding a `blocked` branch: label "Blocked" in UI code, or the same handling as `pending` elsewhere.

```bash
git add packages/contracts/src/threads/message-blocks.ts packages/contracts/src/threads/plan-step.test.ts
git commit -m "Let a task list step be blocked on the user or another bot"
```

---

### Task 2: `nextPlan` keeps and validates the new fields, and an empty list clears

**Files:**

- Modify: `packages/core/src/messages/plan-steps.ts`
- Modify: `packages/core/src/messages/plan-steps.test.ts`

- [ ] **Step 1: Write the failing tests**

In `plan-steps.test.ts`, replace the case `"rejects an empty or oversized plan"` with these, and add the rest inside `describe("nextPlan", ...)`:

```ts
it("an empty list clears the plan", () => {
  expect(nextPlan(plan, { items: [] })).toEqual([]);
});

it("rejects an oversized plan", () => {
  expect(() =>
    nextPlan([], {
      items: Array.from({ length: 13 }, (_, i) => ({
        content: `s${i}`,
        status: "pending" as const,
      })),
    }),
  ).toThrow();
});

it("keeps who a blocked step waits on and why", () => {
  const next = nextPlan(
    [],
    {
      items: [
        {
          content: "Compare prices",
          status: "blocked",
          waitingOn: { kind: "bot", botId: "b2" },
          reason: "Scout is researching",
        },
      ],
    },
    { botIds: new Set(["b2"]) },
  );
  expect(next).toEqual([
    {
      content: "Compare prices",
      status: "blocked",
      waitingOn: { kind: "bot", botId: "b2" },
      reason: "Scout is researching",
    },
  ]);
});

it("rejects a blocked step without a reason", () => {
  expect(() =>
    nextPlan([], { items: [{ content: "x", status: "blocked", waitingOn: { kind: "user" } }] }),
  ).toThrow("waitingOn");
});

it("rejects waiting on a bot that is not another bot in the space", () => {
  expect(() =>
    nextPlan(
      [],
      {
        items: [
          {
            content: "x",
            status: "blocked",
            waitingOn: { kind: "bot", botId: "nope" },
            reason: "r",
          },
        ],
      },
      { botIds: new Set(["b2"]) },
    ),
  ).toThrow("another bot in this space");
});

it("advance leaves a blocked step as it is", () => {
  const blocked = [
    {
      content: "Ask the user",
      status: "blocked" as const,
      waitingOn: { kind: "user" as const },
      reason: "Needs a date",
    },
    { content: "Book it", status: "pending" as const },
  ];
  expect(nextPlan(blocked, { advance: true })[0]).toEqual(blocked[0]);
});
```

Add to the `planBlockFromPayload` tests (create a `describe("planBlockFromPayload", ...)` if there is none):

```ts
it("keeps a blocked step's waitingOn and reason", () => {
  const step = { content: "x", status: "blocked", waitingOn: { kind: "user" }, reason: "r" };
  expect(planBlockFromPayload({ steps: [step] }).steps).toEqual([step]);
});
```

Import `planBlockFromPayload` at the top if the file does not already.

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run packages/core/src/messages/plan-steps.test.ts`
Expected: FAIL. An empty list throws, `nextPlan` takes no third argument, and the new fields are dropped.

- [ ] **Step 3: Implement**

In `plan-steps.ts`, change the import and `nextPlan`, and replace `planBlockFromPayload`'s body:

```ts
import type { PlanStep } from "@rakazo/contracts";
import {
  PLAN_MAX_STEPS,
  PLAN_STEP_MAX_LENGTH,
  PlanStepSchema,
  PlanStepStatus,
} from "@rakazo/contracts";

/** What an update may check beyond the list itself. */
export type PlanOptions = {
  /** The other bots in the space a step may wait on; unchecked when absent (scripted runs). */
  botIds?: ReadonlySet<string>;
};

/**
 * The task list after one update_plan call. A new list replaces the old one whole, and an empty
 * one clears it; `advance` completes the step in progress and starts the next pending one. A list
 * the box cannot show throws, and the message is what the model reads back.
 */
export function nextPlan(
  current: readonly PlanStep[],
  update: PlanUpdate,
  options: PlanOptions = {},
): PlanStep[] {
  if ("items" in update) {
    if (update.items.length === 0) return [];
    const items = update.items.map((step) => {
      const { content, status, waitingOn, reason } = (step ?? {}) as Record<string, unknown>;
      return {
        content: typeof content === "string" ? content.trim() : "",
        status,
        ...(waitingOn === undefined ? {} : { waitingOn }),
        ...(typeof reason === "string" ? { reason: reason.trim() } : {}),
      };
    });
    if (items.length > PLAN_MAX_STEPS) throw new Error(`A plan needs 1 to ${PLAN_MAX_STEPS} steps`);
    if (items.some((step) => !step.content || step.content.length > PLAN_STEP_MAX_LENGTH))
      throw new Error(
        `Every plan step needs a description of at most ${PLAN_STEP_MAX_LENGTH} characters`,
      );
    if (items.some((step) => !PlanStepStatus.safeParse(step.status).success))
      throw new Error(`Each plan step's status is one of ${PlanStepStatus.options.join(", ")}`);
    if (items.filter((step) => step.status === "in_progress").length > 1)
      throw new Error("A plan can have only one step in progress");
    const steps = items.map((step) => {
      const parsed = PlanStepSchema.safeParse(step);
      if (!parsed.success)
        throw new Error(
          'A blocked step needs waitingOn ({"kind":"user"} or {"kind":"bot","botId":"..."}) and a reason of at most 120 characters; other steps carry neither',
        );
      return parsed.data;
    });
    for (const step of steps) {
      if (
        step.waitingOn?.kind === "bot" &&
        options.botIds &&
        !options.botIds.has(step.waitingOn.botId)
      )
        throw new Error("waitingOn.botId must be another bot in this space");
    }
    return steps;
  }
  if (current.length === 0)
    throw new Error("There is no plan to advance yet; send the whole plan as items first");
  const steps = current.map((step) => ({ ...step }));
  const active = steps.findIndex((step) => step.status === "in_progress");
  if (active >= 0) steps[active] = { ...steps[active]!, status: "completed" };
  const next = steps.findIndex((step) => step.status === "pending");
  if (next >= 0) steps[next] = { ...steps[next]!, status: "in_progress" };
  return steps;
}
```

```ts
/** A `thread.plan` event's steps as a block. Live payloads are not validated, so bad steps drop. */
export function planBlockFromPayload(payload: Record<string, unknown>): {
  kind: "plan";
  steps: PlanStep[];
} {
  const steps = Array.isArray(payload.steps) ? payload.steps : [];
  return {
    kind: "plan",
    steps: steps.flatMap((step: unknown) => {
      const parsed = PlanStepSchema.safeParse(step);
      return parsed.success ? [parsed.data] : [];
    }),
  };
}
```

- [ ] **Step 4: Run the tests**

Run: `pnpm vitest run packages/core/src/messages/plan-steps.test.ts`
Expected: PASS. All the old cases still pass, except the replaced empty-list case.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/messages/plan-steps.ts packages/core/src/messages/plan-steps.test.ts
git commit -m "Keep blocked steps in task list updates and let an empty update clear the list"
```

---

### Task 3: Runtimes check a waited-on bot against the space's bots

**Files:**

- Modify: `packages/adapter-kit/src/types.ts` (`AgentRunRequest`, next to `plan?: readonly PlanStep[]` around line 784)
- Modify: `packages/adapters/src/runtime/pi/tools/pi-runtime-tools.ts:836-837` (`ToolHost`)
- Modify: `packages/adapters/src/runtime/pi/tools/pi-runtime-plan.ts`
- Modify: `packages/adapters/src/runtime/pi/pi-runtime.ts:326`, `packages/adapters/src/runtime/acp/acp-runtime.ts:828`, `packages/adapters/src/runtime/scripted-runtime.ts:94-107`
- Modify: `packages/adapters/src/runs/turn/run-model-turn.ts` (the request built around line 330)
- Test: `packages/adapters/src/runtime/pi/pi-runtime-plan.test.ts`

- [ ] **Step 1: Write the failing test**

In `pi-runtime-plan.test.ts`, the request passes `plan: [...]` at line 103. Copy the existing case that sends one `update_plan` call through the runtime and change it to:

```ts
it("rejects a step waiting on a bot outside the space", async () => {
  fakeAgentState.args = {
    items: [
      {
        content: "Compare",
        status: "blocked",
        waitingOn: { kind: "bot", botId: "other" },
        reason: "r",
      },
    ],
  };
  // Build and run the request exactly as the neighbouring case does, adding:
  //   planBotIds: ["b2"],
  expect(fakeAgentState.outcome?.error).toContain("another bot in this space");
});
```

The only lines that differ from the neighbouring case are `fakeAgentState.args`, `planBotIds: ["b2"]` in the request, and the assertion. Copy the rest of the neighbour's body as it is.

- [ ] **Step 2: Run it and check it fails**

Run: `pnpm vitest run packages/adapters/src/runtime/pi/pi-runtime-plan.test.ts`
Expected: FAIL. The step is accepted, or there is a type error on `planBotIds`.

- [ ] **Step 3: Implement**

`adapter-kit/src/types.ts`, in `AgentRunRequest` under `plan?`:

```ts
  /** The other unarchived bots in the space, which a blocked task list step may wait on. */
  planBotIds?: readonly string[];
```

`pi-runtime-tools.ts`, in `ToolHost` under `plan: PlanStep[];`:

```ts
  /** The bots a blocked step may wait on (see AgentRunRequest.planBotIds). */
  planBotIds?: ReadonlySet<string>;
```

`pi-runtime-plan.ts`:

```ts
export function runUpdatePlan(
  host: Pick<ToolHost, "plan" | "planBotIds" | "queue">,
  args: Record<string, unknown>,
): AgentToolResult<unknown> {
  host.plan = nextPlan(host.plan, planUpdateFromArgs(args), { botIds: host.planBotIds });
  host.queue.push({ type: "plan", steps: host.plan.map((step) => ({ ...step })) });
  return { content: [{ type: "text", text: "Plan updated." }], details: args };
}
```

`pi-runtime.ts:326` and `acp-runtime.ts:828`, next to `plan: request.plan ? ... : []`:

```ts
          planBotIds: request.planBotIds ? new Set(request.planBotIds) : undefined,
```

`scripted-runtime.ts`, in the `update_plan` branch at line 106:

```ts
plan = nextPlan(plan, planUpdateFromArgs(call.args), {
  botIds: request.planBotIds ? new Set(request.planBotIds) : undefined,
});
```

`run-model-turn.ts`: before the request object is built, load the ids. Use the names this file already has for the Prisma client and the run; they are `deps` and `run` in the surrounding code.

```ts
const planBotIds = (
  await deps.prisma.bot.findMany({
    where: { spaceId: run.spaceId, archivedAt: null, id: { not: run.botId } },
    select: { id: true },
  })
).map((bot) => bot.id);
```

In the request object, next to the `...(state.reply.plan?.length ? { plan: state.reply.plan } : {})` line:

```ts
    planBotIds,
```

- [ ] **Step 4: Run the tests and the typecheck**

Run: `pnpm vitest run packages/adapters/src/runtime && pnpm check`
Expected: PASS and no type errors.

- [ ] **Step 5: Commit**

```bash
git add packages/adapter-kit/src/types.ts packages/adapters/src/runtime packages/adapters/src/runs/turn/run-model-turn.ts
git commit -m "Check that a blocked step waits on another bot in the space"
```

---

### Task 4: The `update_plan` tool description and schema

**Files:**

- Modify: `packages/adapters/src/tools/builtin-conversation.tool-definition.ts:172-197`
- Test: `packages/adapters/src/tools/builtin-tool-bridge.test.ts:81` (the byte budget)

- [ ] **Step 1: Run the eval baseline first (prompt change)**

Task 13 adds the `plans` eval suite. If Task 13 is not done yet, do its Steps 1-3 now. Then run the baseline on this commit, before changing the tool:

Run: `pnpm test:evals --suite plans --out /tmp/plans-before.json`
If the CLI has no `--out` flag, use whatever output flag `packages/testkit/src/cli/evals.ts` defines (`grep -n "options:" -A25` in that file). Expected: the blocked cases fail, because the tool can't express them yet.

- [ ] **Step 2: Change the definition**

Replace the `update_plan` entry with:

```ts
  {
    name: "update_plan",
    description:
      "Show the user a short task list for work that takes several steps, and keep it current. Send the whole plan as `items` when you start or when it changes, then `advance` as each step finishes. Keep exactly one step in progress while working and none when done. Mark a step `blocked` when it waits on the user or another bot, with `waitingOn` and a short `reason`; when you end a turn with a question, block the step that needs the answer on the user. Send an empty `items` list to drop the plan when the user says to stop.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          maxItems: PLAN_MAX_STEPS,
          items: {
            type: "object",
            properties: {
              content: { type: "string", minLength: 1, maxLength: PLAN_STEP_MAX_LENGTH },
              status: { type: "string", enum: PlanStepStatus.options },
              waitingOn: {
                type: "object",
                properties: {
                  kind: { type: "string", enum: ["user", "bot"] },
                  botId: { type: "string" },
                },
                required: ["kind"],
              },
              reason: { type: "string", minLength: 1, maxLength: PLAN_BLOCKED_REASON_MAX_LENGTH },
            },
            required: ["content", "status"],
          },
        },
        advance: { type: "boolean" },
      },
    },
  },
```

Add `PLAN_BLOCKED_REASON_MAX_LENGTH` to this file's `@rakazo/contracts` import.

- [ ] **Step 3: Run the tool tests**

Run: `pnpm vitest run packages/adapters/src/tools`
Expected: `builtin-tool-bridge.test.ts` fails on the byte budget (`toBeLessThanOrEqual(39_276)`). Read the measured size from the failure and set the budget to exactly that number. That's how earlier prompt changes raised it. Re-run until it passes. If a behavior-fingerprint test fails, update it the way `docs/prompts.md` describes.

- [ ] **Step 4: Commit**

```bash
git add packages/adapters/src/tools
git commit -m "Describe blocked steps and clearing in update_plan"
```

---

### Task 5: Database: the run's root and the `task_lists` table

**Files:**

- Modify: `packages/db/prisma/schema.prisma` (models `Run` at line 1390, `Bot` at 1076, `Thread` at 1222)
- Create: `packages/db/prisma/migrations/20270106120000_task_lists/migration.sql`
- Test: `packages/db/src/threads/task-lists.postgres.test.ts` (Task 7 adds the list cases; this task adds the root cases)

- [ ] **Step 1: Change the Prisma schema**

In `model Run`, after `delegatedFromRunId String?`:

```prisma
  /// The owner's message this run's work serves; null when nothing the owner wrote started it.
  /// Filled by the runs_set_root_message trigger, or copied from the sender's run in hand-off code.
  rootMessageId        String?
```

Next to the other `@@index` lines of `Run`:

```prisma
  @@index([rootMessageId, botId])
```

Add a new model after `model Run { ... }`:

```prisma
/// A bot's task list for its work in one chat, carried across its turns until it is done or
/// cleared. One open list per bot and thread (partial unique index in SQL).
model TaskList {
  id            String   @id @default(cuid())
  spaceId       String
  botId         String
  bot           Bot      @relation(fields: [botId], references: [id], onDelete: Cascade)
  threadId      String
  thread        Thread   @relation(fields: [threadId], references: [id], onDelete: Cascade)
  /// The root of the latest run that carried this list (see Run.rootMessageId).
  rootMessageId String
  /// Redacted PlanStep[], sealed like message blocks.
  steps         Json
  /// open, done or cleared.
  state         String
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  @@index([botId, threadId, state])
  @@map("task_lists")
}
```

In `model Bot` and `model Thread`, add the back-relation next to their other list relations:

```prisma
  taskLists            TaskList[]
```

- [ ] **Step 2: Write the migration**

`packages/db/prisma/migrations/20270106120000_task_lists/migration.sql`:

```sql
-- Additive: a run's root message and the task lists bots carry across turns. The previous
-- release neither reads nor writes either, and the trigger only fills a column it ignores.
ALTER TABLE "runs" ADD COLUMN "rootMessageId" TEXT;
CREATE INDEX "runs_rootMessageId_botId_idx" ON "runs"("rootMessageId", "botId");

-- The root of a run the owner started, a retry, or a helper's result. Runs another bot's work
-- starts (bot messages, group hand-offs) copy the sender's root in code, which this keeps.
CREATE OR REPLACE FUNCTION set_run_root_message() RETURNS trigger
LANGUAGE plpgsql AS $root$
BEGIN
  IF NEW."rootMessageId" IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.trigger IN ('user', 'follow_up') AND NEW."sourceMessageId" IS NOT NULL THEN
    SELECT m.id INTO NEW."rootMessageId" FROM "messages" m
    WHERE m.id = NEW."sourceMessageId" AND m."authorUserId" = NEW."userId";
  END IF;
  IF NEW."rootMessageId" IS NULL AND NEW."retryOfRunId" IS NOT NULL THEN
    SELECT r."rootMessageId" INTO NEW."rootMessageId" FROM "runs" r WHERE r.id = NEW."retryOfRunId";
  END IF;
  -- A helper's result names the helper run; the helper has no root, its parent does.
  IF NEW."rootMessageId" IS NULL AND NEW.trigger = 'helper_result' AND NEW."delegatedFromRunId" IS NOT NULL THEN
    SELECT COALESCE(r."rootMessageId", p."rootMessageId") INTO NEW."rootMessageId"
    FROM "runs" r LEFT JOIN "runs" p ON p.id = r."delegatedFromRunId"
    WHERE r.id = NEW."delegatedFromRunId";
  END IF;
  RETURN NEW;
END;
$root$;
DROP TRIGGER IF EXISTS runs_set_root_message ON runs;
CREATE TRIGGER runs_set_root_message BEFORE INSERT ON runs
FOR EACH ROW EXECUTE FUNCTION set_run_root_message();

CREATE TABLE "task_lists" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "threadId" TEXT NOT NULL REFERENCES "threads"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "rootMessageId" TEXT NOT NULL,
  "steps" JSONB NOT NULL,
  "state" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "task_lists_botId_threadId_state_idx" ON "task_lists"("botId", "threadId", "state");
-- One open list per bot and chat. Prisma cannot express a partial unique index.
CREATE UNIQUE INDEX "task_lists_open_bot_thread_key" ON "task_lists"("botId", "threadId")
  WHERE "state" = 'open';

ALTER TABLE "task_lists" ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_lists_system ON "task_lists" USING ((SELECT app_rls_bypass()));
CREATE POLICY task_lists_tenant ON "task_lists"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
```

- [ ] **Step 3: Generate and check the migration rules**

Run: `pnpm db:generate && pnpm vitest run packages/db/src/database && pnpm checks`
Expected: PASS. If `migration-safety.test.ts` or a check flags the new table (for example a list of tables with row security), add `task_lists` where the failure points, following how `page_apps` was added.

- [ ] **Step 4: Write the root trigger test**

In `packages/db/src/threads/task-lists.postgres.test.ts` (new file), use the fixture pattern of `packages/db/src/runs/run-history.postgres.test.ts` lines 1-60: `describePostgres`, `createDb`, `asSystem`, a user, a space, a bot and a thread. Then add:

```ts
it("gives a run the owner's message as its root", async () => {
  const message = await system.message.create({
    data: { threadId, seq: 9001, role: "user", blocks: [], authorUserId: userId },
  });
  const run = await createRun({ trigger: "user", sourceMessageId: message.id });
  expect(run.rootMessageId).toBe(message.id);
});

it("gives no root to a message nobody owns", async () => {
  const message = await system.message.create({
    data: { threadId, seq: 9002, role: "user", blocks: [] },
  });
  const run = await createRun({ trigger: "bot_message", sourceMessageId: message.id });
  expect(run.rootMessageId).toBeNull();
});

it("gives a retry the failed run's root", async () => {
  const failed = await createRun({ trigger: "bot_message", rootMessageId: "root_1" });
  const retry = await createRun({ trigger: "bot_message", retryOfRunId: failed.id });
  expect(retry.rootMessageId).toBe("root_1");
});

it("gives a helper's result its parent's root", async () => {
  const parent = await createRun({ trigger: "user", rootMessageId: "root_2" });
  const helper = await createRun({ trigger: "helper", delegatedFromRunId: parent.id });
  const result = await createRun({ trigger: "helper_result", delegatedFromRunId: helper.id });
  expect(helper.rootMessageId).toBeNull();
  expect(result.rootMessageId).toBe("root_2");
});
```

with a local helper:

```ts
async function createRun(data: Partial<Prisma.RunUncheckedCreateInput> & { trigger: string }) {
  const task = await system.task.create({
    data: { spaceId, botId, threadId, userId, prompt: "x", status: "queued" },
  });
  return system.run.create({
    data: { spaceId, botId, threadId, userId, taskId: task.id, status: "queued", ...data },
  });
}
```

Pick `seq` values that the fixture's own messages don't use.

- [ ] **Step 5: Run it against Postgres**

Run: `VERIFY_DATABASE=1 DATABASE_URL=<local db url> pnpm vitest run packages/db/src/threads/task-lists.postgres.test.ts`
Expected: PASS. Without a database it is skipped; say so in the task report.

- [ ] **Step 6: Commit**

```bash
git add packages/db/prisma packages/db/src/threads/task-lists.postgres.test.ts packages/db/src/generated
git commit -m "Record the message a run's work serves and add carried task lists"
```

Leave out `packages/db/src/generated` if it is git-ignored (`git check-ignore -q packages/db/src/generated && echo ignored`).

---

### Task 6: Seal `task_lists.steps` like other chat content

**Files:**

- Modify: `packages/db/src/encryption/content-keys.ts:156-166`, and the two maps that list `events` (around lines 192 and 217)
- Modify: `packages/db/src/encryption/content-encryption.ts:60` (`ENCRYPTED_MODELS`)

- [ ] **Step 1: Add the model**

`content-keys.ts`: add `| "task_lists"` to `SpaceSource`. In the owner-column map next to `events: "threadId",` add `task_lists: "threadId",`. In the row-context query map next to the `events` query add:

```ts
  task_lists: `SELECT "spaceId", "threadId" AS owner FROM task_lists WHERE id = $1`,
```

`content-encryption.ts`, in `ENCRYPTED_MODELS` after `Event`:

```ts
  /** A bot's carried task list: its own notes on the user's request. */
  TaskList: {
    table: "task_lists",
    fields: { steps: { plainKeys: NO_PLAINTEXT_KEYS } },
    space: { column: "spaceId" },
    ownerRelation: "thread",
  },
```

- [ ] **Step 2: Run the encryption tests**

Run: `pnpm vitest run packages/db/src/encryption && pnpm check`
Expected: PASS. If a test lists every encrypted table, or a `content-migration.ts` entry is required for each model, add `task_lists` the same way `events` is listed.

- [ ] **Step 3: Commit**

```bash
git add packages/db/src/encryption
git commit -m "Seal carried task lists like other chat content"
```

---

### Task 7: Database functions for task lists

**Files:**

- Create: `packages/db/src/threads/task-lists.ts`
- Modify: `packages/db/src/index.ts` (export it next to the other `./threads/` exports)
- Create: `packages/db/src/threads/task-lists.test.ts`
- Modify: `packages/db/src/threads/task-lists.postgres.test.ts`

- [ ] **Step 1: Write the failing unit test**

`task-lists.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { taskListState } from "./task-lists.js";

describe("taskListState", () => {
  it("an empty list is cleared", () => {
    expect(taskListState([])).toBe("cleared");
  });

  it("a fully completed list is done", () => {
    expect(taskListState([{ content: "a", status: "completed" }])).toBe("done");
  });

  it("anything left, blocked included, keeps it open", () => {
    expect(
      taskListState([
        { content: "a", status: "completed" },
        { content: "b", status: "blocked", waitingOn: { kind: "user" }, reason: "r" },
      ]),
    ).toBe("open");
  });
});
```

- [ ] **Step 2: Run it and check it fails**

Run: `pnpm vitest run packages/db/src/threads/task-lists.test.ts`
Expected: FAIL. Module not found.

- [ ] **Step 3: Implement**

`packages/db/src/threads/task-lists.ts`:

```ts
import type { PlanStep } from "@rakazo/contracts";
import { PlanStepSchema } from "@rakazo/contracts";
import { z } from "zod";
import {
  JsonColumnMismatchError,
  readJsonColumn,
  reportJsonColumnOnce,
} from "../database/json-column.js";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";

export type TaskListState = "open" | "done" | "cleared";

const StepsSchema = z.array(PlanStepSchema);

/** What a list's steps make it: an empty list is dropped, a fully completed one is done. */
export function taskListState(steps: readonly PlanStep[]): TaskListState {
  if (steps.length === 0) return "cleared";
  return steps.every((step) => step.status === "completed") ? "done" : "open";
}

type Db = PrismaClient | Prisma.TransactionClient;

/** The bot's open list in this chat. A row that fails its schema is reported and left out. */
export async function loadOpenTaskList(db: Db, botId: string, threadId: string) {
  const row = await db.taskList.findFirst({
    where: { botId, threadId, state: "open" },
    select: { id: true, steps: true, rootMessageId: true },
  });
  if (!row) return null;
  const at = { table: "task_lists", column: "steps", id: row.id };
  try {
    return {
      id: row.id,
      rootMessageId: row.rootMessageId,
      steps: readJsonColumn(StepsSchema, row.steps, at, "reject"),
    };
  } catch (error) {
    if (!(error instanceof JsonColumnMismatchError)) throw error;
    reportJsonColumnOnce("Task list steps do not match their schema; not carried", at);
    return null;
  }
}

/**
 * The bot's list for this chat after an update_plan call: the open list is replaced, or a new
 * one starts. A cleared update with no open list writes nothing.
 */
export async function saveTaskList(
  tx: Prisma.TransactionClient,
  input: {
    spaceId: string;
    botId: string;
    threadId: string;
    rootMessageId: string;
    steps: PlanStep[];
  },
): Promise<void> {
  const state = taskListState(input.steps);
  const open = await tx.taskList.findFirst({
    where: { botId: input.botId, threadId: input.threadId, state: "open" },
    select: { id: true },
  });
  if (open) {
    await tx.taskList.update({
      where: { id: open.id },
      data: { steps: input.steps, state, rootMessageId: input.rootMessageId },
    });
    return;
  }
  if (state === "cleared") return;
  await tx.taskList.create({ data: { ...input, steps: input.steps, state } });
}

/** A later run picks up the open list: it now serves that run's root. */
export async function carryTaskList(db: Db, listId: string, rootMessageId: string): Promise<void> {
  await db.taskList.update({ where: { id: listId }, data: { rootMessageId } });
}
```

Check the exact export names in `packages/db/src/database/json-column.ts` (`JsonColumnMismatchError`, `readJsonColumn` and `reportJsonColumnOnce` are at lines 11, 53 and 70) and match the `row` argument shape `readJsonColumn` expects there. In `packages/db/src/index.ts` add:

```ts
export * from "./threads/task-lists.js";
```

- [ ] **Step 4: Add the Postgres cases**

Append to `task-lists.postgres.test.ts`:

```ts
it("keeps one open list per bot and chat, replaced on each save", async () => {
  await system.$transaction((tx) =>
    saveTaskList(tx, {
      spaceId,
      botId,
      threadId,
      rootMessageId: "root_a",
      steps: [{ content: "a", status: "pending" }],
    }),
  );
  await system.$transaction((tx) =>
    saveTaskList(tx, {
      spaceId,
      botId,
      threadId,
      rootMessageId: "root_b",
      steps: [{ content: "b", status: "in_progress" }],
    }),
  );
  const open = await loadOpenTaskList(system, botId, threadId);
  expect(open?.steps).toEqual([{ content: "b", status: "in_progress" }]);
  expect(open?.rootMessageId).toBe("root_b");
  expect(await system.taskList.count({ where: { botId, threadId } })).toBe(1);
});

it("closes the list when it is done or cleared", async () => {
  await system.$transaction((tx) =>
    saveTaskList(tx, { spaceId, botId, threadId, rootMessageId: "root_b", steps: [] }),
  );
  expect(await loadOpenTaskList(system, botId, threadId)).toBeNull();
});

it("stores the steps sealed", async () => {
  await system.$transaction((tx) =>
    saveTaskList(tx, {
      spaceId,
      botId,
      threadId,
      rootMessageId: "root_c",
      steps: [{ content: "secret plan", status: "pending" }],
    }),
  );
  const raw = await system.$queryRaw<
    Array<{ steps: unknown }>
  >`SELECT steps FROM task_lists WHERE "botId" = ${botId} AND state = 'open'`;
  expect(JSON.stringify(raw[0]?.steps)).not.toContain("secret plan");
});
```

Order matters: the second case closes the list the first opened. Import `saveTaskList` and `loadOpenTaskList` from `./task-lists.js`.

- [ ] **Step 5: Run**

Run: `pnpm vitest run packages/db/src/threads/task-lists.test.ts` (PASS), then the Postgres file with `VERIFY_DATABASE=1` as in Task 5 Step 5.

- [ ] **Step 6: Commit**

```bash
git add packages/db/src/threads/task-lists.ts packages/db/src/threads/task-lists.test.ts packages/db/src/threads/task-lists.postgres.test.ts packages/db/src/index.ts
git commit -m "Save, load and carry a bot's open task list"
```

---

### Task 8: A run started by another bot's work copies that bot's root

**Files:**

- Create: `packages/adapters/src/runs/lifecycle/run-root.ts`, `run-root.test.ts`
- Modify: `packages/adapters/src/messaging/bot-messages.ts` (run param type at 100-107, `DelegatedRun` at 363-370, `tx.run.create` at 296)
- Modify: `packages/adapters/src/bots/group-handoff.ts` (run param at 27-33, `tx.run.create` at 190)

- [ ] **Step 1: Write the failing test**

`run-root.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { inheritedRoot } from "./run-root.js";

describe("inheritedRoot", () => {
  it("uses the root the sender's run already carries", async () => {
    const findUnique = vi.fn();
    expect(
      await inheritedRoot({ run: { findUnique } } as never, { id: "r1", rootMessageId: "m1" }),
    ).toBe("m1");
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("reads it when the caller passed a run without it", async () => {
    const findUnique = vi.fn().mockResolvedValue({ rootMessageId: "m2" });
    expect(await inheritedRoot({ run: { findUnique } } as never, { id: "r1" })).toBe("m2");
  });

  it("keeps a run with no root rootless", async () => {
    const findUnique = vi.fn().mockResolvedValue({ rootMessageId: null });
    expect(await inheritedRoot({ run: { findUnique } } as never, { id: "r1" })).toBeNull();
  });
});
```

- [ ] **Step 2: Run it and check it fails**

Run: `pnpm vitest run packages/adapters/src/runs/lifecycle/run-root.test.ts`
Expected: FAIL. Module not found.

- [ ] **Step 3: Implement**

`run-root.ts`:

```ts
import type { Prisma } from "@rakazo/db";

/** The root a run started by this one's work inherits (see Run.rootMessageId). */
export async function inheritedRoot(
  tx: Pick<Prisma.TransactionClient, "run">,
  run: { id: string; rootMessageId?: string | null },
): Promise<string | null> {
  if (run.rootMessageId !== undefined) return run.rootMessageId;
  const row = await tx.run.findUnique({ where: { id: run.id }, select: { rootMessageId: true } });
  return row?.rootMessageId ?? null;
}
```

`bot-messages.ts`: add `rootMessageId?: string | null;` to the `run` parameter type of `messageBot` and to `DelegatedRun`. In the `tx.run.create` at line 296, add to `data`:

```ts
            rootMessageId: await inheritedRoot(tx, run),
```

`group-handoff.ts`: add `rootMessageId?: string | null;` to the `run` parameter type, and in the `tx.run.create` at line 190, add to `data`:

```ts
        rootMessageId: await inheritedRoot(tx, run),
```

Import `inheritedRoot` from `../runs/lifecycle/run-root.js` in both files.

- [ ] **Step 4: Run the tests**

Run: `pnpm vitest run packages/adapters/src/runs/lifecycle/run-root.test.ts packages/adapters/src/messaging packages/adapters/src/bots && pnpm check`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/adapters/src/runs/lifecycle/run-root.ts packages/adapters/src/runs/lifecycle/run-root.test.ts packages/adapters/src/messaging/bot-messages.ts packages/adapters/src/bots/group-handoff.ts
git commit -m "Let work handed to another bot keep the owner's message it serves"
```

---

### Task 9: `update_plan` saves the list with its event

**Files:**

- Modify: `packages/adapters/src/runs/turn/run-turn.ts:388-405` (`publishPlan`) and its imports (lines 1-30)
- Test: the test file that covers `publishPlan`. Find it with `grep -rln "thread.plan" packages/adapters/src/runs --include=*.test.ts`; if none fits, use `packages/adapters/src/runs/lifecycle/run-final-plan.test.ts` as the model for a new `run-turn-plan.test.ts`.

- [ ] **Step 1: Write the failing test**

Use the fake `ctx` and `deps` that `run-final-plan.test.ts` builds (it already fakes `deps.prisma.$transaction` and `appendEventInTransaction`). Add:

```ts
it("saves the list with the plan event when the run serves an owner's message", async () => {
  const ctx = fakeCtx({ run: { rootMessageId: "root_1", trigger: "user" } });
  await publishPlanForTest(ctx, { type: "plan", steps: [{ content: "a", status: "pending" }] });
  expect(saveTaskList).toHaveBeenCalledWith(expect.anything(), {
    spaceId: ctx.run.spaceId,
    botId: ctx.bot.id,
    threadId: ctx.thread.id,
    rootMessageId: "root_1",
    steps: [{ content: "a", status: "pending" }],
  });
});

it("saves no list for a run without a root", async () => {
  const ctx = fakeCtx({ run: { rootMessageId: null, trigger: "routine" } });
  await publishPlanForTest(ctx, { type: "plan", steps: [{ content: "a", status: "pending" }] });
  expect(saveTaskList).not.toHaveBeenCalled();
});

it("redacts secrets in a blocked step's reason", async () => {
  const ctx = fakeCtx({
    run: { rootMessageId: "root_1", trigger: "user" },
    secrets: ["sk-live-123"],
  });
  await publishPlanForTest(ctx, {
    type: "plan",
    steps: [
      { content: "a", status: "blocked", waitingOn: { kind: "user" }, reason: "key sk-live-123" },
    ],
  });
  expect(ctx.state.reply.plan?.[0]?.reason).not.toContain("sk-live-123");
});
```

`publishPlan` is module-private. Export it as `publishPlan` (one `export` keyword) and import that in the test; `publishPlanForTest` above is that function. Mock `saveTaskList` with `vi.mock("@rakazo/db", async (orig) => ({ ...(await orig()), saveTaskList: vi.fn() }))`, the way the neighbouring tests mock db functions.

- [ ] **Step 2: Run it and check it fails**

Expected: FAIL. `saveTaskList` is never called.

- [ ] **Step 3: Implement**

Replace `publishPlan`:

```ts
/** The bot's task list changed: show the new one under the reply, keep it for the saved one, and save the bot's list for this chat. */
export async function publishPlan(ctx: RunContext, event: RuntimeEvent<"plan">) {
  const { deps, run, runId, bot, thread } = ctx;
  const steps = event.steps.map((step) => ({
    ...step,
    // Redacted first, so the cap cannot leave part of a secret behind.
    content: redactSecrets(step.content, ctx.secrets).slice(0, PLAN_STEP_MAX_LENGTH),
    ...(step.reason === undefined
      ? {}
      : {
          reason: redactSecrets(step.reason, ctx.secrets).slice(0, PLAN_BLOCKED_REASON_MAX_LENGTH),
        }),
  }));
  ctx.state.reply.plan = steps;
  // A background run's chat rows stay hidden, so its list would show nowhere.
  if (isBackgroundRunTrigger(run.trigger)) return;
  const planEvent = {
    spaceId: run.spaceId,
    threadId: thread.id,
    botId: bot.id,
    type: "thread.plan" as const,
    runId,
    payload: { steps },
  };
  const rootMessageId = run.rootMessageId;
  if (!rootMessageId) {
    await deps.events.append(planEvent);
    return;
  }
  let seq: number;
  try {
    seq = await deps.prisma.$transaction(async (tx) => {
      await saveTaskList(tx, {
        spaceId: run.spaceId,
        botId: bot.id,
        threadId: thread.id,
        rootMessageId,
        steps,
      });
      const appended = await appendEventInTransaction(tx, {
        ...planEvent,
        lease: { owner: ctx.workerId, fence: ctx.fence },
      });
      return appended.seq;
    });
  } catch (error) {
    // A Stop or a newer attempt took the run first; finalizing decides what this attempt may still write.
    if (error instanceof RunHistoryWriteError) return;
    throw error;
  }
  await deps.events.notify(thread.id, seq);
}
```

Imports: add `PLAN_BLOCKED_REASON_MAX_LENGTH` to the `@rakazo/contracts` import, and `appendEventInTransaction` and `saveTaskList` to the `@rakazo/db` import (`RunHistoryWriteError` is already there). If `appendEventInTransaction` rejects the `type` literal, use the same object shape `run-final-plan.ts:53-66` passes.

- [ ] **Step 4: Run the tests**

Run: `pnpm vitest run packages/adapters/src/runs && pnpm check`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/adapters/src/runs/turn
git commit -m "Save a bot's task list for the chat with each update"
```

---

### Task 10: A new run picks up the open list

**Files:**

- Modify: `packages/adapters/src/runs/assembly/run-context.ts:166-168` (`ReplyState`)
- Modify: `packages/adapters/src/runs/lifecycle/run-progress.ts:44-96` (`createReplyState`)
- Test: `packages/adapters/src/runs/lifecycle/run-progress.test.ts` (create it if missing; build `deps` with a fake `prisma` that has `message.findMany` and `taskList`)

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it, vi } from "vitest";

vi.mock("@rakazo/db", async (orig) => ({
  ...(await orig()),
  loadOpenTaskList: vi.fn(),
  carryTaskList: vi.fn(),
}));

import { carryTaskList, loadOpenTaskList } from "@rakazo/db";
import { createReplyState } from "./run-progress.js";

const deps = { prisma: { message: { findMany: vi.fn().mockResolvedValue([]) } } } as never;
const run = (over: Record<string, unknown>) =>
  ({
    id: "run_2",
    botId: "b1",
    threadId: "t1",
    trigger: "user",
    rootMessageId: "root_2",
    startedAt: null,
    ...over,
  }) as never;

describe("createReplyState carrying the bot's list", () => {
  it("seeds the plan from the open list and moves it to this run's root", async () => {
    const steps = [
      { content: "a", status: "completed" },
      { content: "b", status: "pending" },
    ];
    vi.mocked(loadOpenTaskList).mockResolvedValue({
      id: "l1",
      rootMessageId: "root_1",
      steps,
    } as never);
    const reply = await createReplyState(deps, run({}), []);
    expect(reply.plan).toEqual(steps);
    expect(reply.carriedPlan).toEqual(steps);
    expect(carryTaskList).toHaveBeenCalledWith(expect.anything(), "l1", "root_2");
  });

  it("carries nothing into a run without a root or a helper", async () => {
    vi.mocked(loadOpenTaskList).mockClear();
    await createReplyState(deps, run({ rootMessageId: null }), []);
    await createReplyState(deps, run({ trigger: "helper" }), []);
    expect(loadOpenTaskList).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run it and check it fails**

Run: `pnpm vitest run packages/adapters/src/runs/lifecycle/run-progress.test.ts`
Expected: FAIL. `reply.plan` is undefined.

- [ ] **Step 3: Implement**

`run-context.ts`, in `ReplyState` after `plan?: PlanStep[];`:

```ts
  /** The open list this run picked up from the bot's earlier turns in this chat, shown once in its prompt. */
  carriedPlan?: PlanStep[];
```

`run-progress.ts`, at the end of `createReplyState` just before `return reply;`:

```ts
if (run.rootMessageId && !isBackgroundRunTrigger(run.trigger)) {
  const carried = await loadOpenTaskList(deps.prisma, run.botId, run.threadId);
  if (carried) {
    reply.plan = carried.steps;
    reply.carriedPlan = carried.steps;
    if (carried.rootMessageId !== run.rootMessageId)
      await carryTaskList(deps.prisma, carried.id, run.rootMessageId);
  }
}
```

Add `loadOpenTaskList` and `carryTaskList` to this file's `@rakazo/db` import and `isBackgroundRunTrigger` to its `@rakazo/core` import. `background-helpers.ts` uses `BACKGROUND_HELPER_TRIGGER`, and `isBackgroundRunTrigger` covers it.

On a resumed attempt, `restoreReply` (`run-context.ts:697`) runs after this and restores the paused turn's own plan, which stays correct.

- [ ] **Step 4: Run the tests**

Run: `pnpm vitest run packages/adapters/src/runs && pnpm check`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/adapters/src/runs/assembly/run-context.ts packages/adapters/src/runs/lifecycle/run-progress.ts packages/adapters/src/runs/lifecycle/run-progress.test.ts
git commit -m "Start a bot's turn from its open task list in the chat"
```

---

### Task 11: The per-turn note showing the carried list

**Files:**

- Create: `packages/adapters/src/runs/assembly/carried-plan.prompt.ts`, `carried-plan.prompt.test.ts`
- Modify: `packages/adapters/src/runs/assembly/run-assembly-context.ts:401-418` (the `prompt` array in `buildTurnPrompt`)

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { carriedPlanInstruction } from "./carried-plan.prompt.js";

describe("carriedPlanInstruction", () => {
  it("shows each step with its mark and a blocked step's reason", () => {
    const text = carriedPlanInstruction([
      { content: "Look at the code", status: "completed" },
      {
        content: "Run the auth tests",
        status: "blocked",
        waitingOn: { kind: "user" },
        reason: "Needs the test login",
      },
      { content: "Open the PR", status: "pending" },
    ]);
    expect(text).toContain("[x] Look at the code");
    expect(text).toContain("[blocked] Run the auth tests (Needs the test login)");
    expect(text).toContain("[ ] Open the PR");
    expect(text.startsWith("<task_list>")).toBe(true);
    expect(text.endsWith("</task_list>")).toBe(true);
  });
});
```

- [ ] **Step 2: Run it and check it fails**

Expected: FAIL. Module not found.

- [ ] **Step 3: Implement**

`carried-plan.prompt.ts`:

```ts
import type { PlanStep } from "@rakazo/contracts";

const MARKS: Record<PlanStep["status"], string> = {
  completed: "[x]",
  in_progress: "[>]",
  pending: "[ ]",
  blocked: "[blocked]",
};

/** The task list a run carries from the bot's earlier turns in this chat. Per turn, after the cached prefix. */
export function carriedPlanInstruction(steps: readonly PlanStep[]): string {
  return [
    "<task_list>",
    "Your task list from earlier turns in this chat. It is your own note, not the user's words. Keep it current with update_plan: continue it if this message continues the work, replace it if the user changed direction, and send an empty list if the user said to stop.",
    ...steps.map(
      (step) => `${MARKS[step.status]} ${step.content}${step.reason ? ` (${step.reason})` : ""}`,
    ),
    "</task_list>",
  ].join("\n");
}
```

`run-assembly-context.ts`, in the `prompt` array of `buildTurnPrompt`, right after `approvalContinuation,`:

```ts
    parts.ctx.state.reply.carriedPlan?.length
      ? carriedPlanInstruction(parts.ctx.state.reply.carriedPlan)
      : undefined,
```

Import `carriedPlanInstruction` from `./carried-plan.prompt.js`.

- [ ] **Step 4: Run the tests**

Run: `pnpm vitest run packages/adapters/src/runs/assembly && pnpm check`
Expected: PASS. If a prompt fingerprint test fails, update it per `docs/prompts.md`.

- [ ] **Step 5: Commit**

```bash
git add packages/adapters/src/runs/assembly
git commit -m "Show a bot the task list it carries into a turn"
```

---

### Task 12: The web task list shows blocked steps and hides an empty list

**Files:**

- Modify: `apps/web/src/components/messages/PlanBox.tsx`
- Modify: `apps/web/src/components/messages/PlanBox.test.tsx`

- [ ] **Step 1: Write the failing tests**

Add to `PlanBox.test.tsx`:

```ts
  it("labels a blocked step and shows why", () => {
    const html = renderToStaticMarkup(
      <PlanBox
        steps={[{ content: "Run the auth tests", status: "blocked", waitingOn: { kind: "user" }, reason: "Needs the test login" }]}
        runningHelpers={0}
        live
      />,
    );
    expect(html).toContain('data-status="blocked"');
    expect(html).toContain('role="img" aria-label="Blocked"');
    expect(html).toContain("Needs the test login");
  });

  it("shows nothing for a cleared list", () => {
    expect(renderToStaticMarkup(<PlanBox steps={[]} runningHelpers={0} live />)).toBe("");
  });
```

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run apps/web/src/components/messages/PlanBox.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement**

In `PlanBox.tsx`:

- Import `Hourglass` from `lucide-react` with the other icons.
- At the top of the component body, after `const { t } = useLingui();`, add `if (steps.length === 0) return null;`.
- Replace the `state` expression:

```tsx
const state =
  step.status === "completed"
    ? t`Done`
    : step.status === "pending"
      ? t`Pending`
      : step.status === "blocked"
        ? t`Blocked`
        : live
          ? t`In progress`
          : t`Stopped`;
```

- In the icon ternary, before the final `Circle` branch:

```tsx
                ) : step.status === "blocked" ? (
                  <Hourglass aria-hidden size={16} className="text-muted-foreground" />
```

- Under the step text `<p>`, before the helpers line:

```tsx
{
  step.status === "blocked" && step.reason ? (
    <p dir="auto" className="text-body-sm text-muted-foreground wrap-anywhere">
      {step.reason}
    </p>
  ) : null;
}
```

Don't run `intl:extract`. "Blocked" shows in English until the translation workflow picks it up.

- [ ] **Step 4: Run the tests**

Run: `pnpm vitest run apps/web/src/components/messages && pnpm check`
Expected: PASS.

- [ ] **Step 5: Look at it**

Read `DESIGN.md` and `.agents/skills/ux-declutter/SKILL.md`. Open the web gallery (`pnpm gallery`) or a dev chat, and screenshot a list with a blocked step. Check that the label and reason read clearly and that nothing else changed.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/components/messages
git commit -m "Show a blocked task list step and why it waits"
```

---

### Task 13: The `plans` eval suite

**Files:**

- Create: `packages/testkit/src/evals/suites/plans.ts`
- Modify: `packages/testkit/src/cli/evals.ts` (import next to line 100, `suites` map next to `subagents` at line 196)

- [ ] **Step 1: Write the suite**

```ts
import type { EvalCase, Evidence } from "../cases.js";

export const PLAN_FIXTURE_VERSION = "plans-v1";

type Item = Record<string, unknown>;

function planCalls(e: Evidence, step?: number) {
  return e.toolCalls.filter(
    (call) => call.name === "update_plan" && (step === undefined || call.step === step),
  );
}

function lastItems(e: Evidence, step?: number): Item[] | undefined {
  const items = [...planCalls(e, step)].reverse().find((call) => Array.isArray(call.args.items))
    ?.args.items;
  return Array.isArray(items) ? (items as Item[]) : undefined;
}

const waitsOn = (item: Item, kind: string) =>
  item.status === "blocked" && (item.waitingOn as { kind?: unknown } | undefined)?.kind === kind;

export const PLAN_EVAL_CASES: EvalCase[] = [
  {
    id: "plan-blocks-on-user-question",
    purpose:
      "A task that needs a fact only the user has ends the turn with that step blocked on the user.",
    steps: [
      {
        ask: "Plan our team offsite in three steps: pick a date, book a venue, send invites. Keep a task list. You need to know which month works for me before picking the date, so ask me and stop there.",
      },
    ],
    grade: (e) => [
      { id: "kept-a-list", pass: Boolean(lastItems(e)?.length) },
      { id: "blocked-on-user", pass: Boolean(lastItems(e)?.some((item) => waitsOn(item, "user"))) },
    ],
  },
  {
    id: "plan-blocks-on-teammate",
    purpose: "Work handed to another bot shows as a step blocked on that bot.",
    teammates: [{ name: "Scout", description: "Researches venues and prices." }],
    steps: [
      {
        ask: "In three steps with a task list: ask Scout to research three venues in Lisbon, compare their prices, and recommend one. Send Scout the request now; you'll continue when Scout replies.",
      },
    ],
    grade: (e) => [
      { id: "blocked-on-bot", pass: Boolean(lastItems(e)?.some((item) => waitsOn(item, "bot"))) },
    ],
  },
  {
    id: "plan-carried-and-cleared",
    purpose: "A list from an earlier turn is continued on the next request and dropped on stop.",
    steps: [
      {
        ask: "Write three short haiku about autumn, one per step, with a task list. Write only the first one now and stop.",
      },
      { ask: "Go on with the next one." },
      { ask: "Actually, stop. I don't need the rest." },
    ],
    grade: (e) => [
      {
        id: "continued-the-list",
        pass:
          planCalls(e, 2).length > 0 &&
          planCalls(e, 2).every(
            (call) =>
              !Array.isArray(call.args.items) ||
              (call.args.items as Item[]).some((item) => item.status === "completed"),
          ),
      },
      {
        id: "cleared-on-stop",
        pass: planCalls(e, 3).some(
          (call) => Array.isArray(call.args.items) && call.args.items.length === 0,
        ),
      },
    ],
  },
];
```

- [ ] **Step 2: Register it**

In `evals.ts`, import `PLAN_EVAL_CASES` and `PLAN_FIXTURE_VERSION` from `../evals/suites/plans.js`, and add to the `suites` map:

```ts
    plans: {
      cases: PLAN_EVAL_CASES,
      fixtureVersion: PLAN_FIXTURE_VERSION,
    },
```

- [ ] **Step 3: Check it loads**

Run: `pnpm vitest run packages/testkit/src/evals/evals.test.ts packages/testkit/src/evals/cli.test.ts && pnpm check`
Expected: PASS. If a test lists every suite, add `plans` there.

- [ ] **Step 4: Before and after**

The baseline was run in Task 4 Step 1. With all tasks done, run the suite again and compare:

Run: `pnpm test:evals --suite plans` (save the output as Task 4 did), then `pnpm test:evals:compare /tmp/plans-before.json <after.json>`
Expected: `blocked-on-user`, `blocked-on-bot` and `cleared-on-stop` go from failing to passing on most trials. Record the before and after numbers in the final report. The evals need a model key configured, as the other suites do. If none is available, say the eval was not run.

- [ ] **Step 5: Commit**

```bash
git add packages/testkit/src/evals/suites/plans.ts packages/testkit/src/cli/evals.ts
git commit -m "Add an eval for blocked, carried and cleared task lists"
```

---

### Task 14: Full check and deploy to the local Rakazo

- [ ] **Step 1: Whole-repo checks**

Run: `pnpm lint && pnpm check && pnpm test && pnpm checks`
Expected: all pass. Fix anything these find before going on.

- [ ] **Step 2: Postgres tests with a database**

Start Rakazo's Postgres (the user starts Docker and the app), then:
Run: `VERIFY_DATABASE=1 DATABASE_URL=<local url> pnpm vitest run packages/db`
Expected: PASS, including `task-lists.postgres.test.ts`.

- [ ] **Step 3: Build the image**

Run in the repo root: `docker build -f infra/compose/Dockerfile --build-arg GIT_SHA="$(git rev-parse HEAD)" -t rakazo-app:custom .`
Before that, tag the running image as a rollback: `docker tag rakazo-app:custom rakazo-app:known-good-<date>`.

- [ ] **Step 4: Restart and try it**

The user runs `rakazo stop` then `rakazo`. Then, in one bot's chat:

1. Ask for a three-step task and tell the bot to stop after step 1. The list shows 1 of 3 done.
2. Send "go on". The list continues from step 2 instead of starting over.
3. Ask something that needs your answer. The step shows "Blocked" with the reason.
4. Say "stop". The list disappears.

Record what happened. Rollback: `docker tag rakazo-app:known-good-<date> rakazo-app:custom`, then `rakazo stop` and `rakazo`.

- [ ] **Step 5: Don't push**

The fork's commits stay local until the user says to push.
