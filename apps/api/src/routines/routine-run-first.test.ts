import { CreateRoutineInput } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { mapRoutine, routineRowData } from "./routines.js";

const actor = { spaceId: "space-1", userId: "user-1" } as Parameters<typeof routineRowData>[0];

describe("run first on a routine", () => {
  it("runs a routine with a command alongside its chat", () => {
    const input = CreateRoutineInput.parse({
      botId: "bot-1",
      name: "Repair CI",
      prompt: "Fix it.",
      githubEnabled: true,
      gitEventFilter: "failed_ci",
      inChat: true,
      runFirst: "  gh run list --limit 5  ",
    });
    expect(routineRowData(actor, input, null)).toMatchObject({
      inChat: false,
      gitEventFilter: "failed_ci",
      runFirst: "gh run list --limit 5",
    });
  });

  it("stores no command for a blank one", () => {
    const input = CreateRoutineInput.parse({
      botId: "bot-1",
      name: "Inbox",
      prompt: "Summarize.",
      crons: ["0 9 * * *"],
      runFirst: "   ",
    });
    expect(routineRowData(actor, input, null).runFirst).toBeNull();
  });

  it("shows a stored filter and command", () => {
    const row = {
      ...routineRowData(
        actor,
        CreateRoutineInput.parse({ botId: "bot-1", name: "N", prompt: "P", githubEnabled: true }),
        null,
      ),
      id: "routine-1",
      watch: null,
      watchState: null,
      lastRunAt: null,
      createdAt: new Date("2026-12-05T00:00:00.000Z"),
      gitEventFilter: "failed_ci",
      runFirst: "gh run list",
    };
    expect(mapRoutine(row)).toMatchObject({ gitEventFilter: "failed_ci", runFirst: "gh run list" });
  });
});
