import { expectLinearTime } from "@rakazo/contracts/test-timing";
import { describe, expect, it } from "vitest";
import { cleanTerminalText, renderContextText, renderToolResult } from "./full-output-text.js";

describe("renderToolResult", () => {
  it("cleans terminal output: line endings, progress redraws and escape codes", () => {
    expect(
      renderToolResult({
        stdout: "\u001b]0;build\u0007\u001b[32mok\u001b[0m\r\n10%\r50%\r100%\ndone\r",
        stderr: "",
        code: 0,
      }),
    ).toBe("stdout:\nok\n100%\ndone\nstderr:\nexit code: 0");
  });

  it("writes a shell result as its streams and exit code", () => {
    expect(renderToolResult({ stdout: "built\n", stderr: "warning: slow\n", code: 2 })).toBe(
      "stdout:\nbuilt\nstderr:\nwarning: slow\nexit code: 2",
    );
  });

  it("writes JSON with two-space indents and the line breaks in its strings as lines", () => {
    expect(renderToolResult({ items: [{ log: "first\nsecond" }], path: "C:\\new" })).toBe(
      '{\n  "items": [\n    {\n      "log": "first\nsecond"\n    }\n  ],\n  "path": "C:\\\\new"\n}',
    );
  });

  it("joins an agent result's text parts with blank lines and leaves images out", () => {
    expect(
      renderToolResult({
        kind: "agent_tool_result",
        content: [
          { type: "text", text: "one" },
          { type: "image", data: "aW1n", mimeType: "image/png" },
          { type: "text", text: "two" },
        ],
        details: {},
      }),
    ).toBe("one\n\ntwo");
  });

  it("renders context text that is JSON as the result itself would be", () => {
    const result = { stdout: "a\nb", stderr: "", code: 0 };
    expect(renderContextText(JSON.stringify(result))).toBe(renderToolResult(result));
    expect(renderContextText("plain text")).toBe("plain text");
  });
});

describe("cleanTerminalText", () => {
  it("runs in linear time", () => {
    for (const text of [
      "\u001b[".repeat(100_000),
      `\u001b]${"a".repeat(200_000)}`,
      `${"x\r".repeat(100_000)}\n`,
      "\r".repeat(200_000),
    ])
      expectLinearTime(() => cleanTerminalText(text));
  });
});
