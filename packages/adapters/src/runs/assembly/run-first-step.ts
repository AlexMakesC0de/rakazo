import type { ProcessEvent } from "@rakazo/adapter-kit";
import { COMPUTER_COMMAND_OUTPUT_MAX_CHARS } from "@rakazo/contracts";
import { botCommitEmail, deadlineSignal, redactSecrets, withAbort } from "@rakazo/core";
import type { RunFirstResult } from "@rakazo/db";
import { readTaskInbound } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { redactShellStreams } from "../../computers/sandbox/agent-environment.js";
import { sandboxKindCapabilities } from "../../computers/sandbox/sandbox-kind-capabilities.js";
import { resolveBotWorkspaceCwd } from "../../computers/screens/computer-support.js";
import {
  desktopGuardApplies,
  desktopGuardRefusalMessage,
  protectedComputerLifecycleRefusal,
} from "../../providers/computer/desktop/desktop-command-guard.js";
import { clearRoutineBackoff } from "../../routines/routine-backoff.js";
import { deleteSpentRoutine } from "../../routines/routine-end.js";
import { shellCommandEnvironment } from "../../secrets/bot-secrets.js";
import { enqueueSteeringContinuation } from "../lifecycle/run-lifecycle.js";
import { appendComputerCommand, shellCommandArgv } from "../tools/run-tools-computer.js";
import type { RunContext } from "./run-context.js";
import { addRunSecrets, markReadOutsideContent, recordVaultUse } from "./run-context.js";

export const RUN_FIRST_TIMEOUT_MS = 120_000;
/** About 256 KB of output, both streams together; the rest is dropped while it streams. */
export const RUN_FIRST_OUTPUT_MAX_CHARS = 256 * 1024;
/** The exit code that means there is nothing to do: the run ends without a model call. */
export const RUN_FIRST_NOTHING_TO_DO = 78;

/** The run ended, or goes on with the command's result for its prompt (none without a command). */
export type RunFirstOutcome = { ended: true } | { ended: false; result?: RunFirstResult };

/**
 * Runs a routine's run-first command once per task, before the model's first turn, and saves what
 * it printed so a retry or resume reuses it. Exit 78 ends the run here.
 */
export async function runFirstStep(
  ctx: RunContext,
  options: { timeoutMs?: number } = {},
): Promise<RunFirstOutcome> {
  const { deps, run } = ctx;
  const row = await deps.prisma.task.findUnique({
    where: { id: run.taskId },
    select: { inbound: true },
  });
  const inbound = readTaskInbound(row?.inbound, run.taskId);
  if (!inbound?.runFirst) return { ended: false };
  const result =
    inbound.runFirstResult ??
    (await saveResult(
      ctx,
      await runCommand(ctx, inbound.runFirst, inbound.eventEnv, options.timeoutMs),
    ));
  if (result.status === "nothing_to_do") {
    await endWithoutTurn(ctx, result);
    return { ended: true };
  }
  // A webhook run starts tainted already; a scheduled run's output is not the owner's words either.
  if (run.trigger === "routine")
    await markReadOutsideContent(ctx, `${result.stdout}${result.stderr}`);
  return { ended: false, result };
}

type Streams = { stdout: string; stderr: string; code: number | null };

async function collect(events: AsyncIterable<ProcessEvent>, into: Streams) {
  for await (const event of events) {
    if (event.type === "exit") {
      into.code = event.code;
      return;
    }
    const room = RUN_FIRST_OUTPUT_MAX_CHARS - into.stdout.length - into.stderr.length;
    if (room > 0) into[event.type] += event.data.slice(0, room);
  }
}

async function runCommand(
  ctx: RunContext,
  command: string,
  eventEnv: Record<string, string>,
  timeoutMs = RUN_FIRST_TIMEOUT_MS,
): Promise<RunFirstResult> {
  const { deps, run, runId, bot } = ctx;
  if (desktopGuardApplies(ctx.computer) && protectedComputerLifecycleRefusal(command))
    return {
      stdout: "",
      stderr: "",
      exitCode: null,
      status: "failed",
      reason: desktopGuardRefusalMessage(),
    };
  // Registered for redaction before anything runs, as the shell tool does.
  const commandEnvironment = await shellCommandEnvironment({
    prisma: deps.prisma,
    secretStore: deps.secretStore,
    scope: run,
    registerRedactions: (values) => addRunSecrets(ctx, values),
    keyOutage: "unset",
  });
  // Starting the computer is not part of the command: a computer that cannot start fails the run.
  const computer = await ctx.computer.get("run_first");
  const shellEnvironment =
    ctx.computer.hostEnvironment ??
    (sandboxKindCapabilities(computer.kind).nativeShell
      ? await deps.sandbox.environment?.(computer, ctx.context)
      : undefined);
  const cwd = resolveBotWorkspaceCwd(ctx.computer.mode, bot.id, undefined);
  ctx.computer.checkpoint.markDirty();
  const commandEvent = {
    executionId: `run-first:${runId}`,
    kind: "shell" as const,
    command: redactSecrets(command, ctx.secrets),
    cwd: redactSecrets(cwd ?? ".", ctx.secrets),
  };
  await appendComputerCommand(ctx, {
    ...commandEvent,
    status: "running",
    exitCode: null,
    output: "",
  });
  const signal = deadlineSignal(timeoutMs, ctx.context.signal);
  const streams: Streams = { stdout: "", stderr: "", code: null };
  let failure: string | undefined;
  try {
    const events = deps.sandbox.execute(
      computer,
      {
        argv: shellCommandArgv(ctx, command, shellEnvironment),
        cwd,
        // The owner's credentials win over an event variable of the same name.
        env: { ...eventEnv, BOT_COMMIT_EMAIL: botCommitEmail(bot.id), ...commandEnvironment.env },
        unsetEnv: commandEnvironment.unsetEnv,
        timeoutMs,
      },
      { ...ctx.context, signal },
    );
    await withAbort(collect(events, streams), signal, "Run first timed out.");
  } catch (error) {
    // The run itself stopped: nothing to report to a model that will not run.
    if (ctx.context.signal.aborted) throw error;
    // A command that could not run, or ran out of time, is reported to the model instead.
    failure = signal.aborted
      ? `stopped after ${Math.round(timeoutMs / 1000)} seconds`
      : redactSecrets(error instanceof Error ? error.message : String(error), ctx.secrets);
    getLogger().warn("run_first.unfinished", { "run.id": runId, timedOut: signal.aborted });
  } finally {
    for (const item of commandEnvironment.used) await recordVaultUse(ctx, "run_first", item);
  }
  const safe = redactShellStreams(streams, ctx.secrets);
  await appendComputerCommand(ctx, {
    ...commandEvent,
    status: "done",
    exitCode: streams.code ?? 1,
    output: `${safe.stdout}${safe.stderr}`.slice(-COMPUTER_COMMAND_OUTPUT_MAX_CHARS),
  });
  return {
    stdout: safe.stdout,
    stderr: safe.stderr,
    exitCode: streams.code,
    status: failure
      ? signal.aborted
        ? "timed_out"
        : "failed"
      : streams.code === RUN_FIRST_NOTHING_TO_DO
        ? "nothing_to_do"
        : "done",
    ...(failure ? { reason: failure } : {}),
  };
}

/**
 * Saves the result once, while this attempt still holds the run. Two attempts at once may both
 * have run the command (delivery is at-least-once); the first saved result is the one every
 * later attempt uses.
 */
async function saveResult(ctx: RunContext, result: RunFirstResult): Promise<RunFirstResult> {
  const { deps, run, runId, workerId, fence } = ctx;
  return deps.prisma.$transaction(async (tx) => {
    const held = await tx.run.count({
      where: { id: runId, status: "running", leaseOwner: workerId, leaseFence: fence },
    });
    if (!held) return result;
    await tx.$queryRaw`SELECT id FROM tasks WHERE id = ${run.taskId} FOR UPDATE`;
    const row = await tx.task.findUnique({ where: { id: run.taskId }, select: { inbound: true } });
    const stored = readTaskInbound(row?.inbound, run.taskId);
    if (!stored) return result;
    if (stored.runFirstResult) return stored.runFirstResult;
    await tx.task.update({
      where: { id: run.taskId },
      data: { inbound: { ...stored, runFirstResult: result } },
    });
    return result;
  });
}

/** The last line of the output, the trailing line break aside; empty means no note. */
function lastLine(stdout: string): string {
  const body = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
  return body.slice(body.lastIndexOf("\n") + 1).trim();
}

/** Nothing to do: the run completes without a model call, with the command's note if it left one. */
async function endWithoutTurn(ctx: RunContext, result: RunFirstResult) {
  const { deps, run, runId, bot, thread } = ctx;
  const note = lastLine(result.stdout);
  await ctx.computer.checkpoint.flush();
  ctx.state.terminalCheckpointComplete = true;
  const completed = await deps.events.finalizeRun({
    spaceId: run.spaceId,
    threadId: thread.id,
    botId: bot.id,
    runId,
    taskId: run.taskId,
    attemptId: ctx.attempt.id,
    leaseOwner: ctx.workerId,
    leaseFence: ctx.fence,
    outcome: "completed",
    blocks: note ? [{ kind: "text", text: redactSecrets(note, ctx.secrets) }] : [],
  });
  if (!completed) return;
  ctx.stopHeartbeatAfterCompletion();
  if (run.trigger === "routine" && run.routineId) {
    await clearRoutineBackoff(deps, { routineId: run.routineId, userId: run.userId });
    await deleteSpentRoutine(deps, {
      spaceId: run.spaceId,
      routineId: run.routineId,
      userId: run.userId,
    });
  }
  await enqueueSteeringContinuation(deps, completed.continuationRunId);
}
