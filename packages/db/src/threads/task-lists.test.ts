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
