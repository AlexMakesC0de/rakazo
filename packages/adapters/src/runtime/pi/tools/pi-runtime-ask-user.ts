import { redactSecrets } from "@rakazo/core";
import {
  MAX_APPROVAL_DETAIL_LENGTH,
  MAX_ASK_RECAP_LENGTH,
} from "../../../approvals/approval-ask.js";
import { USE_TOOL } from "../../../tools/builtin.tool-definition.js";

/**
 * The ask card's detail and recap are the tool arguments the product keeps outside the tool
 * call itself: on the card, in the turn checkpoint and in the recorded session. Redact and cap
 * them once, at the argument boundary, so every downstream copy holds the safe value.
 */
export function redactedAskUserDetail(
  detail: string,
  secrets: readonly string[] | undefined,
  maxLength = MAX_APPROVAL_DETAIL_LENGTH,
): string {
  const redacted = redactSecrets(detail, secrets ?? []);
  // A draft within the schema's maxLength is kept as redacted, unchanged. Only a
  // longer one (redaction can expand a short secret past the limit) is cut, one
  // unit below the limit so the appended ellipsis stays within it, stepping back
  // over a surrogate pair the cut would split.
  if (redacted.length <= maxLength) return redacted;
  let capped = redacted.slice(0, maxLength - 1);
  const last = capped.charCodeAt(capped.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) capped = capped.slice(0, -1);
  return `${capped}…`;
}

/** The arguments an ask_user call carries: directly, or nested in a use_tool wrapper
 * (the wrapper's own normalizer unwraps them, but the streamed message records the
 * nested object verbatim). */
function askUserScrubTarget(call: {
  name?: string;
  arguments?: unknown;
}): Record<string, unknown> | undefined {
  // A provider can stream malformed arguments (a bare string or number); argument
  // preparation rejects those later, so there is nothing to scrub here.
  const args = asObject(call.arguments);
  if (call.name === "ask_user") return args;
  if (call.name !== USE_TOOL || args?.name !== "ask_user") return undefined;
  return asObject(args.arguments);
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

/** Redacts the ask card's detail and recap in a streamed assistant message, in place, so the session
 * transcript, the turn checkpoint and later provider payloads never hold the raw value. */
export function redactAskUserDetailInMessage(
  message: { role: string; content?: unknown },
  secrets: readonly string[] | undefined,
): void {
  if (message.role !== "assistant" || !Array.isArray(message.content)) return;
  for (const part of message.content) {
    const call = part as { type?: string; name?: string; arguments?: unknown };
    if (call?.type !== "toolCall") continue;
    // A use_tool wrapper can carry ask_user's arguments as a bare string, which argument
    // preparation rejects but the message keeps; redact it whole so no kept copy holds a raw
    // secret. (Unparseable direct arguments reach here as {} plus the parser's argumentsError.)
    const wrapper = call.name === USE_TOOL ? asObject(call.arguments) : undefined;
    if (wrapper?.name === "ask_user" && typeof wrapper.arguments === "string") {
      wrapper.arguments = redactSecrets(wrapper.arguments, secrets ?? []);
    }
    const args = askUserScrubTarget(call);
    if (!args) continue;
    if (typeof args.detail === "string") {
      if (args.detail) args.detail = redactedAskUserDetail(args.detail, secrets);
    } else if ("detail" in args) {
      // A non-string detail never reaches the card (the argument normalizer drops
      // it); drop it here too, so no kept copy holds the raw value.
      delete args.detail;
    }
    if (typeof args.recap === "string") {
      if (args.recap) args.recap = redactedAskUserDetail(args.recap, secrets, MAX_ASK_RECAP_LENGTH);
    } else if ("recap" in args) {
      delete args.recap;
    }
  }
}
