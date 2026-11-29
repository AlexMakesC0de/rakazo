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

  it("advance before any plan tells the model to send one", () => {
    expect(() => nextPlan([], { advance: true })).toThrow("items");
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

  it("rejects a blank, overlong or unknown step", () => {
    expect(() => nextPlan([], { items: [{ content: "  ", status: "pending" }] })).toThrow();
    expect(() =>
      nextPlan([], { items: [{ content: "x".repeat(201), status: "pending" }] }),
    ).toThrow();
    expect(() =>
      nextPlan([], { items: [{ content: "a", status: "done" as unknown as "pending" }] }),
    ).toThrow();
  });
});
