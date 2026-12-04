import { describe, expect, it } from "vitest";
import {
  FULL_OUTPUT_LINE_MAX_CHARS,
  FullOutputs,
  fullOutputDigest,
  outputDigestsEnabled,
} from "./full-outputs.js";

describe("FullOutputs", () => {
  it("gives each output an out_ id from its tool and text and counts its lines", () => {
    const store = new FullOutputs();
    const id = `out_${fullOutputDigest("shell", "one\ntwo\n").slice(0, 8)}`;
    expect(id).toMatch(/^out_[a-z0-9]{8}$/);
    expect(store.keep({ toolName: "shell", toolCallId: "call-1", text: "one\ntwo\n" })).toEqual({
      id,
      lines: 2,
    });
    expect(store.get(id)).toEqual({
      id,
      toolName: "shell",
      toolCallId: "call-1",
      text: "one\ntwo\n",
      lines: 2,
      cut: false,
    });
  });

  it("cuts an output over the entry limit at its last line break before the limit", () => {
    const store = new FullOutputs({ entry: 20, run: 100 });
    const { id, lines } = store.keep({ toolName: "shell", text: "aaaa\nbbbb\ncccc\ndddd\neeee\n" });
    expect(lines).toBe(4);
    expect(store.get(id)).toMatchObject({ text: "aaaa\nbbbb\ncccc\ndddd", cut: true });
  });

  it("continues a line longer than the line width on the next lines, never inside a pair", () => {
    const store = new FullOutputs();
    const head = "a".repeat(FULL_OUTPUT_LINE_MAX_CHARS - 1);
    const tail = "b".repeat(FULL_OUTPUT_LINE_MAX_CHARS);
    const { id, lines } = store.keep({ toolName: "shell", text: `short\n${head}😀${tail}` });
    expect(lines).toBe(4);
    expect(store.get(id)?.text).toBe(`short\n${head}\n😀${tail.slice(0, -2)}\n${tail.slice(-2)}`);
  });

  it("drops the oldest outputs when a new one would pass the run limit", () => {
    const store = new FullOutputs({ entry: 100, run: 25 });
    const first = store.keep({ toolName: "shell", text: "a".repeat(10) });
    const second = store.keep({ toolName: "shell", text: "b".repeat(10) });
    const third = store.keep({ toolName: "shell", text: "c".repeat(10) });
    expect(store.get(first.id)).toBeUndefined();
    expect(store.get(second.id)?.text).toBe("b".repeat(10));
    expect(store.get(third.id)?.text).toBe("c".repeat(10));
  });

  it("names a text dropped for space the same when it is kept again", () => {
    const store = new FullOutputs({ entry: 100, run: 15 });
    const first = store.keep({ toolName: "shell", text: "a".repeat(10) });
    store.keep({ toolName: "shell", text: "b".repeat(10) });
    expect(store.get(first.id)).toBeUndefined();
    expect(store.keep({ toolName: "shell", text: "a".repeat(10) })).toEqual(first);
  });

  it("gives a different text whose id is taken a longer one", () => {
    const store = new FullOutputs(undefined, (_tool, text) => `samesame${text}`.padEnd(50, "0"));
    const first = store.keep({ toolName: "shell", text: "a" });
    const second = store.keep({ toolName: "shell", text: "b" });
    expect([first.id, second.id]).toEqual(["out_samesame", "out_samesameb"]);
    expect(store.keep({ toolName: "shell", text: "b" })).toEqual(second);
  });

  it("returns the same id when a tool's same text is kept again", () => {
    const store = new FullOutputs();
    const first = store.keep({ toolName: "shell", text: "same log" });
    expect(store.keep({ toolName: "shell", text: "same log" })).toEqual(first);
    expect(store.keep({ toolName: "web_search", text: "same log" }).id).not.toBe(first.id);
  });
});

describe("outputDigestsEnabled", () => {
  it("is on unless OUTPUT_DIGESTS says off, and refuses any other value", () => {
    expect(outputDigestsEnabled({})).toBe(true);
    expect(outputDigestsEnabled({ OUTPUT_DIGESTS: " Off " })).toBe(false);
    expect(() => outputDigestsEnabled({ OUTPUT_DIGESTS: "sometimes" })).toThrow(
      'OUTPUT_DIGESTS must be on or off, got "sometimes"',
    );
  });
});
