import { createLogger, createTestSink, installLogger } from "@rakazo/logging";
import { afterEach, describe, expect, it } from "vitest";
import {
  FULL_OUTPUT_GONE,
  READ_OUTPUT_REVERSED,
  readOutputLinesHeader,
  readOutputMatchesHeader,
  readOutputNext,
  readOutputPastEnd,
} from "../context/runtime-context.prompt.js";
import { TOOL_RESULT_TEXT_LIMIT } from "../pi/pi-runtime-limits.js";
import { FullOutputs } from "./full-outputs.js";
import { readOutput, readOutputResult } from "./read-output.js";

function storeWith(text: string) {
  const store = new FullOutputs(undefined, () => "test0001".padEnd(50, "0"));
  store.keep({ toolName: "shell", text });
  return store;
}

const numbered = (count: number, line: (n: number) => string = (n) => `line ${n}`) =>
  Array.from({ length: count }, (_, index) => line(index + 1)).join("\n");

describe("readOutput", () => {
  it("returns a line range, numbered, and names the lines it showed", () => {
    expect(readOutput(storeWith(numbered(10)), { id: "out_test0001", from: 2, to: 4 })).toEqual({
      text: `${readOutputLinesHeader(2, 4, 10, false)}\n2:line 2\n3:line 3\n4:line 4`,
      fullOutput: { id: "out_test0001", lines: 10, from: 2, to: 4 },
    });
  });

  it("starts at line 1 and stops within the cap, naming the next from", () => {
    const store = storeWith(numbered(2_000, (n) => `${n}`.padEnd(40, ".")));
    const { text, fullOutput } = readOutput(store, { id: "out_test0001" });
    const last = fullOutput!.to!;
    expect(text.length).toBeLessThanOrEqual(TOOL_RESULT_TEXT_LIMIT);
    expect(fullOutput?.from).toBe(1);
    expect(text.startsWith(readOutputLinesHeader(1, last, 2_000, false))).toBe(true);
    expect(text.endsWith(`\n${readOutputNext(last + 1)}`)).toBe(true);
  });

  it("reaches every part of a line longer than one read by reading on from the next line", () => {
    const line = Array.from({ length: 4_000 }, (_, n) => `${n},`).join("");
    const store = storeWith(`${line}\nend`);
    let read = "";
    for (let from: number | undefined = 1; from !== undefined; ) {
      const { text, fullOutput } = readOutput(store, { id: "out_test0001", from });
      read += text
        .split("\n")
        .filter((row) => /^\d+:/.test(row))
        .map((row) => row.replace(/^\d+:/, ""))
        .join("");
      from = fullOutput!.to! < fullOutput!.lines ? fullOutput!.to! + 1 : undefined;
    }
    expect(read).toBe(`${line}end`);
  });

  it("finds lines ignoring case, with context, merging windows that overlap", () => {
    const text = numbered(40, (n) => ([10, 13, 30].includes(n) ? `Error at ${n}` : `ok ${n}`));
    expect(
      readOutput(storeWith(text), { id: "out_test0001", find: "ERROR", context: 2 }).text,
    ).toBe(
      [
        readOutputMatchesHeader(1, 3, 3, 40, false),
        "8-ok 8",
        "9-ok 9",
        "10:Error at 10",
        "11-ok 11",
        "12-ok 12",
        "13:Error at 13",
        "14-ok 14",
        "15-ok 15",
        "--",
        "28-ok 28",
        "29-ok 29",
        "30:Error at 30",
        "31-ok 31",
        "32-ok 32",
      ].join("\n"),
    );
  });

  it("matches find as plain text, never as a pattern", () => {
    const result = readOutput(storeWith("a.b\naxb"), {
      id: "out_test0001",
      find: "A.B",
      context: 0,
    });
    expect(result.text).toBe(`${readOutputMatchesHeader(1, 1, 1, 2, false)}\n1:a.b`);
  });

  it("returns at most 50 matches and names the next from", () => {
    const store = storeWith(numbered(120, (n) => `match ${n}`));
    const { text } = readOutput(store, { id: "out_test0001", find: "match", context: 0 });
    expect(text.startsWith(readOutputMatchesHeader(1, 50, 120, 120, false))).toBe(true);
    expect(text.endsWith(`\n50:match 50\n${readOutputNext(51)}`)).toBe(true);
  });

  it("counts the matches before from when paging through them", () => {
    const store = storeWith(numbered(120, (n) => `match ${n}`));
    const { text } = readOutput(store, {
      id: "out_test0001",
      find: "match",
      context: 0,
      from: 51,
    });
    expect(text.startsWith(readOutputMatchesHeader(51, 100, 120, 120, false))).toBe(true);
  });

  it("says an unknown or dropped id is gone", () => {
    expect(readOutput(new FullOutputs(), { id: "out_missing0" })).toEqual({
      text: FULL_OUTPUT_GONE,
    });
  });

  it("refuses a range past the end or backwards", () => {
    const store = storeWith(numbered(5));
    expect(readOutput(store, { id: "out_test0001", from: 9 }).text).toBe(readOutputPastEnd(9, 5));
    expect(readOutput(store, { id: "out_test0001", from: 4, to: 2 }).text).toBe(
      READ_OUTPUT_REVERSED,
    );
  });

  it("says where an output cut for size stops", () => {
    const store = new FullOutputs({ entry: 8, run: 100 }, () => "test0001".padEnd(50, "0"));
    store.keep({ toolName: "shell", text: "one\ntwo\nthree\n" });
    expect(readOutput(store, { id: "out_test0001" }).text).toBe(
      `${readOutputLinesHeader(1, 2, 2, true)}\n1:one\n2:two`,
    );
  });
});

describe("readOutputResult", () => {
  afterEach(() => installLogger(createLogger({ service: "rakazo", level: "off", sinks: [] })));

  it("answers with the text and records the lines it showed in details", () => {
    expect(readOutputResult(storeWith("only"), { id: "out_test0001" })).toEqual({
      content: [{ type: "text", text: `${readOutputLinesHeader(1, 1, 1, false)}\n1:only` }],
      details: { fullOutput: { id: "out_test0001", lines: 1, from: 1, to: 1 } },
    });
  });

  it("logs a read of an output that had a digest", () => {
    const sink = createTestSink();
    installLogger(createLogger({ service: "test", sinks: [sink] }));
    const store = storeWith("only");
    store.noteDigest("out_test0001", "log");
    readOutputResult(store, { id: "out_test0001" });
    expect(sink.events).toContainEqual(
      expect.objectContaining({
        message: "full_output.read_back",
        "full_output.id": "out_test0001",
        "digest.reducer": "log",
      }),
    );
  });
});
