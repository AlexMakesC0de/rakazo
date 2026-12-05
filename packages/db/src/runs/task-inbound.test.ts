import { describe, expect, it } from "vitest";
import { JsonColumnMismatchError } from "../database/json-column.js";
import { readTaskInbound } from "./task-inbound.js";

describe("readTaskInbound", () => {
  it("reads nothing from a task without inbound data", () => {
    expect(readTaskInbound(null, "task-1")).toBeNull();
  });

  it("reads a saved command result", () => {
    const inbound = {
      routineId: "routine-1",
      runFirst: "gh run list",
      eventEnv: { EVENT_NAME: "workflow_run" },
      runFirstResult: { stdout: "ok\n", stderr: "", exitCode: 0, status: "done" },
    };
    expect(readTaskInbound(inbound, "task-1")).toEqual(inbound);
  });

  it("refuses a value in another shape", () => {
    expect(() => readTaskInbound({ routineId: 1 }, "task-1")).toThrow(JsonColumnMismatchError);
  });
});
