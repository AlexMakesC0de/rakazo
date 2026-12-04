import { describe, expect, it, vi } from "vitest";
import { bounded } from "../../runs/turn/tool-step-calls.js";
import { shortenToolResultText } from "../context/context-selection.js";
import {
  fullOutputTrailer,
  OMITTED_AFTER_USE,
  OMITTED_BEFORE_USE,
  OMITTED_TEXT_BEFORE_USE,
} from "../context/runtime-context.prompt.js";
import { clipToolResultContent, TOOL_RESULT_TEXT_LIMIT } from "../pi/pi-runtime-limits.js";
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
    const half = "line\n".repeat(TOOL_RESULT_TEXT_LIMIT / 10 + 1);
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

describe("keepShortenedText of text that was already cut", () => {
  const keepsNothing = (text: string, parts?: readonly string[]) => {
    const store = new FullOutputs(undefined, counter());
    const keep = vi.spyOn(store, "keep");
    expect(keepShortenedText(store, { toolName: "shell" }, text, parts)).toBeUndefined();
    expect(keep).not.toHaveBeenCalled();
  };

  it("keeps nothing from text shortened before the model read it", () => {
    for (const marker of [OMITTED_BEFORE_USE, OMITTED_TEXT_BEFORE_USE])
      keepsNothing(`${longLog.slice(0, 4_000)}\n${marker}\n${longLog.slice(-4_000)}`);
    const structured = shortenToolResultText(JSON.stringify({ stdout: longLog, code: 0 }), 4_000);
    expect(structured).toContain(OMITTED_BEFORE_USE);
    keepsNothing(structured);
  });

  it("keeps nothing from text shortened after the model read it", () => {
    const shortened = shortenToolResultText(longLog, 4_000, {}, { afterUse: true });
    expect(shortened).toContain(OMITTED_AFTER_USE);
    keepsNothing(shortened);
  });

  it("keeps nothing from text bounded for later turns, plain or inside JSON", () => {
    const saved = bounded(longLog, 1_000);
    keepsNothing(saved);
    keepsNothing(JSON.stringify({ stdout: saved, code: 0 }));
  });

  it("keeps nothing from a result clipped when it was delivered", () => {
    const long = `${longLog}\n${longLog}`;
    const [whole] = clipToolResultContent([{ type: "text", text: long }]) as Array<{
      text: string;
    }>;
    keepsNothing(whole!.text);
    const parts = clipToolResultContent([
      { type: "text", text: "header" },
      { type: "text", text: long },
    ]) as Array<{ text: string }>;
    keepsNothing(
      parts.map((part) => part.text).join("\n"),
      parts.map((part) => part.text),
    );
  });

  it("keeps nothing from a cut result replayed in a later turn without its details", () => {
    const delivered = withFullOutput(
      {
        content: clipToolResultContent([{ type: "text", text: `${longLog}\n${longLog}` }]),
        details: {},
      },
      { id: "out_test0001", lines: 2_000 },
    );
    const parts = (delivered.content as Array<{ text: string }>).map((part) => part.text);
    keepsNothing(parts.join("\n"), parts);
  });

  it("still keeps whole text that merely ends with an ellipsis", () => {
    const store = new FullOutputs(undefined, counter());
    expect(keepShortenedText(store, { toolName: "shell" }, `${longLog}…`)).toEqual({
      id: "out_test0001",
      lines: 1_000,
    });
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
