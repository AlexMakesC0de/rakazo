import type { InboundSource } from "@rakazo/adapters";
import type { SendUserMessageInput } from "@rakazo/db";
import { SendClaimLostError } from "@rakazo/db";
import type { InboundTarget, WebhookDeps } from "./webhook-inbound.js";
import { deliverWebhookEvent } from "./webhook-inbound.js";

/** What an inbound delivery reads of each routine it starts. */
export const INBOUND_ROUTINE_SELECT = {
  id: true,
  name: true,
  prompt: true,
  modelProvider: true,
  modelId: true,
  thinkingLevel: true,
  gitEventFilter: true,
  runFirst: true,
} as const;

export type InboundRoutine = {
  id: string;
  name: string;
  prompt: string;
  modelProvider: string | null;
  modelId: string | null;
  thinkingLevel: string | null;
  gitEventFilter: string;
  runFirst: string | null;
};

/** A routine that runs a command first or repairs CI gets its own message and run. */
export function deliveredAlone(routine: Pick<InboundRoutine, "gitEventFilter" | "runFirst">) {
  return Boolean(routine.runFirst) || routine.gitEventFilter === "failed_ci";
}

/**
 * Starts the routines an event matched: the others together in one message, as before, and each
 * that runs first or repairs CI in its own, beside whatever the chat is doing, so a busy chat
 * never turns it into held text with no run. Answers with the first delivery that started a run.
 */
export async function deliverRoutineEvent(
  deps: Pick<WebhookDeps, "events" | "jobs">,
  target: InboundTarget,
  input: {
    prompt: string;
    routines: InboundRoutine[];
    source: InboundSource;
    idempotencyKey?: string;
    eventEnv: Record<string, string>;
    /** Claims a routine's delivery in the transaction that starts its run. */
    claim?: (routine: InboundRoutine) => SendUserMessageInput["claim"];
  },
) {
  const delivered: Array<Awaited<ReturnType<typeof deliverWebhookEvent>>> = [];
  const bundled = input.routines.filter((routine) => !deliveredAlone(routine));
  if (bundled.length > 0)
    delivered.push(
      await deliverWebhookEvent(deps, target, {
        prompt: input.prompt,
        routines: bundled,
        source: input.source,
        ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
      }),
    );
  for (const routine of input.routines.filter(deliveredAlone)) {
    const claim = input.claim?.(routine);
    try {
      delivered.push(
        await deliverWebhookEvent(deps, target, {
          prompt: input.prompt,
          routines: [routine],
          source: input.source,
          ...(input.idempotencyKey === undefined
            ? {}
            : { idempotencyKey: `routine:${routine.id}:${input.idempotencyKey}` }),
          allowParallelRun: true,
          ...(claim ? { claim } : {}),
          own: {
            routineId: routine.id,
            inbound: {
              routineId: routine.id,
              ...(routine.runFirst ? { runFirst: routine.runFirst } : {}),
              eventEnv: input.eventEnv,
            },
          },
        }),
      );
    } catch (error) {
      // Another delivery already owns this repair; the sender gets "ignored", not an error.
      if (!(error instanceof SendClaimLostError)) throw error;
    }
  }
  return (
    delivered.find((sent) => sent.runId) ??
    delivered[0] ?? { ok: true as const, ignored: true as const }
  );
}
