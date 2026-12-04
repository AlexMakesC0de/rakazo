import { describe, expect, it } from "vitest";
import { fullOutputTrailer } from "../context/runtime-context.prompt.js";
import { TOOL_RESULT_TEXT_LIMIT } from "../pi/pi-runtime-limits.js";
import { keepCutResult, keepShortenedText, withFullOutput } from "./full-output-keep.js";
import { renderToolResult } from "./full-output-text.js";
import { FullOutputs } from "./full-outputs.js";

const counter = () => {
  let n = 0;
  return () => `out_test${String(++n).padStart(4, "0")}`;
};
const longLog = Array.from({ length: 1_000 }, (_, n) => `step ${n + 1} done`).join("\n");

describe("keepCutResult", () => {
  it("keeps a result the model receives cut, rendered and cleaned", () => {
    const store = new FullOutputs(undefined, counter());
    const result = { stdout: `${longLog}\nusing fake-run-secret-0000`, stderr: "", code: 1 };
    const ref = keepCutResult(
      store,
      { toolName: "shell", toolCallId: "exec-1", secrets: ["fake-run-secret-0000"] },
      result,
    );
    expect(ref).toEqual({ id: "out_test0001", lines: 1_004 });
    expect(store.get("out_test0001")).toMatchObject({
      toolCallId: "exec-1",
      text: renderToolResult({ ...result, stdout: `${longLog}\nusing [redacted]` }),
    });
  });

  it("keeps nothing the model receives whole", () => {
    expect(
      keepCutResult(
        new FullOutputs(),
        { toolName: "shell" },
        { stdout: "ok", stderr: "", code: 0 },
      ),
    ).toBeUndefined();
  });

  it("keeps an agent result whose text parts together pass the limit", () => {
    const store = new FullOutputs(undefined, counter());
    const half = "x".repeat(TOOL_RESULT_TEXT_LIMIT / 2 + 1);
    const ref = keepCutResult(
      store,
      { toolName: "mcp__docs__fetch" },
      {
        kind: "agent_tool_result",
        content: [
          { type: "text", text: half },
          { type: "text", text: half },
        ],
        details: {},
      },
    );
    expect(store.get(ref!.id)?.text).toBe(`${half}\n\n${half}`);
  });

  it("never keeps the secret tools or tools that page or look again", () => {
    const store = new FullOutputs();
    const cut = { stdout: longLog, stderr: "", code: 0 };
    for (const toolName of [
      "list_secrets",
      "read_meeting_transcript",
      "read_file",
      "web_fetch",
      "browser_snapshot",
      "computer_observe",
      "read_history",
      "search_history",
      "read_output",
    ])
      expect(keepCutResult(store, { toolName }, cut), toolName).toBeUndefined();
  });

  it("answers nothing rather than failing the call when keeping fails", () => {
    const store = new FullOutputs(undefined, () => {
      throw new Error("no ids left");
    });
    expect(
      keepCutResult(store, { toolName: "shell" }, { stdout: longLog, stderr: "", code: 0 }),
    ).toBeUndefined();
  });
});

describe("keepShortenedText", () => {
  it("keeps context text under the id its delivered result would have had", () => {
    const store = new FullOutputs(undefined, counter());
    const result = { stdout: longLog, stderr: "", code: 0 };
    const delivered = keepCutResult(store, { toolName: "shell" }, result);
    expect(keepShortenedText(store, { toolName: "shell" }, JSON.stringify(result))).toEqual(
      delivered,
    );
  });
});

describe("withFullOutput", () => {
  it("adds the trailer as the last part and records the full output in details", () => {
    const fullOutput = { id: "out_test0001", lines: 12 };
    expect(
      withFullOutput(
        { content: [{ type: "text", text: "cut…" }], details: { code: 1 } },
        fullOutput,
      ),
    ).toEqual({
      content: [
        { type: "text", text: "cut…" },
        { type: "text", text: fullOutputTrailer(fullOutput) },
      ],
      details: { code: 1, fullOutput },
    });
    expect(withFullOutput({ content: [], details: ["row"] }, fullOutput).details).toEqual({
      result: ["row"],
      fullOutput,
    });
  });
});
