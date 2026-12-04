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
