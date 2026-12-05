import { randomUUID } from "node:crypto";
import type {
  AdapterContext,
  AgentUsage,
  DecisionProvider,
  DecisionProviderOptions,
  DecisionRequest,
  DecisionResult,
} from "@rakazo/adapter-kit";
import { DecisionProviderError } from "@rakazo/adapter-kit";
import { bestEffort } from "@rakazo/logging";
import { z } from "zod";
import { estimateTextTokens, lowTextTokens } from "../runtime/context/context-selection.js";
import { readBodyCapped } from "../web/web-ssrf.js";
import { decisionInputCost, decisionModel } from "./decision-models.js";

const answerSchema = z.object({
  type: z.literal("choice"),
  choice: z.string(),
  confidence: z.number().min(0).max(1).optional(),
});
const responseSchema = z.object({
  id: z.string().optional(),
  model: z.string().optional(),
  answers: z.record(z.string(), z.unknown()),
  usage: z
    .object({
      input_tokens: z.number().int().nonnegative().optional(),
      output_tokens: z.number().int().nonnegative().optional(),
      cost: z.number().nonnegative().optional(),
    })
    .optional(),
});

/** Where a host serves the decision protocol, and how its requests and answers differ. */
export interface DecisionHost {
  /** The provider id, used for usage and pricing. */
  id: string;
  /** The URL for each model; throws `DecisionProviderError("invalid")` when routing is missing. */
  url(options: DecisionProviderOptions): (modelId: string) => string;
  /** The model name put in the body; the catalog id by default. */
  sentModel?(modelId: string): string;
  /** The protocol answer inside the host's envelope. */
  unwrap?(body: unknown): unknown;
  requestId?(response: Response): string | null;
  /** The body that keeps the request on endpoints that retain nothing; absent, the host refuses. */
  retentionRouting?(request: DecisionRequest): object;
  /** A failure status the host means differently from the shared mapping. */
  errorKind?(status: number): DecisionProviderError["kind"] | undefined;
}

const sharedErrorKind = (status: number): DecisionProviderError["kind"] =>
  status === 401 || status === 403
    ? "authentication"
    : status === 422
      ? "invalid"
      : status === 429 || status === 529
        ? "busy"
        : "unavailable";

/** One implementation of the decision protocol; endpoint and auth never come from model output. */
export class HttpDecisionProvider implements DecisionProvider {
  private readonly url: (modelId: string) => string;
  constructor(
    private readonly host: DecisionHost,
    private readonly options: DecisionProviderOptions,
  ) {
    if (!options.apiKey.trim()) throw new DecisionProviderError("authentication");
    // A host that cannot restrict routing is never sent the request.
    if (options.zeroDataRetention && !host.retentionRouting)
      throw new DecisionProviderError("invalid");
    this.url = host.url(options);
  }

  async decide(request: DecisionRequest, context: AdapterContext): Promise<DecisionResult> {
    context.signal.throwIfAborted();
    const sent = this.host.sentModel
      ? { ...request, model: this.host.sentModel(request.model) }
      : request;
    const body = JSON.stringify(
      this.options.zeroDataRetention && this.host.retentionRouting
        ? this.host.retentionRouting(sent)
        : sent,
    );
    const callId = randomUUID();
    const pricing = decisionModel(this.host.id, request.model);
    // Byte count plus a generous protocol allowance bounds tokenizer expansion.
    const inputTokensEstimate = Buffer.byteLength(body, "utf8") + 4096;
    const reservation = await this.options.callObserver?.beforeCall({
      callId,
      runId: context.runId,
      provider: this.host.id,
      modelId: request.model,
      operationKind: "setup",
      inputTokensEstimate,
      maxOutputTokens: null,
      maxCostUsd: pricing ? decisionInputCost(pricing, inputTokensEstimate) : undefined,
    });
    let result: Pick<DecisionResult, "model" | "answers">;
    let usage: AgentUsage | null = null;
    const pricingSnapshot = pricing
      ? { input: pricing.inputUsdPerMillion, output: 0, source: pricing.pricingUrl }
      : null;
    let providerRequestId: string | null = null;
    // Deliberately low, for a sent request whose usage never arrives.
    const countedTokens = {
      inputTokens: lowTextTokens(body),
      outputTokens: 0,
    };
    let dispatched = false;
    try {
      context.signal.throwIfAborted();
      const url = this.url(request.model);
      dispatched = true;
      const response = await (this.options.fetch ?? fetch)(url, {
        method: "POST",
        redirect: "error",
        signal: context.signal,
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body,
      });
      providerRequestId =
        (this.host.requestId
          ? this.host.requestId(response)
          : response.headers.get("x-request-id")
        )?.trim() || null;
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500)
          usage = { inputTokens: 0, outputTokens: 0, costUsd: 0, usageSource: "provider-rejected" };
        void response.body?.cancel().catch(() => undefined);
        throw new DecisionProviderError(
          this.host.errorKind?.(response.status) ?? sharedErrorKind(response.status),
        );
      }
      const json: unknown = JSON.parse(
        new TextDecoder().decode(await readBodyCapped(response, 64_000, context.signal)),
      );
      const parsed = responseSchema.parse(this.host.unwrap ? this.host.unwrap(json) : json);
      providerRequestId = parsed.id?.trim() || providerRequestId;
      usage = {
        inputTokens: parsed.usage?.input_tokens ?? null,
        outputTokens: parsed.usage?.output_tokens ?? null,
        costUsd: parsed.usage?.cost ?? null,
        costSource: parsed.usage?.cost === undefined ? null : "provider-reported",
        pricingSnapshot,
        ...(parsed.usage?.cost === undefined ? { countedTokens } : {}),
        providerRequestId,
        usageSource: "response",
        operationKind: "setup",
      };
      const answers: DecisionResult["answers"] = {};
      for (const [id, question] of Object.entries(request.questions)) {
        const answer = answerSchema.safeParse(parsed.answers[id]);
        if (!answer.success || !Object.hasOwn(question.criteria, answer.data.choice))
          throw new DecisionProviderError("invalid_response");
        answers[id] = answer.data;
      }
      // A host that renames the model is labelled by the catalog id the member chose.
      result = {
        model: this.host.sentModel ? request.model : (parsed.model ?? request.model),
        answers,
      };
    } catch (error) {
      if (error instanceof DecisionProviderError) throw error;
      // Transport and validation errors can contain credentials or supplied state.
      throw new DecisionProviderError("unavailable");
    } finally {
      usage ??= dispatched
        ? {
            inputTokens: null,
            outputTokens: null,
            costUsd: null,
            usageSource: context.signal.aborted ? "aborted" : "unavailable",
            countedTokens: context.signal.aborted
              ? {
                  ...countedTokens,
                  ifStopped: { inputTokens: estimateTextTokens(body), outputTokens: 0 },
                }
              : countedTokens,
          }
        : null;
      if (usage) {
        const estimatedInput = usage.inputTokens ?? estimateTextTokens(body);
        usage = {
          ...usage,
          operationKind: "setup",
          costSource: usage.costSource ?? null,
          providerRequestId,
          pricingSnapshot: pricingSnapshot
            ? {
                ...pricingSnapshot,
                ...(usage.inputTokens == null ? { estimatedInputTokens: estimatedInput } : {}),
              }
            : null,
          pricingVersion: pricing?.pricingVersion ?? null,
          ...(usage.usageSource === "provider-rejected"
            ? { costSource: "provider-rejection" }
            : {}),
        };
      }
      try {
        // A body ID is the billing identity; retain the header only when no body ID arrived.
        if (providerRequestId && reservation) {
          const requestId = providerRequestId;
          await bestEffort(
            "record decision request identity",
            Promise.resolve().then(() =>
              this.options.callObserver?.onRequestId?.(reservation, requestId),
            ),
          );
        }
      } finally {
        if (reservation) {
          const priced = await this.options.callObserver?.afterCall(reservation, usage);
          if (priced) usage = priced;
        }
      }
      if (usage)
        await this.options.onUsage?.({
          type: "usage",
          ...usage,
          provider: this.host.id,
          model: request.model,
          callId,
        });
    }
    return { ...result, usage: usage ?? undefined };
  }
}
