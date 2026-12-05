import { describe, expect, it, vi } from "vitest";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolReview } from "./run-tool-review.js";
import { reviewToolCall } from "./run-tool-review.js";

describe("reviewToolCall", () => {
  it("asks a person in a watcher nudge with no owner words, never judging against the nudge", async () => {
    const injectedReview = vi.fn();
    const ctx = {
      deps: {},
      run: { trigger: "watcher_nudge", spaceId: "space-1", userId: "user-1" },
      runId: "run-1",
      bot: { id: "bot-1", name: "Builder", description: "" },
      thread: { id: "thread-1" },
      context: {},
      secrets: [],
      task: { prompt: "[Automated message from Rakazo, not from the user] Your task list" },
      trust: { loadOwnerWords: vi.fn(async () => "") },
    } as unknown as RunContext;
    const result = await reviewToolCall(ctx, {
      name: "CRM_CREATE_NOTE",
      args: {},
      connectorKind: undefined,
      newSiteUrl: undefined,
      savedContextWrite: false,
      ownComputerAction: false,
      pageUrl: undefined,
      matchingRules: [],
      gated: true,
      applied: undefined,
      injectedReview,
      checker: undefined,
      reviewSettings: null,
      memberChecker: false,
    } as unknown as ToolReview);
    expect(result).toEqual({ decision: "ask", reason: undefined });
    expect(injectedReview).not.toHaveBeenCalled();
  });
});
