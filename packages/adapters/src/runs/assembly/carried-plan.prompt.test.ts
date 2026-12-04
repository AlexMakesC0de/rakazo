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
