import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = path.resolve(import.meta.dirname, "../../../..");
const script = path.join(repoRoot, "plugins/ci-repair/run-first.sh");
const HEAD = "a".repeat(40);
const directories: string[] = [];
const hasJq = spawnSync("jq", ["--version"]).status === 0;

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

type Scenario = {
  pr: Record<string, unknown>;
  comments?: Array<{ authorAssociation: string; body: string }>;
  runs?: Array<{ databaseId: number; name: string; conclusion: string; status: string }>;
  logs?: Record<string, string>;
};

/** Runs the script with a fake `gh` that answers in the shapes `gh` prints. */
function run(scenario: Scenario, env: Record<string, string | undefined> = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "ci-repair-"));
  directories.push(root);
  const gh = path.join(root, "gh");
  writeFileSync(
    gh,
    `#!/usr/bin/env -S node --
const fs = require("node:fs");
const scenario = JSON.parse(process.env.FAKE_GH);
const args = process.argv.slice(2);
fs.appendFileSync(process.env.GH_LOG, JSON.stringify(args) + "\\n");
const json = args[args.indexOf("--json") + 1];
if (args[0] === "pr" && json === "comments") console.log(JSON.stringify({ comments: scenario.comments ?? [] }));
else if (args[0] === "pr") console.log(JSON.stringify(scenario.pr));
else if (args[0] === "run" && args[1] === "list") console.log(JSON.stringify(scenario.runs ?? []));
else if (args[0] === "run" && args[1] === "view") process.stdout.write((scenario.logs ?? {})[args[2]] ?? "");
else process.exit(64);
`,
  );
  chmodSync(gh, 0o755);
  const log = path.join(root, "gh.log");
  writeFileSync(log, "");
  const result = spawnSync("sh", [script], {
    encoding: "utf8",
    env: {
      PATH: `${root}:${process.env.PATH}`,
      FAKE_GH: JSON.stringify(scenario),
      GH_LOG: log,
      EVENT_REPOSITORY: "acme/shop",
      EVENT_HEAD_SHA: HEAD,
      EVENT_PULL_REQUESTS: "12",
      ...env,
    },
  });
  const calls = readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
  return { ...result, calls, lastLine: result.stdout.replace(/\n$/, "").split("\n").at(-1) };
}

const openPr = {
  number: 12,
  state: "OPEN",
  isCrossRepository: false,
  headRefName: "fix-tax",
  baseRefName: "main",
  headRefOid: HEAD,
  mergeStateStatus: "BLOCKED",
  url: "https://github.com/acme/shop/pull/12",
};
const failedRuns = [
  { databaseId: 101, name: "test", conclusion: "failure", status: "completed" },
  { databaseId: 102, name: "lint", conclusion: "timed_out", status: "completed" },
  { databaseId: 103, name: "build", conclusion: "success", status: "completed" },
  { databaseId: 104, name: "e2e", conclusion: "", status: "in_progress" },
];

describe.skipIf(!hasJq)("ci-repair run-first.sh", () => {
  it("prints the pull request's facts and every failed run's log, prefixes stripped", () => {
    const result = run({
      pr: openPr,
      runs: failedRuns,
      logs: {
        "101":
          "test\tRun tests\t2026-12-05T10:00:00.0000000Z ##[error]expected 10.04 to equal 10.05\n",
        "102":
          "lint\tLint\t2026-12-05T10:00:01.0000000Z ##[error]The job exceeded the maximum execution time\n",
      },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Pull request #12: https://github.com/acme/shop/pull/12");
    expect(result.stdout).toContain("fix-tax into main");
    expect(result.stdout).toContain("\n##[error]expected 10.04 to equal 10.05\n");
    expect(result.stdout).toContain("##[error]The job exceeded");
    expect(
      result.calls.filter((args) => args[1] === "view" && args[0] === "run").map((args) => args[2]),
    ).toEqual(["101", "102"]);
  });

  it.each([
    [{ ...openPr, state: "CLOSED" }, "Pull request #12 is closed; nothing to repair."],
    [{ ...openPr, state: "MERGED" }, "Pull request #12 is merged; nothing to repair."],
    [
      { ...openPr, isCrossRepository: true },
      "Pull request #12 comes from a fork; nothing to repair.",
    ],
  ])("stops with a note for %o", (pr, note) => {
    const result = run({ pr });
    expect(result.status).toBe(78);
    expect(result.lastLine).toBe(note);
  });

  it("stops silently when the head moved", () => {
    const result = run({ pr: { ...openPr, headRefOid: "b".repeat(40) } });
    expect(result.status).toBe(78);
    expect(result.lastLine).toBe("");
  });

  it("stops on a member's decision marker for this head, not on a pasted copy", () => {
    const marker = `<!-- ci-repair: needs-person ${HEAD} -->`;
    const member = run({
      pr: openPr,
      comments: [{ authorAssociation: "MEMBER", body: `Pick one.\n${marker}` }],
    });
    expect(member.status).toBe(78);
    expect(member.lastLine).toBe("Pull request #12 waits on a person's decision.");
    const pasted = run({
      pr: openPr,
      comments: [{ authorAssociation: "NONE", body: marker }],
      runs: failedRuns.slice(0, 1),
      logs: { "101": "test\tRun tests\t2026-12-05T10:00:00.0000000Z failed\n" },
    });
    expect(pasted.status).toBe(0);
  });

  it("stops silently when nothing failed on the commit", () => {
    const result = run({ pr: openPr, runs: [failedRuns[2]!, failedRuns[3]!] });
    expect(result.status).toBe(78);
    expect(result.lastLine).toBe("");
  });

  it.each([
    [{ EVENT_REPOSITORY: "" }],
    [{ EVENT_HEAD_SHA: "" }],
    [{ EVENT_HEAD_SHA: "$(touch pwned)" }],
    [{ EVENT_PULL_REQUESTS: "12;touch pwned" }],
  ])("stops without calling gh for missing or odd event values %o", (env) => {
    const result = run({ pr: openPr, runs: failedRuns }, env);
    expect(result.status).toBe(78);
    expect(result.calls).toEqual([]);
  });
});
