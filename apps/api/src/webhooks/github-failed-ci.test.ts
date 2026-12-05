import { describe, expect, it } from "vitest";
import { failedCiDelivery, formatGithubEventPrompt, githubEventEnv } from "./github-webhook.js";

const HEAD = "a".repeat(40);
const pullRequest = (number: number, overrides: Record<string, unknown> = {}) => ({
  number,
  head: { sha: HEAD, repo: { id: 55 } },
  base: { repo: { id: 55 } },
  ...overrides,
});
const payload = (overrides: Record<string, unknown> = {}, run: Record<string, unknown> = {}) => ({
  action: "completed",
  repository: { id: 55, full_name: "acme/shop" },
  workflow_run: {
    id: 9001,
    run_attempt: 2,
    conclusion: "failure",
    head_sha: HEAD,
    head_commit: { author: { email: "dev@example.test" } },
    pull_requests: [pullRequest(14), pullRequest(12)],
    ...run,
  },
  ...overrides,
});

describe("failedCiDelivery", () => {
  it.each(["failure", "timed_out", "startup_failure"])("matches a %s run", (conclusion) => {
    expect(failedCiDelivery("workflow_run", payload({}, { conclusion }))).toEqual({
      repository: "acme/shop",
      runId: 9001,
      rerunNumber: 2,
      headSha: HEAD,
      conclusion,
      pullRequests: [12, 14],
      headCommitEmail: "dev@example.test",
    });
  });

  it.each(["cancelled", "action_required", "success"])("ignores a %s run", (conclusion) => {
    expect(failedCiDelivery("workflow_run", payload({}, { conclusion }))).toBeNull();
  });

  it("ignores other events and other actions", () => {
    expect(failedCiDelivery("check_suite", payload())).toBeNull();
    expect(failedCiDelivery("workflow_run", payload({ action: "requested" }))).toBeNull();
  });

  it("ignores pull requests from a fork, another repository or an older head", () => {
    const run = (entry: unknown) => payload({}, { pull_requests: [entry] });
    expect(
      failedCiDelivery(
        "workflow_run",
        run(pullRequest(12, { head: { sha: HEAD, repo: { id: 66 } } })),
      ),
    ).toBeNull();
    expect(
      failedCiDelivery("workflow_run", run(pullRequest(12, { base: { repo: { id: 66 } } }))),
    ).toBeNull();
    expect(
      failedCiDelivery(
        "workflow_run",
        run(pullRequest(12, { head: { sha: "b".repeat(40), repo: { id: 55 } } })),
      ),
    ).toBeNull();
    expect(failedCiDelivery("workflow_run", payload({}, { pull_requests: [] }))).toBeNull();
  });

  it("ignores a repository name outside the allowed characters", () => {
    expect(
      failedCiDelivery("workflow_run", payload({ repository: { id: 55, full_name: "acme/$(x)" } })),
    ).toBeNull();
  });

  it("sets the event variables for the command only", () => {
    const failed = failedCiDelivery("workflow_run", payload())!;
    expect(githubEventEnv("workflow_run", payload(), failed)).toEqual({
      EVENT_NAME: "workflow_run",
      EVENT_ACTION: "completed",
      EVENT_CONCLUSION: "failure",
      EVENT_REPOSITORY: "acme/shop",
      EVENT_RUN_ID: "9001",
      EVENT_HEAD_SHA: HEAD,
      EVENT_PULL_REQUESTS: "12 14",
    });
    expect(githubEventEnv("push", { action: "nonsense" }, null)).toEqual({ EVENT_NAME: "push" });
  });

  it("shows the model the conclusion and pull request numbers, never the author", () => {
    const prompt = formatGithubEventPrompt("workflow_run", payload());
    expect(prompt).toContain("failure");
    expect(prompt).toContain("pullRequestNumbers");
    expect(prompt).not.toContain("dev@example.test");
  });
});
