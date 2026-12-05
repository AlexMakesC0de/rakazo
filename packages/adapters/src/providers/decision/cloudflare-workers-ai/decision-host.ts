import { DecisionProviderError } from "@rakazo/adapter-kit";
import { modelRoutingId } from "@rakazo/contracts";
import { z } from "zod";
import type { DecisionHost } from "../../../approvals/http-decisions.js";

const ACCOUNT_ID = /^[0-9a-f]{32}$/;
const MODEL_PREFIX = "@cf/cloudflare/";
const MODEL_PATH = /^@cf\/[\w.-]+\/[\w.-]+$/;

const envelopeSchema = z.object({
  success: z.literal(true),
  result: z.object({ answers: z.record(z.string(), z.unknown()) }).passthrough(),
});
const answerSchema = z
  .object({ choice: z.string(), probabilities: z.record(z.string(), z.number()).optional() })
  .passthrough();

/** Clef's own confidence is not 2p - 1, so the linear floor reads the chosen option's probability. */
function linearConfidence(answer: unknown) {
  const parsed = answerSchema.safeParse(answer);
  if (!parsed.success) return answer;
  const { confidence: _reported, ...rest } = parsed.data;
  const p = parsed.data.probabilities?.[parsed.data.choice];
  return typeof p === "number"
    ? { ...rest, confidence: Math.max(0, Math.min(1, 2 * p - 1)) }
    : rest;
}

export const workersAiDecisionHost: DecisionHost = {
  id: "cloudflare-workers-ai",
  url: (options) => {
    const accountId = modelRoutingId(options.accountId);
    if (!accountId || !ACCOUNT_ID.test(accountId)) throw new DecisionProviderError("invalid");
    return (modelId) => {
      if (!MODEL_PATH.test(modelId)) throw new DecisionProviderError("invalid");
      return `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${modelId}`;
    };
  },
  sentModel: (modelId) =>
    modelId.startsWith(MODEL_PREFIX) ? modelId.slice(MODEL_PREFIX.length) : modelId,
  unwrap: (body) => {
    const parsed = envelopeSchema.safeParse(body);
    if (!parsed.success) throw new DecisionProviderError("unavailable");
    const { answers, ...result } = parsed.data.result;
    return {
      ...result,
      answers: Object.fromEntries(
        Object.entries(answers).map(([id, answer]) => [id, linearConfidence(answer)]),
      ),
    };
  },
  requestId: (response) => response.headers.get("cf-ray"),
  errorKind: (status) => (status === 400 ? "invalid" : undefined),
};
