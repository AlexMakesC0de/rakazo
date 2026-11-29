import type { AgentRuntimeEvent } from "@rakazo/adapter-kit";
import { describe, expect, it } from "vitest";
import { runUpdatePlan } from "./pi-runtime-plan.js";
import type { ToolHost } from "./pi-runtime-tools.js";

function host(plan: ToolHost["plan"] = []) {
  const events: AgentRuntimeEvent[] = [];
  const queue = {
    push: (event: AgentRuntimeEvent) => void events.push(event),
  } as unknown as ToolHost["queue"];
  return { host: { plan, queue }, events };
}

describe("update_plan in the runtime", () => {
  it("keeps the list and hands each new one to the run", () => {
    const { host: h, events } = host();
    const result = runUpdatePlan(h, {
      items: [
        { content: "Read", status: "in_progress" },
        { content: "Write", status: "pending" },
      ],
    });
    runUpdatePlan(h, { advance: true });
    expect(result.content).toEqual([{ type: "text", text: "Plan updated." }]);
    expect(events).toEqual([
      {
        type: "plan",
        steps: [
          { content: "Read", status: "in_progress" },
          { content: "Write", status: "pending" },
        ],
      },
      {
        type: "plan",
        steps: [
          { content: "Read", status: "completed" },
          { content: "Write", status: "in_progress" },
        ],
      },
    ]);
  });

  it("refuses a list it cannot show, so the model sees why", () => {
    const { host: h, events } = host();
    expect(() => runUpdatePlan(h, { advance: true })).toThrow("items");
    expect(() => runUpdatePlan(h, { items: "a, b" })).toThrow("1 to 12 steps");
    expect(events).toEqual([]);
  });
});
