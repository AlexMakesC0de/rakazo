import { describe, expect, it } from "vitest";
import { appContract } from "../rpc/app-contract.js";
import { CreateRoutineInput, RoutineSchema, RUN_FIRST_MAX_LENGTH } from "./routine.js";

describe("routine name and instruction bounds", () => {
  const update = appContract.routines.update["~orpc"].inputSchema!;
  const create = { botId: "bot-1", name: "Daily", prompt: "Check", crons: ["0 9 * * *"] };

  it("rejects an empty name on update and a name over 80 characters on create", () => {
    expect(update.safeParse({ routineId: "routine-1", name: "" }).success).toBe(false);
    expect(CreateRoutineInput.safeParse({ ...create, name: "" }).success).toBe(false);
    expect(CreateRoutineInput.safeParse({ ...create, name: "x".repeat(81) }).success).toBe(false);
  });

  it("still saves an existing routine whose name a bot made longer than 80 characters", () => {
    expect(update.safeParse({ routineId: "routine-1", name: "x".repeat(200) }).success).toBe(true);
  });

  it("accepts a name of exactly 80 characters on create", () => {
    expect(CreateRoutineInput.safeParse({ ...create, name: "x".repeat(80) }).success).toBe(true);
  });

  it("rejects an empty instruction on update, as create does", () => {
    expect(CreateRoutineInput.safeParse({ ...create, prompt: "" }).success).toBe(false);
    expect(update.safeParse({ routineId: "routine-1", prompt: "" }).success).toBe(false);
  });

  it("leaves name and instruction optional on update", () => {
    expect(update.safeParse({ routineId: "routine-1", active: false }).success).toBe(true);
    expect(update.parse({ routineId: "routine-1", name: "Renamed" }).prompt).toBeUndefined();
  });
});

describe("run first and the Git event filter", () => {
  const create = {
    botId: "bot-1",
    name: "Repair CI",
    prompt: "Fix the failing check.",
    githubEnabled: true,
  };

  it("defaults a new routine to any Git event and no command", () => {
    expect(CreateRoutineInput.parse(create)).toMatchObject({
      gitEventFilter: "all",
      runFirst: null,
    });
  });

  it("refuses a command on a routine only a message or email starts", () => {
    const base = { botId: "bot-1", name: "Reply", prompt: "Reply.", runFirst: "git log" };
    for (const trigger of [{ messageProvider: "telegram" }, { emailSenders: "owner" }]) {
      const parsed = CreateRoutineInput.safeParse({ ...base, ...trigger });
      expect(parsed.success).toBe(false);
    }
    for (const trigger of [
      { crons: ["0 9 * * *"] },
      { webhookEnabled: true },
      { githubEnabled: true },
    ]) {
      expect(CreateRoutineInput.safeParse({ ...base, ...trigger }).success).toBe(true);
    }
  });

  it("refuses a command longer than the limit", () => {
    const parsed = CreateRoutineInput.safeParse({
      ...create,
      runFirst: "x".repeat(RUN_FIRST_MAX_LENGTH + 1),
    });
    expect(parsed.success).toBe(false);
  });

  it("reads a routine from an older server without the new fields", () => {
    const { gitEventFilter, runFirst } = RoutineSchema.parse({
      id: "routine-1",
      botId: "bot-1",
      name: "Inbox",
      prompt: "Summarize.",
      crons: [],
      timezone: "UTC",
      active: true,
      notify: true,
      webhookEnabled: false,
      githubEnabled: true,
      messageProvider: null,
      modelProvider: null,
      modelId: null,
      thinkingLevel: null,
      watch: null,
      watchState: null,
      lastRunAt: null,
      nextRunAt: null,
      createdAt: "2026-12-05T00:00:00.000Z",
    });
    expect({ gitEventFilter, runFirst }).toEqual({
      gitEventFilter: undefined,
      runFirst: undefined,
    });
  });
});
