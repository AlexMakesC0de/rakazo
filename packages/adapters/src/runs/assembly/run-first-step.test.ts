import type { ProcessEvent } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import type * as BotSecrets from "../../secrets/bot-secrets.js";
import type { RunContext } from "./run-context.js";
import { RUN_FIRST_OUTPUT_MAX_CHARS, runFirstStep } from "./run-first-step.js";

vi.mock("../../secrets/bot-secrets.js", async (importOriginal) => ({
  ...(await importOriginal<typeof BotSecrets>()),
  // One command credential, registered for redaction as the real loader does.
  shellCommandEnvironment: async (input: { registerRedactions: (values: string[]) => void }) => {
    input.registerRedactions(["fake-gh-token-1234"]);
    return { env: { GH_TOKEN: "fake-gh-token-1234" }, unsetEnv: [], used: [] };
  },
}));

type Inbound = Record<string, unknown> | null;

function fixture(options: {
  inbound: Inbound;
  events?: () => AsyncIterable<ProcessEvent>;
  trigger?: string;
}) {
  let stored: Inbound = options.inbound;
  const requests: Array<{ argv: string[]; env?: Record<string, string> }> = [];
  const finalizeRun = vi.fn(async (_input: Record<string, unknown>) => ({
    continuationRunId: null,
  }));
  const prisma = {
    task: {
      findUnique: vi.fn(async () => ({ inbound: stored })),
      update: vi.fn(async ({ data }: { data: { inbound: Inbound } }) => {
        stored = data.inbound;
      }),
    },
    run: { count: vi.fn(async () => 1) },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (work: (tx: unknown) => unknown) => work(prisma)),
  };
  const secrets: string[] = [];
  const ctx = {
    deps: {
      prisma,
      secretStore: {},
      sandbox: {
        execute: (
          _computer: unknown,
          request: { argv: string[]; env?: Record<string, string> },
        ) => {
          requests.push(request);
          return options.events
            ? options.events()
            : (async function* () {
                yield { type: "stdout", data: "ok\n" } as ProcessEvent;
                yield { type: "exit", code: 0 } as ProcessEvent;
              })();
        },
      },
      events: { append: vi.fn(async () => ({ seq: 1 })), finalizeRun },
      jobs: { enqueue: vi.fn(async () => undefined) },
    },
    run: {
      id: "run-1",
      spaceId: "space-1",
      userId: "user-1",
      botId: "bot-1",
      taskId: "task-1",
      trigger: options.trigger ?? "webhook",
      routineId: "routine-1",
    },
    runId: "run-1",
    workerId: "worker-1",
    fence: 1,
    attempt: { id: "attempt-1" },
    bot: { id: "bot-1" },
    thread: { id: "thread-1" },
    context: { signal: new AbortController().signal },
    secrets,
    computer: {
      get: vi.fn(async () => ({ id: "c-1", kind: "docker" })),
      stored: { id: "computer-1", kind: "docker" },
      mode: "dedicated",
      graphical: false,
      hostEnvironment: undefined,
      checkpoint: { markDirty: () => undefined, flush: vi.fn(async () => undefined) },
    },
    state: {
      reply: { pendingProgress: "", redactor: { finish: () => "" } },
      vaultUses: new Set<string>(),
      tainted: false,
    },
    stopHeartbeatAfterCompletion: vi.fn(),
  } as unknown as RunContext;
  return { ctx, prisma, requests, finalizeRun, stored: () => stored };
}

const inbound = (extra: Record<string, unknown> = {}) => ({
  routineId: "routine-1",
  runFirst: "ci-report",
  eventEnv: { EVENT_NAME: "workflow_run", EVENT_HEAD_SHA: "a".repeat(40) },
  ...extra,
});

describe("runFirstStep", () => {
  it("does nothing for a task without a command", async () => {
    const f = fixture({ inbound: null });
    expect(await runFirstStep(f.ctx)).toEqual({ ended: false });
    expect(f.requests).toEqual([]);
  });

  it("runs the command once with the event variables and credentials, and saves it redacted", async () => {
    const f = fixture({
      inbound: inbound(),
      events: async function* () {
        yield { type: "stdout", data: "token fake-gh-token-1234\n" };
        yield { type: "exit", code: 1 };
      },
    });
    const outcome = await runFirstStep(f.ctx);
    expect(f.requests[0]!.env).toMatchObject({
      EVENT_NAME: "workflow_run",
      BOT_COMMIT_EMAIL: "bot-bot-1@users.noreply.invalid",
      GH_TOKEN: "fake-gh-token-1234",
    });
    expect(f.requests[0]!.argv).toContain("rakazo-background-launch");
    expect(outcome.ended).toBe(false);
    const result = outcome.ended ? undefined : outcome.result;
    expect(result).toMatchObject({ stderr: "", exitCode: 1, status: "done" });
    expect(result!.stdout).not.toContain("fake-gh-token-1234");
    expect(f.stored()).toMatchObject({ runFirstResult: { exitCode: 1, status: "done" } });
    // A resumed attempt reuses the saved result.
    await runFirstStep(f.ctx);
    expect(f.requests).toHaveLength(1);
  });

  it("caps the output while it streams", async () => {
    const f = fixture({
      inbound: inbound(),
      events: async function* () {
        for (let i = 0; i < 40; i++) yield { type: "stdout", data: "x".repeat(10_000) };
        yield { type: "exit", code: 0 };
      },
    });
    const outcome = await runFirstStep(f.ctx);
    expect(outcome.ended ? 0 : outcome.result!.stdout.length).toBe(RUN_FIRST_OUTPUT_MAX_CHARS);
  });

  it("tells the model about a command that timed out", async () => {
    const f = fixture({
      inbound: inbound(),
      events: async function* () {
        yield { type: "stdout", data: "partial\n" };
        await new Promise(() => undefined);
      },
    });
    const outcome = await runFirstStep(f.ctx, { timeoutMs: 20 });
    expect(outcome).toMatchObject({
      ended: false,
      result: { stdout: "partial\n", exitCode: null, status: "timed_out" },
    });
  });

  it("ends the run on exit 78 with its last line as the note, or with none", async () => {
    const withNote = fixture({
      inbound: inbound(),
      events: async function* () {
        yield { type: "stdout", data: "checked\nPull request #12 is closed.\n" };
        yield { type: "exit", code: 78 };
      },
    });
    expect(await runFirstStep(withNote.ctx)).toEqual({ ended: true });
    expect(withNote.finalizeRun.mock.calls[0]![0]).toMatchObject({
      outcome: "completed",
      blocks: [{ kind: "text", text: "Pull request #12 is closed." }],
    });
    const silent = fixture({
      inbound: inbound(),
      events: async function* () {
        yield { type: "stdout", data: "facts\n\n" };
        yield { type: "exit", code: 78 };
      },
    });
    expect(await runFirstStep(silent.ctx)).toEqual({ ended: true });
    expect(silent.finalizeRun.mock.calls[0]![0]).toMatchObject({ blocks: [] });
  });

  it("saves nothing once the attempt lost the run, and keeps a result another attempt saved first", async () => {
    const lost = fixture({ inbound: inbound() });
    lost.prisma.run.count.mockResolvedValueOnce(0);
    const outcome = await runFirstStep(lost.ctx);
    expect(outcome).toMatchObject({ ended: false, result: { stdout: "ok\n" } });
    expect(lost.prisma.task.update).not.toHaveBeenCalled();

    const raced = fixture({ inbound: inbound() });
    const first = { stdout: "first\n", stderr: "", exitCode: 0, status: "done" as const };
    raced.prisma.task.findUnique
      .mockResolvedValueOnce({ inbound: inbound() })
      .mockResolvedValueOnce({ inbound: inbound({ runFirstResult: first }) });
    expect(await runFirstStep(raced.ctx)).toEqual({ ended: false, result: first });
    expect(raced.prisma.task.update).not.toHaveBeenCalled();
  });

  it("refuses a command that would stop the shared desktop", async () => {
    const f = fixture({ inbound: inbound({ runFirst: "kill -9 -1" }) });
    Object.assign(f.ctx.computer, {
      graphical: true,
      stored: { id: "computer-1", kind: "docker" },
    });
    const outcome = await runFirstStep(f.ctx);
    expect(f.requests).toEqual([]);
    expect(outcome).toMatchObject({ ended: false, result: { exitCode: null, status: "failed" } });
  });

  it("stops the command and saves nothing when the run itself is stopped", async () => {
    const run = new AbortController();
    const f = fixture({
      inbound: inbound(),
      events: async function* () {
        yield { type: "stdout", data: "partial\n" };
        run.abort(new Error("run cancelled"));
        await new Promise(() => undefined);
      },
    });
    Object.assign(f.ctx, { context: { signal: run.signal } });
    await expect(runFirstStep(f.ctx)).rejects.toThrow("run cancelled");
    expect(f.prisma.task.update).not.toHaveBeenCalled();
  });

  it("marks a scheduled run as having read outside text", async () => {
    const f = fixture({ inbound: inbound({ eventEnv: {} }), trigger: "routine" });
    await runFirstStep(f.ctx);
    expect(f.ctx.state.tainted).toBe(true);
  });
});
