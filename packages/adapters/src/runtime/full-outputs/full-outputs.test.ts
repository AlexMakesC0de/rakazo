import { describe, expect, it } from "vitest";
import { FULL_OUTPUT_LINE_MAX_CHARS, FullOutputs, randomFullOutputId } from "./full-outputs.js";

const counter = () => {
  let n = 0;
  return () => `out_test${String(++n).padStart(4, "0")}`;
};

describe("FullOutputs", () => {
  it("gives each output an out_ id and counts its lines", () => {
    expect(randomFullOutputId()).toMatch(/^out_[a-z0-9]{8}$/);
    const store = new FullOutputs(undefined, counter());
    expect(store.keep({ toolName: "shell", toolCallId: "call-1", text: "one\ntwo\n" })).toEqual({
      id: "out_test0001",
      lines: 2,
    });
    expect(store.get("out_test0001")).toEqual({
      id: "out_test0001",
      toolName: "shell",
      toolCallId: "call-1",
      text: "one\ntwo\n",
      lines: 2,
      cut: false,
    });
  });

  it("cuts an output over the entry limit at its last line break before the limit", () => {
    const store = new FullOutputs({ entry: 20, run: 100 }, counter());
    const { id, lines } = store.keep({ toolName: "shell", text: "aaaa\nbbbb\ncccc\ndddd\neeee\n" });
    expect(lines).toBe(4);
    expect(store.get(id)).toMatchObject({ text: "aaaa\nbbbb\ncccc\ndddd", cut: true });
  });

  it("continues a line longer than the line width on the next lines, never inside a pair", () => {
    const store = new FullOutputs(undefined, counter());
    const head = "a".repeat(FULL_OUTPUT_LINE_MAX_CHARS - 1);
    const tail = "b".repeat(FULL_OUTPUT_LINE_MAX_CHARS);
    const { id, lines } = store.keep({ toolName: "shell", text: `short\n${head}😀${tail}` });
    expect(lines).toBe(4);
    expect(store.get(id)?.text).toBe(`short\n${head}\n😀${tail.slice(0, -2)}\n${tail.slice(-2)}`);
  });

  it("drops the oldest outputs when a new one would pass the run limit", () => {
    const store = new FullOutputs({ entry: 100, run: 25 }, counter());
    const first = store.keep({ toolName: "shell", text: "a".repeat(10) });
    const second = store.keep({ toolName: "shell", text: "b".repeat(10) });
    const third = store.keep({ toolName: "shell", text: "c".repeat(10) });
    expect(store.get(first.id)).toBeUndefined();
    expect(store.get(second.id)?.text).toBe("b".repeat(10));
    expect(store.get(third.id)?.text).toBe("c".repeat(10));
  });

  it("returns the same id when a tool's same text is kept again", () => {
    const store = new FullOutputs(undefined, counter());
    const first = store.keep({ toolName: "shell", text: "same log" });
    expect(store.keep({ toolName: "shell", text: "same log" })).toEqual(first);
    expect(store.keep({ toolName: "web_search", text: "same log" }).id).not.toBe(first.id);
  });
});
