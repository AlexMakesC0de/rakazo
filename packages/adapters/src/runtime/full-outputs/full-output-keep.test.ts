import { createLogger, createTestSink, installLogger } from "@rakazo/logging";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bounded } from "../../runs/turn/tool-step-calls.js";
import { shortenToolResultText } from "../context/context-selection.js";
import {
  DIGEST_LABEL,
  fullOutputTrailer,
  OMITTED_AFTER_USE,
  OMITTED_BEFORE_USE,
  OMITTED_TEXT_BEFORE_USE,
} from "../context/runtime-context.prompt.js";
import { clipToolResultContent, TOOL_RESULT_TEXT_LIMIT } from "../pi/pi-runtime-limits.js";
import {
  keepCutResult,
  keepShortenedText,
  withFullOutput,
  withOutputDigest,
} from "./full-output-keep.js";
import { renderToolResult } from "./full-output-text.js";
import { FullOutputs } from "./full-outputs.js";

const longLog = Array.from({ length: 1_000 }, (_, n) => `step ${n + 1} done`).join("\n");

describe("keepCutResult", () => {
  it("keeps a result the model receives cut, rendered and cleaned", () => {
    const store = new FullOutputs();
    const result = { stdout: `${longLog}\nusing fake-run-secret-0000`, stderr: "", code: 1 };
    const kept = keepCutResult(
      store,
      { toolName: "shell", toolCallId: "exec-1", secrets: ["fake-run-secret-0000"] },
      result,
    );
    expect(kept?.fullOutput.lines).toBe(1_004);
    expect(store.get(kept!.fullOutput.id)).toMatchObject({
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
    const store = new FullOutputs();
    const half = "line\n".repeat(TOOL_RESULT_TEXT_LIMIT / 10 + 1);
    const kept = keepCutResult(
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
    expect(store.get(kept!.fullOutput.id)?.text).toBe(`${half}\n\n${half}`);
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

  it("returns the text before the store's entry limit, so a digest reads the output's real end", () => {
    const store = new FullOutputs({ entry: 1_000, run: 1_000_000 });
    const result = { stdout: longLog, stderr: "", code: 1 };
    const kept = keepCutResult(store, { toolName: "shell" }, result);
    expect(store.get(kept!.fullOutput.id)?.cut).toBe(true);
    expect(kept!.text.endsWith("exit code: 1")).toBe(true);
    expect(kept!.value).toBe(result);
  });

  it("lets a failure to keep reach the caller", () => {
    const store = new FullOutputs();
    vi.spyOn(store, "keep").mockImplementation(() => {
      throw new Error("store failed");
    });
    expect(() =>
      keepCutResult(store, { toolName: "shell" }, { stdout: longLog, stderr: "", code: 0 }),
    ).toThrow("store failed");
  });
});

describe("keepShortenedText", () => {
  it("keeps context text under the id its delivered result would have had", () => {
    const store = new FullOutputs();
    const result = { stdout: longLog, stderr: "", code: 0 };
    const delivered = keepCutResult(store, { toolName: "shell" }, result);
    expect(keepShortenedText(store, { toolName: "shell" }, JSON.stringify(result))).toEqual(
      delivered?.fullOutput,
    );
  });
});

describe("keepShortenedText of text that was already cut", () => {
  const keepsNothing = (text: string, parts?: readonly string[]) => {
    const store = new FullOutputs();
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
    const store = new FullOutputs();
    expect(keepShortenedText(store, { toolName: "shell" }, `${longLog}…`)?.lines).toBe(1_000);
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

describe("withOutputDigest", () => {
  const letter = (n: number) => "abcdefghijklmnopqrstuvwxyz"[n % 26]!;
  const failing = {
    stdout: "",
    stderr: [
      ...Array.from({ length: 700 }, (_, n) => `  ✓ case ${letter(n)} passes`),
      "FAIL src/invoice.test.ts > rounds tax",
      ...Array.from({ length: 300 }, (_, n) => `  ✓ later ${letter(n)} passes`),
    ].join("\n"),
    code: 1,
  };
  const image = { type: "image", data: "aW1n", mimeType: "image/png" };
  const delivered = { content: [{ type: "text", text: "cut…" }, image], details: failing };

  afterEach(() => installLogger(createLogger({ service: "rakazo", level: "off", sinks: [] })));

  it("replaces the text parts with the digest, keeps images and logs what it saved", () => {
    const sink = createTestSink();
    installLogger(createLogger({ service: "test", sinks: [sink] }));
    const store = new FullOutputs();
    const kept = keepCutResult(store, { toolName: "shell" }, failing)!;
    const digested = withOutputDigest(delivered, "shell", kept, store);
    expect(digested.content).toHaveLength(2);
    expect((digested.content[0] as { text: string }).text.startsWith(`${DIGEST_LABEL}\n`)).toBe(
      true,
    );
    expect(digested.content[1]).toEqual(image);
    expect(withFullOutput(digested, kept.fullOutput).content.at(-1)).toEqual({
      type: "text",
      text: fullOutputTrailer(kept.fullOutput),
    });
    expect(store.get(kept.fullOutput.id)?.digest).toBe("log");
    expect(sink.events).toContainEqual(
      expect.objectContaining({
        message: "full_output.digest",
        "tool.name": "shell",
        "digest.reducer": "log",
        "digest.chars_before": 4,
        "digest.chars_after": (digested.content[0] as { text: string }).text.length,
        "full_output.id": kept.fullOutput.id,
      }),
    );
  });

  it.each([
    ["a JSON value", (value: unknown) => value],
    [
      "an agent result's JSON text part",
      (value: unknown) => ({
        kind: "agent_tool_result",
        content: [{ type: "text", text: JSON.stringify(value) }],
        details: {},
      }),
    ],
  ])("builds the JSON digest of %s only from cleaned data", (_shape, wrap) => {
    const secret = "fake-run-secret-0000";
    const value = {
      notes: "n".repeat(TOOL_RESULT_TEXT_LIMIT + 1_000),
      api_token: "tok-live-0000",
      deploy: `${"d".repeat(290)}${secret}`,
    };
    const store = new FullOutputs();
    const kept = keepCutResult(
      store,
      { toolName: "mcp__ci__deploy", secrets: [secret] },
      wrap(value),
    );
    const result = { content: [{ type: "text", text: "cut…" }] };
    const text = (
      withOutputDigest(result, "mcp__ci__deploy", kept, store).content[0] as { text: string }
    ).text;
    expect(store.get(kept!.fullOutput.id)?.digest).toBe("json");
    expect(text).toContain('"api_token":"[redacted]"');
    expect(text).toContain(`${"d".repeat(290)}[redacted]`);
    expect(text).not.toContain("tok-live");
    expect(text).not.toContain("fake-run");
  });

  it("leaves the result exactly as part 1 made it when digests are off", () => {
    const store = new FullOutputs(undefined, undefined, false);
    const kept = keepCutResult(store, { toolName: "shell" }, failing);
    expect(withOutputDigest(delivered, "shell", kept, store)).toBe(delivered);
  });
});
