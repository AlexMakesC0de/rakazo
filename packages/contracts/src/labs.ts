import { z } from "zod";

/**
 * How a chat shows a bot's work, beyond the official look: each tool call with its details, replies
 * without a bubble, a recap above a closing question, and the live task list. Set in Settings →
 * General, not on the Labs page.
 */
export const CHAT_DETAIL_LABS = [
  "step_details",
  "plain_replies",
  "next_step_box",
  "task_list",
] as const;
export type ChatDetailLab = (typeof CHAT_DETAIL_LABS)[number];

/** Finished features each account opts into from Settings, so they stay out of everyone's way. */
export const LAB_FEATURES = ["board", "brief_updates", ...CHAT_DETAIL_LABS] as const;
export const LabFeatureSchema = z.enum(LAB_FEATURES);
export type LabFeature = z.infer<typeof LabFeatureSchema>;

/** Features the Labs page lists. */
export type LabsPageFeature = Exclude<LabFeature, ChatDetailLab>;

export function isChatDetailLab(feature: LabFeature): feature is ChatDetailLab {
  return (CHAT_DETAIL_LABS as readonly string[]).includes(feature);
}

/** The saved list, keeping only features this release still knows. */
export function parseLabs(stored: readonly string[] | null | undefined): LabFeature[] {
  return LAB_FEATURES.filter((feature) => stored?.includes(feature));
}

/** The account's own choices plus the features its deployment turns on for everyone. */
export function resolveLabs(
  stored: readonly string[] | null | undefined,
  deployment: readonly LabFeature[] = [],
): LabFeature[] {
  return LAB_FEATURES.filter((feature) => deployment.includes(feature) || hasLab(stored, feature));
}

export function hasLab(stored: readonly string[] | null | undefined, feature: LabFeature) {
  return Boolean(stored?.includes(feature));
}

export function withLab(
  stored: readonly string[] | null | undefined,
  feature: LabFeature,
  enabled: boolean,
): LabFeature[] {
  return LAB_FEATURES.filter((lab) => (lab === feature ? enabled : hasLab(stored, lab)));
}
