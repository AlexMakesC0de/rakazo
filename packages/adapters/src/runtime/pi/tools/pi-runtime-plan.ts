import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { nextPlan, planUpdateFromArgs } from "@rakazo/core";
import type { ToolHost } from "./pi-runtime-tools.js";

/**
 * update_plan: the runtime keeps the run's task list and hands each new one to the run, which
 * shows it under the reply. A list the box cannot show throws, as the model's tool error.
 */
export function runUpdatePlan(
  host: Pick<ToolHost, "plan" | "planBotIds" | "queue">,
  args: Record<string, unknown>,
): AgentToolResult<unknown> {
  host.plan = nextPlan(host.plan, planUpdateFromArgs(args), { botIds: host.planBotIds });
  host.queue.push({ type: "plan", steps: host.plan.map((step) => ({ ...step })) });
  return { content: [{ type: "text", text: "Plan updated." }], details: args };
}
