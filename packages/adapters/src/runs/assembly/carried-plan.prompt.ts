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
