import { truncatePlainText } from "../messages/markdown-plain.js";
import type { WatcherAction } from "./watcher.js";

export const WATCHER_QUOTE_MAX_CHARS = 120;

/** Text a nudge quotes: one line, at most 120 characters, with no double quote to close early. */
export function watcherQuote(text: string): string {
  const line = text.replace(/\s+/g, " ").replaceAll('"', "'").trim();
  return truncatePlainText(line, WATCHER_QUOTE_MAX_CHARS).trim();
}

/** The first line of the user's message the work serves. */
export function watcherRootLine(text: string): string {
  return watcherQuote(text.split("\n").find((line) => line.trim()) ?? "");
}

export type WatcherNudgeInput = {
  action: WatcherAction;
  /** The root's first line (see watcherRootLine). */
  rootLine: string;
  /** The nudged bot's own step text, from its own list. */
  step?: string;
  /** The waited-on bot's name, from the database. */
  peerName?: string;
};

const BLOCK_HINT = "If you need an answer from the user, mark that step blocked on the user.";

/** The fixed nudge for one action. The caller labels it with automated(). */
export function watcherNudgeText(input: WatcherNudgeInput): string {
  const request = input.rootLine ? `"${input.rootLine}"` : "this request";
  const step = `"${watcherQuote(input.step ?? "")}"`;
  const peer = watcherQuote(input.peerName ?? "") || "the other bot";
  switch (input.action) {
    case "unfinished_plan":
      return `Your task list for ${request} still has steps left. Next step (your own note): ${step}. Continue from there. ${BLOCK_HINT}`;
    case "failed_no_retry":
      return `Your last turn on ${request} stopped on an error before it finished. Retry from where you stopped. ${BLOCK_HINT}`;
    case "peer_never_received":
      return `Your task list for ${request} has a step waiting on ${peer} (your own note): ${step}. ${peer} never received this request. Send it to ${peer}, or unblock the step if you no longer need it.`;
    case "peer_finished":
      return `${peer} has finished its part of ${request}. Your step waiting on it (your own note): ${step}. Continue from there. ${BLOCK_HINT}`;
  }
}
