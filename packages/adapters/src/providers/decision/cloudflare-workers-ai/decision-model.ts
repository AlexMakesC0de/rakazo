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
  calibration: { confidenceScale: "linear", minPassProbability: 0.75 },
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
  // The approval eval's highest false pass was p 0.9754; nothing below this floor passes.
  calibration: { confidenceScale: "linear", minPassProbability: 0.9755 },
  catalog: { ...catalog, id: "@cf/cloudflare/clef", label: "Clef" },
};

export const clefFlashDecisionModel: DecisionModelDescriptor = {
  ...shared,
  id: "@cf/cloudflare/clef-flash",
  inputUsdPerMillion: 0.038,
  pricingUrl: "https://developers.cloudflare.com/workers-ai/models/clef-flash/",
  catalog: { ...catalog, id: "@cf/cloudflare/clef-flash", label: "Clef Flash" },
};
