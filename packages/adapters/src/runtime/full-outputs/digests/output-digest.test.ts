import { describe, expect, it } from "vitest";
import {
  DIGEST_FIRST_LINES,
  DIGEST_LABEL,
  DIGEST_LAST_LINES,
} from "../../context/runtime-context.prompt.js";
import { renderToolResult } from "../full-output-text.js";
import { digestOutput, LOG_DIGEST_PART_MAX_CHARS } from "./output-digest.js";

const letter = (n: number) => "abcdefghijklmnopqrstuvwxyz"[n % 26]!;
const log = [
  ...Array.from({ length: 400 }, (_, n) => `ok ${letter(n)} step passed`),
  "FAIL src/a.test.ts",
  "Error: expected 1 to be 2",
  ...Array.from({ length: 400 }, (_, n) => `ok ${letter(n)} later step`),
].join("\n");
const digestedJson = (text: string) => JSON.parse(text.slice(DIGEST_LABEL.length + 1));

describe("digestOutput", () => {
  it("digests JSON before reading it as a log, even from a shell tool", () => {
    const value = Array.from({ length: 400 }, (_, n) => ({
      id: n,
      note: `step ${n}: command not found`,
      detail: "x".repeat(400),
    }));
    const text = renderToolResult(value);
    expect(digestOutput({ toolName: "user_computer_shell", text, value })?.reducer).toBe("json");
  });

  it("reads JSON whose strings hold line breaks from the value, not the rendered text", () => {
    const value = {
      items: Array.from({ length: 200 }, (_, n) => ({
        id: n,
        log: `first line\nsecond line\n${"y".repeat(300)}`,
      })),
    };
    const digest = digestOutput({
      toolName: "mcp__ci__logs",
      text: renderToolResult(value),
      value,
    });
    expect(digest?.reducer).toBe("json");
    expect(digestedJson(digest!.text).items[0].log.startsWith("first line\nsecond line\n")).toBe(
      true,
    );
  });

  it("parses the single text part of an agent result as JSON", () => {
    const list = Array.from({ length: 300 }, (_, n) => ({ id: n, body: "z".repeat(400) }));
    const value = {
      kind: "agent_tool_result",
      content: [{ type: "text", text: JSON.stringify(list) }],
      details: {},
    };
    expect(
      digestOutput({ toolName: "mcp__tickets__list", text: renderToolResult(value), value })
        ?.reducer,
    ).toBe("json");
  });

  it("reads only shell output as a log", () => {
    expect(digestOutput({ toolName: "read_email", text: log, value: log })).toBeNull();
    expect(
      digestOutput({ toolName: "shell", text: log, value: { stdout: log, stderr: "", code: 1 } })
        ?.reducer,
    ).toBe("log");
  });

  it("lays out a log digest with the first and last lines within the cap", () => {
    const value = { stdout: log, stderr: "", code: 1 };
    const { text } = digestOutput({ toolName: "shell", text: renderToolResult(value), value })!;
    expect(text.startsWith(`${DIGEST_LABEL}\nexit code: 1\n`)).toBe(true);
    expect(text).toContain(`\n\n${DIGEST_FIRST_LINES}\nstdout:\nok a step passed\n`);
    expect(text).toContain(`\n\n${DIGEST_LAST_LINES}\n`);
    expect(text.endsWith("ok j later step\nstderr:\nexit code: 1")).toBe(true);
    expect(text.length).toBeLessThanOrEqual(LOG_DIGEST_PART_MAX_CHARS);
  });

  it("gives a repetitive output from any tool its collapsed text alone", () => {
    const text = `${Array.from({ length: 3_000 }, (_, n) => `Downloading layer ${n + 1}/3000`).join("\n")}\nDone`;
    expect(digestOutput({ toolName: "mcp__registry__pull", text, value: text })).toEqual({
      reducer: "repetition",
      text: `${DIGEST_LABEL}\nDownloading layer 1/3000 (x3,000)\nDone`,
    });
  });
});
