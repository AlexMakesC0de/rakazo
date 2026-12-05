import { describe, expect, it } from "vitest";
import { botCommitEmail } from "./bot-commit-email.js";

describe("botCommitEmail", () => {
  it("names the bot in an address no mailbox answers", () => {
    expect(botCommitEmail("cm1bot")).toBe("bot-cm1bot@users.noreply.invalid");
  });
});
