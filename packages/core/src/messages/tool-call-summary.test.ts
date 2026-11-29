import { describe, expect, it } from "vitest";
import { TOOL_CALL_SUMMARY_MAX_CHARS, toolCallSummary } from "./tool-call-summary.js";

describe("toolCallSummary", () => {
  it("shows a command as typed", () => {
    expect(toolCallSummary({ command: "git status" })).toBe("git status");
  });

  it("prefers the first known field in order", () => {
    expect(toolCallSummary({ path: "notes/a.md", url: "https://example.test/x" })).toBe(
      "https://example.test/x",
    );
  });

  it("falls back to compact JSON of the arguments", () => {
    expect(toolCallSummary({ limit: 5, tags: ["a"] })).toBe('{"limit":5,"tags":["a"]}');
  });

  it("joins lines and caps the length", () => {
    const summary = toolCallSummary({ command: `echo one\necho two ${"x".repeat(400)}` });
    expect(summary).not.toContain("\n");
    expect(summary.length).toBe(TOOL_CALL_SUMMARY_MAX_CHARS);
    expect(summary.endsWith("…")).toBe(true);
  });

  it("returns an empty string for no arguments", () => {
    expect(toolCallSummary({})).toBe("");
    expect(toolCallSummary(undefined)).toBe("");
  });
});
