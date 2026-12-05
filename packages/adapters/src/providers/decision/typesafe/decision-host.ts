import type { DecisionHost } from "../../../approvals/http-decisions.js";

export const typesafeDecisionHost: DecisionHost = {
  id: "typesafe",
  url: () => () => "https://api.typesafe.ai/v1/systemone",
};
