import { describe, expect, it } from "vitest";
import { nextPlan, planBlockFromPayload, planUpdateFromArgs } from "./plan-steps.js";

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

describe("planUpdateFromArgs", () => {
  it("reads an empty list as a clear, but refuses items that are not a list", () => {
    expect(planUpdateFromArgs({ items: [] })).toEqual({ items: [] });
    expect(planUpdateFromArgs({ advance: true })).toEqual({ advance: true });
    expect(() => planUpdateFromArgs({ items: "a, b" })).toThrow("1 to 12 steps");
    expect(() => planUpdateFromArgs({})).toThrow("1 to 12 steps");
  });
});

describe("planBlockFromPayload", () => {
  it("keeps a blocked step's waitingOn and reason", () => {
    const step = { content: "x", status: "blocked", waitingOn: { kind: "user" }, reason: "r" };
    expect(planBlockFromPayload({ steps: [step] }).steps).toEqual([step]);
  });
});
