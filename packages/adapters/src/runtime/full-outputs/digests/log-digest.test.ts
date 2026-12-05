import { expectLinearTime } from "@rakazo/contracts/test-timing";
import { describe, expect, it } from "vitest";
import {
  digestErrorLine,
  digestErrors,
  digestLocations,
  digestLocationsLeftOut,
} from "../../context/runtime-context.prompt.js";
import { isErrorLine, LOG_DIGEST_MAX_CHARS, logDigest } from "./log-digest.js";

/** 30 passing lines (collapsed to one), the failure from line 31, then 5 more passing lines. */
const padded = (failure: string[]) =>
  [
    ...Array.from({ length: 30 }, (_, n) => `  ✓ passing case ${n + 1}`),
    ...failure,
    ...Array.from({ length: 5 }, (_, n) => `  ✓ later case ${n + 1}`),
  ].join("\n");

describe("logDigest", () => {
  it.each([
    ["vitest", ["FAIL src/cart.test.ts > cart > adds tax", " ❯ src/cart.test.ts:42:18"], 31],
    ["jest", ["  ● cart › adds tax", "", "    expect(received).toBe(expected)"], 31],
    [
      "tsc",
      ["src/cart.ts(12,7): error TS2322: Type 'string' is not assignable to type 'number'."],
      31,
    ],
    [
      "eslint",
      ["/repo/src/cart.ts", "  12:7  error  'total' is never reassigned  prefer-const"],
      32,
    ],
    ["pytest", ["FAILED tests/test_cart.py::test_tax - assert 10.04 == 10.05"], 31],
    ["npm", ["npm ERR! code ELIFECYCLE", "npm ERR! errno 1"], 31],
    ["cargo", ["thread 'tests::adds_tax' panicked at src/lib.rs:10:9:", "assertion failed"], 31],
    ["go test", ["--- FAIL: TestTax (0.00s)", "    cart_test.go:14: got 10.04, want 10.05"], 31],
    ["mocha", ["  1 failing", "", "  1) cart adds tax:"], 31],
    ["make", ["make: *** [Makefile:12: build] Error 2"], 31],
    ["python", ["Traceback (most recent call last):", '  File "app.py", line 3, in <module>'], 31],
  ])("names the %s failure with its line number", (_runner, failure, line) => {
    const errorLine = failure[line - 31]!.trimStart();
    expect(logDigest(padded(failure), 1)).toContain(digestErrorLine(line, errorLine));
  });

  it("opens with the exit code and the summary lines", () => {
    const run = `${padded(["FAIL src/cart.test.ts > cart > adds tax"])}\n\n Test Files  1 failed | 24 passed (25)\n      Tests  1 failed | 960 passed (961)`;
    expect(
      logDigest(run, 1)!.startsWith(
        "exit code: 1\nTest Files  1 failed | 24 passed (25)\nTests  1 failed | 960 passed (961)\n",
      ),
    ).toBe(true);
  });

  it("lists each distinct file location once", () => {
    const log = "    at src/cart.ts:42:18\n    at src/cart.ts:42:18\nsee src/lib.rs:10:9.";
    expect(logDigest(log, 1)).toContain(
      `${digestLocations(2)}\nsrc/cart.ts:42:18\nsrc/lib.rs:10:9`,
    );
  });

  it("keeps the first error blocks whole within the cap and says how many were left out", () => {
    const log = Array.from({ length: 300 }, (_, n) =>
      [
        `error: cannot find value \`value_${n}\` in this scope`,
        `  --> src/lib.rs:${n + 1}:5`,
        "",
      ].join("\n"),
    ).join("\n");
    const digest = logDigest(log, 101)!;
    expect(digest.length).toBeLessThanOrEqual(LOG_DIGEST_MAX_CHARS);
    expect(digest).toContain(digestErrors(300));
    expect(digest).toContain(
      digestErrorLine(1, "error: cannot find value `value_0` in this scope"),
    );
    expect(digest).toMatch(/^\(\d+ more errors left out\)$/m);
  });

  it("shows the first error and truthful counts when the summary and locations are long", () => {
    const location = (n: number) =>
      `/home/runner/work/app/${"nested/".repeat(20)}file_${n}.ts:${n}:1`;
    const log = [
      "error: the first build step broke",
      "error: the second build step broke",
      "error: the third build step broke",
      ...Array.from({ length: 25 }, (_, n) => `    at ${location(n + 1)}`),
      ...Array.from({ length: 10 }, (_, n) => `Tests ${n + 1}: ${"case passed, ".repeat(10)}`),
    ].join("\n");
    const digest = logDigest(log, 1)!;
    expect(digest.length).toBeLessThanOrEqual(LOG_DIGEST_MAX_CHARS);
    expect(digest).toContain(
      `${digestErrors(3)}\n${digestErrorLine(1, "error: the first build step broke")}`,
    );
    const errorsLeftOut = Number(digest.match(/^\((\d+) more errors? left out\)$/m)?.[1] ?? 0);
    expect(digest.match(/^L\d+: /gm)!.length + errorsLeftOut).toBe(3);
    expect(digest).toContain(digestLocations(25));
    const locationsShown = digest.split("\n").filter((line) => line.startsWith("/home/")).length;
    expect(digest).toContain(digestLocationsLeftOut(25 - locationsShown));
  });

  it("keeps consecutive error lines that differ only in their numbers", () => {
    const log = [
      "src/a.ts(12,7): error TS2322: Type 'string' is not assignable to type 'number'.",
      "src/a.ts(13,7): error TS2322: Type 'string' is not assignable to type 'number'.",
      "src/a.ts(14,7): error TS2322: Type 'string' is not assignable to type 'number'.",
    ].join("\n");
    const digest = logDigest(log, 2)!;
    expect(digest).toContain(digestErrors(3));
    expect(digest).toContain("L3: src/a.ts(14,7)");
    expect(digest).not.toContain("(x");
  });

  it("is null for a clean exit", () => {
    expect(logDigest(padded([]), 0)).toBeNull();
  });

  it("is null for prose that mentions an error", () => {
    expect(logDigest("We fixed the Error: handling in prose.\nAll good.", 0)).toBeNull();
  });

  // The shape of `gh run view --log-failed` after the run-first script strips the job, step and
  // timestamp columns. Built from GitHub's documented markers; no real capture was available offline.
  const failedLog = [
    "##[group]Run pnpm vitest run",
    "pnpm vitest run",
    "##[endgroup]",
    ...Array.from({ length: 30 }, (_, n) => ` ✓ src/case-${n}.test.ts (4 tests) 3ms`),
    " ❯ src/cart.test.ts (3 tests | 1 failed) 12ms",
    "##[error]AssertionError: expected 10.04 to equal 10.05",
    " ❯ src/cart.test.ts:42:18",
    " Test Files  1 failed | 30 passed (31)",
    "##[error]Process completed with exit code 1.",
  ].join("\n");

  it("finds GitHub's ##[error] lines in a failed job's log", () => {
    expect(isErrorLine("##[error]Process completed with exit code 1.")).toBe(true);
    expect(logDigest(failedLog, 1)).toContain(
      "##[error]AssertionError: expected 10.04 to equal 10.05",
    );
  });

  it("runs in linear time", () => {
    const lines = [
      `${" ".repeat(100_000)}x`,
      "a".repeat(100_000),
      `error TS${"1".repeat(100_000)}x`,
      `make: *** ${"Error ".repeat(20_000)}`,
      `${"a/".repeat(50_000)}x.ts:`,
      `${"1".repeat(100_000)}:`,
      `● ${"Console".repeat(20_000)}`,
      `${"=".repeat(100_000)} passed`,
      `##[error]${"#[error]".repeat(20_000)}`,
    ];
    expectLinearTime(() => logDigest(lines.join("\n"), 1));
  });
});
