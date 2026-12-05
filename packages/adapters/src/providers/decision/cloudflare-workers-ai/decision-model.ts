import { HttpDecisionProvider } from "../../../approvals/http-decisions.js";
import type { DecisionModelDescriptor } from "../../../approvals/model-descriptor.js";
import { workersAiDecisionHost } from "./decision-host.js";

// A member's own connection only: no deployment key, credits or included checks reach it.
const shared = {
  create: (options) => new HttpDecisionProvider(workersAiDecisionHost, options),
  deploymentApiKey: () => undefined,
  provider: "cloudflare-workers-ai",
  pricingVersion: "decision-pricing-2026-12-05",
  dataUseUrl: "https://developers.cloudflare.com/workers-ai/platform/data-usage/",
} satisfies Partial<DecisionModelDescriptor>;
const catalog = {
  provider: "cloudflare-workers-ai",
  providerName: "Cloudflare Workers AI",
  protocol: "decisions",
  billing: "Uses your API key",
  auth: "api-key",
} as const;

export const clefDecisionModel: DecisionModelDescriptor = {
  ...shared,
  id: "@cf/cloudflare/clef",
  inputUsdPerMillion: 0.24,
  pricingUrl: "https://developers.cloudflare.com/workers-ai/models/clef/",
  // Under the scoped rubric the approval eval's ask cases peaked at p 0.66 and 21 of 26 pass
  // cases scored 0.83 or more; under the general rubric an ask case reached 0.9754.
  calibration: { confidenceScale: "linear", minPassProbability: 0.8, rubric: "scoped" },
  catalog: { ...catalog, id: "@cf/cloudflare/clef", label: "Clef" },
};
