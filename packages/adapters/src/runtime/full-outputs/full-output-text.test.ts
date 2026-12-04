import { describe, expect, it } from "vitest";
import { renderContextText, renderToolResult } from "./full-output-text.js";

describe("renderToolResult", () => {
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
