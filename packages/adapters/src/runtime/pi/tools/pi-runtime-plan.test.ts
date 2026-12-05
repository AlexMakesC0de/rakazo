import type { AgentRuntimeEvent } from "@rakazo/adapter-kit";
import { describe, expect, it } from "vitest";
import { conversationTools } from "../../../tools/builtin-conversation.tool-definition.js";
import { runUpdatePlan } from "./pi-runtime-plan.js";
import { parametersFor } from "./pi-runtime-tool-parameters.js";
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

describe("update_plan parameters", () => {
  const schema = () => {
    const tool = conversationTools.find((entry) => entry.name === "update_plan")!;
    return JSON.parse(JSON.stringify(parametersFor(tool))) as {
      properties: {
        items: { minItems?: number; items: { properties: Record<string, unknown> } };
      };
    };
  };

  it("lets the model send an empty list to clear the plan", () => {
    expect(schema().properties.items.minItems ?? 0).toBe(0);
  });

  it("offers the blocked step's waitingOn and reason", () => {
    expect(Object.keys(schema().properties.items.items.properties)).toEqual(
      expect.arrayContaining(["waitingOn", "reason"]),
    );
  });
});
