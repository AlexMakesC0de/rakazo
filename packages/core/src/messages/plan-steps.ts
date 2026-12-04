import type { PlanStep } from "@rakazo/contracts";
import {
  PLAN_BLOCKED_REASON_MAX_LENGTH,
  PLAN_MAX_STEPS,
  PLAN_STEP_MAX_LENGTH,
  PlanStepSchema,
  PlanStepStatus,
} from "@rakazo/contracts";

/** One update_plan call. Steps are checked here, since some runtimes pass arguments unchecked. */
export type PlanUpdate = { items: readonly unknown[] } | { advance: true };

/** An update_plan call's arguments as an update: a new list wins over `advance`. */
export function planUpdateFromArgs(args: Record<string, unknown>): PlanUpdate {
  if (args.advance === true && args.items === undefined) return { advance: true };
  // Only a real empty list clears; anything else malformed must not wipe the list.
  if (!Array.isArray(args.items))
    throw new Error(
      `A plan needs 1 to ${PLAN_MAX_STEPS} steps as a list, or an empty list to clear it`,
    );
  return { items: args.items };
}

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
          `A blocked step needs waitingOn ({"kind":"user"} or {"kind":"bot","botId":"..."}) and a reason of at most ${PLAN_BLOCKED_REASON_MAX_LENGTH} characters; other steps carry neither`,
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

/** The live row that shows a run's task list while it works. */
export function planMessageId(runId: string | null | undefined): string {
  return `plan:${runId ?? "live"}`;
}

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

/** Whether a message carries a task list, so a saved reply can replace its run's live one. */
export function hasPlanBlock(blocks: readonly unknown[]): boolean {
  return blocks.some((block) => (block as { kind?: unknown } | null)?.kind === "plan");
}

/**
 * Each live task list right under its own run's rows: after the run's streamed reply, else after
 * the run's last row, else at the end. In a group, one bot's list never lands under another's
 * reply. Returns the same list when nothing moves.
 */
export function placePlanRows<T extends { id: string; runId?: string | null }>(
  messages: readonly T[],
): T[] {
  const isPlan = (message: T) => message.id.startsWith("plan:");
  const plans = messages.filter(isPlan);
  if (plans.length === 0) return messages as T[];
  const placed = messages.filter((message) => !isPlan(message));
  for (const plan of plans) {
    const progress = placed.findIndex((message) => message.id === `progress:${plan.runId}`);
    const own =
      progress >= 0
        ? progress
        : placed.findLastIndex((message) => Boolean(plan.runId) && message.runId === plan.runId);
    placed.splice(own >= 0 ? own + 1 : placed.length, 0, plan);
  }
  return placed.every((message, index) => message === messages[index]) ? (messages as T[]) : placed;
}
