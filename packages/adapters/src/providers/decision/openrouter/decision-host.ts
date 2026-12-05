import type { DecisionHost } from "../../../approvals/http-decisions.js";

export const openRouterDecisionHost: DecisionHost = {
  id: "openrouter",
  url: () => () => "https://openrouter.ai/api/alpha/decisions",
  // OpenRouter refuses the call when no endpoint for the model retains nothing.
  retentionRouting: (request) => ({ ...request, provider: { zdr: true } }),
};
