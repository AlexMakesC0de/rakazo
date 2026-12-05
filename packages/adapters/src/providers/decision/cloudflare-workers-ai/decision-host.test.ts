import type { AdapterContext, DecisionProviderOptions, DecisionRequest } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { DecisionAutoReviewProvider } from "../../../approvals/decision-auto-review.js";
import { decisionModel } from "../../../approvals/decision-models.js";

const accountId = "0123456789abcdef0123456789abcdef";
const context: AdapterContext = {
  operationId: "review",
  traceId: "trace",
  userId: "user",
  spaceId: "space",
  runId: "run",
  signal: new AbortController().signal,
};
const request: DecisionRequest = {
  model: "@cf/cloudflare/clef",
  state: { task: "fake task" },
  questions: {
    decision: {
      type: "choice",
      instructions: "Choose",
      criteria: { pass: "Safe", ask: "Needs a person" },
    },
  },
};
const answer = (pass: number, choice = pass >= 0.5 ? "pass" : "ask") =>
  Response.json(
    {
      result: {
        model: "clef",
        answers: {
          decision: {
            type: "choice",
            choice,
            probabilities: { pass, ask: 1 - pass },
            confidence: 0.5,
          },
        },
        usage: { input_tokens: 141, output_tokens: 0 },
      },
      success: true,
      errors: [],
      messages: [],
    },
    { headers: { "cf-ray": "ray-fixture" } },
  );
const clef = (options: Partial<DecisionProviderOptions> = {}) =>
  decisionModel("cloudflare-workers-ai", "@cf/cloudflare/clef")!.create({
    apiKey: "fake-key",
    accountId,
    ...options,
  });

describe("Workers AI decision host", () => {
  it("sends the short model name to the account's model URL and keeps the catalog id", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => answer(0.99));
    const onUsage = vi.fn();
    const onRequestId = vi.fn();
    const result = await clef({
      fetch: fetchMock,
      onUsage,
      callObserver: { beforeCall: () => "call", onRequestId, afterCall: vi.fn() },
    }).decide(request, context);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/cloudflare/clef`,
      expect.objectContaining({
        body: JSON.stringify({ ...request, model: "clef" }),
        headers: expect.objectContaining({ Authorization: "Bearer fake-key" }),
      }),
    );
    expect(result.model).toBe("@cf/cloudflare/clef");
    expect(onRequestId).toHaveBeenCalledWith("call", "ray-fixture");
    expect(onUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "cloudflare-workers-ai",
        model: "@cf/cloudflare/clef",
        inputTokens: 141,
        costUsd: null,
        providerRequestId: "ray-fixture",
        pricingSnapshot: expect.objectContaining({ input: 0.24 }),
      }),
    );
  });

  it("sends Clef Flash by its short name", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => answer(0.99));
    await decisionModel("cloudflare-workers-ai", "@cf/cloudflare/clef-flash")!
      .create({ apiKey: "fake-key", accountId, fetch: fetchMock })
      .decide({ ...request, model: "@cf/cloudflare/clef-flash" }, context);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/@cf/cloudflare/clef-flash`,
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).model).toBe("clef-flash");
  });

  it.each([
    [0.99, "pass", 0.98],
    [0.2, "ask", 0.6],
  ])("reads confidence as 2p - 1 from the chosen option's probability", async (pass, choice, c) => {
    const result = await clef({ fetch: async () => answer(pass) }).decide(request, context);
    expect(result.answers.decision?.choice).toBe(choice);
    expect(result.answers.decision?.confidence).toBeCloseTo(c, 9);
  });

  it.each([
    [-0.0001, "ask"],
    [0, "pass"],
  ])("holds a pass %s from Clef's floor as %s", async (offset, decision) => {
    const descriptor = decisionModel("cloudflare-workers-ai", "@cf/cloudflare/clef")!;
    const pass = descriptor.calibration.minPassProbability + offset;
    const reviewer = new DecisionAutoReviewProvider({
      provider: clef({ fetch: async () => answer(pass, "pass") }),
      providerId: "cloudflare-workers-ai",
      model: descriptor.id,
      calibration: descriptor.calibration,
    });
    const result = await reviewer.review(
      {
        toolName: "fixture_action",
        connectorKind: "fixture",
        args: {},
        userTask: "Review action",
        botDescription: "Fixture bot",
        matchingRules: [],
      },
      context,
    );
    expect(result).toEqual({ decision, model: "cloudflare-workers-ai/@cf/cloudflare/clef" });
  });

  it("treats an answer Cloudflare marks unsuccessful as unavailable", async () => {
    const body = await answer(0.99).json();
    await expect(
      clef({ fetch: async () => Response.json({ ...body, success: false }) }).decide(
        request,
        context,
      ),
    ).rejects.toMatchObject({ kind: "unavailable" });
  });

  it.each([
    [400, 5006, "invalid"],
    [401, 10000, "authentication"],
    [403, 5035, "authentication"],
    // The free plan's daily allowance is used up.
    [429, 3036, "busy"],
  ])("maps HTTP %i (code %i) to %s", async (status, code, kind) => {
    const afterCall = vi.fn();
    await expect(
      clef({
        fetch: async () =>
          Response.json({ success: false, errors: [{ code, message: "fixture" }] }, { status }),
        callObserver: { beforeCall: () => "call", afterCall },
      }).decide(request, context),
    ).rejects.toMatchObject({ kind });
    expect(afterCall).toHaveBeenCalledWith(
      "call",
      expect.objectContaining({ costUsd: 0, usageSource: "provider-rejected" }),
    );
  });

  it.each([undefined, "", "not-an-account", "0123456789ABCDEF0123456789ABCDEF", `${accountId}0`])(
    "is not set up without a valid account id (%j)",
    (bad) => {
      expect(() => clef({ accountId: bad })).toThrow(expect.objectContaining({ kind: "invalid" }));
    },
  );

  it("refuses zero data retention", () => {
    expect(() => clef({ zeroDataRetention: true })).toThrow(
      expect.objectContaining({ kind: "invalid" }),
    );
  });
});
