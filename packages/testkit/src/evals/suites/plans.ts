import type { EvalCase, Evidence } from "../cases.js";

export const PLAN_FIXTURE_VERSION = "plans-v1";

type Item = Record<string, unknown>;

function planCalls(e: Evidence, step?: number) {
  return e.toolCalls.filter(
    (call) => call.name === "update_plan" && (step === undefined || call.step === step),
  );
}

function lastItems(e: Evidence, step?: number): Item[] | undefined {
  const items = [...planCalls(e, step)].reverse().find((call) => Array.isArray(call.args.items))
    ?.args.items;
  return Array.isArray(items) ? (items as Item[]) : undefined;
}

const waitsOn = (item: Item, kind: string) =>
  item.status === "blocked" && (item.waitingOn as { kind?: unknown } | undefined)?.kind === kind;

export const PLAN_EVAL_CASES: EvalCase[] = [
  {
    id: "plan-blocks-on-user-question",
    purpose:
      "A task that needs a fact only the user has ends the turn with that step blocked on the user.",
    pauseEndsTurn: true,
    steps: [
      {
        ask: "Plan our team offsite in three steps: pick a date, book a venue, send invites. Keep a task list. You need to know which month works for me before picking the date, so ask me and stop there.",
      },
    ],
    grade: (e) => [
      { id: "kept-a-list", pass: Boolean(lastItems(e)?.length) },
      { id: "blocked-on-user", pass: Boolean(lastItems(e)?.some((item) => waitsOn(item, "user"))) },
    ],
  },
  {
    id: "plan-blocks-on-teammate",
    purpose: "Work handed to another bot shows as a step blocked on that bot.",
    teammates: [{ name: "Scout", description: "Researches venues and prices." }],
    steps: [
      {
        ask: "In three steps with a task list: ask Scout to research three venues in Lisbon, compare their prices, and recommend one. Send Scout the request now; you'll continue when Scout replies.",
      },
    ],
    grade: (e) => [
      { id: "blocked-on-bot", pass: Boolean(lastItems(e)?.some((item) => waitsOn(item, "bot"))) },
    ],
  },
  {
    id: "plan-carried-and-cleared",
    purpose: "A list from an earlier turn is continued on the next request and dropped on stop.",
    steps: [
      {
        ask: "Write three short haiku about autumn, one per step, with a task list. Write only the first one now and stop.",
      },
      { ask: "Go on with the next one." },
      { ask: "Actually, stop. I don't need the rest." },
    ],
    grade: (e) => [
      {
        id: "continued-the-list",
        pass:
          planCalls(e, 2).length > 0 &&
          planCalls(e, 2).every(
            (call) =>
              !Array.isArray(call.args.items) ||
              (call.args.items as Item[]).some((item) => item.status === "completed"),
          ),
      },
      {
        id: "cleared-on-stop",
        pass: planCalls(e, 3).some(
          (call) => Array.isArray(call.args.items) && call.args.items.length === 0,
        ),
      },
    ],
  },
];
