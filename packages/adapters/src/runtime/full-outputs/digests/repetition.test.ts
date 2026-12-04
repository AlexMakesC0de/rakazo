import { expectLinearTime } from "@rakazo/contracts/test-timing";
import { describe, expect, it } from "vitest";
import { collapsedLines, collapseRepeats, repetitionDigest } from "./repetition.js";

describe("collapseRepeats", () => {
  it("keeps the first of lines that differ only in their numbers, with a count", () => {
    const pulls = Array.from({ length: 40 }, (_, n) => `Downloading ${n + 1}/40`).join("\n");
    expect(collapseRepeats(`${pulls}\nDone`)).toBe("Downloading 1/40 (x40)\nDone");
  });

  it("never merges blank lines or lines whose words differ", () => {
    expect(collapseRepeats("build ok\n\n\nbuild failed")).toBe("build ok\n\n\nbuild failed");
  });

  it("numbers each kept line by its line in the original text", () => {
    expect(collapsedLines(["a 1", "a 2", "b", "c"])).toEqual([
      { n: 1, text: "a 1 (x2)" },
      { n: 3, text: "b" },
      { n: 4, text: "c" },
    ]);
  });

  it("runs in linear time", () => {
    expectLinearTime(() => collapseRepeats(`${"1".repeat(200_000)}\n${"2".repeat(200_000)}`));
  });
});

describe("repetitionDigest", () => {
  it("is null when collapsing saves less than half the text", () => {
    expect(repetitionDigest("one\ntwo\nthree\nthree")).toBeNull();
  });
});
