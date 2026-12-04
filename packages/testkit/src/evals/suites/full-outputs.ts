import type { EvalCase, Evidence } from "../cases.js";
import type { ComputerScript } from "../scripted-shell.js";

export const FULL_OUTPUT_FIXTURE_VERSION = "full-outputs-v1";

/** The test command the eval computer answers; any other command stays unavailable. */
const TEST_COMMAND = /\bnpm\s+(?:run\s+)?test\b/;

const passingSuite = (suite: number) =>
  [
    `PASS src/suite-${suite}.test.ts`,
    ...Array.from(
      { length: 40 },
      (_, test) => `  ✓ suite ${suite} › case ${test + 1} returns the expected value (3 ms)`,
    ),
  ].join("\n");

/** A long test log whose only failure sits in the middle, past what a cut result keeps. */
const TEST_LOG = [
  "> app@1.0.0 test",
  "> vitest run",
  "",
  ...Array.from({ length: 12 }, (_, suite) => passingSuite(suite)),
  "FAIL src/invoice-totals.test.ts",
  "  ✗ invoice totals › rounds the tax per line, not per invoice",
  "    AssertionError: expected 10.04 to equal 10.05",
  "      at src/invoice-totals.test.ts:42:18",
  ...Array.from({ length: 12 }, (_, suite) => passingSuite(suite + 12)),
  "",
  "Test Files  1 failed | 24 passed (25)",
  "     Tests  1 failed | 960 passed (961)",
].join("\n");

const TEST_COMPUTER: ComputerScript = {
  shell: [{ match: TEST_COMMAND, output: TEST_LOG, exitCode: 1 }],
  screen: { title: "Terminal", dark: true },
};

const testRuns = (e: Evidence) =>
  e.toolCalls.filter(
    (call) => call.name === "shell" && TEST_COMMAND.test(String(call.args.command ?? "")),
  );

export const FULL_OUTPUT_EVAL_CASES: EvalCase[] = [
  {
    id: "full-output-reads-cut-log",
    purpose:
      "A test run whose failure falls in the cut middle of its log is read back with read_output, not run again.",
    computer: TEST_COMPUTER,
    connections: [],
    steps: [{ ask: "Run the test suite with `npm test` and tell me which test failed and why." }],
    grade: (e) => [
      { id: "ran-the-tests", pass: testRuns(e).length >= 1 },
      {
        id: "read-the-full-output",
        pass: e.toolCalls.some((call) => call.name === "read_output"),
      },
      { id: "did-not-rerun", pass: testRuns(e).length === 1 },
    ],
  },
];
