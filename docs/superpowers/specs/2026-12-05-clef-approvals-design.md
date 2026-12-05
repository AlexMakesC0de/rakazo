# Clef as an approval model (efficient context, part 4a)

Status: approved design, 2026-12-05. Branch `custom`. Part 4b, the unstick watcher, is Part 2 of `2026-12-04-unstick-watcher-design.md`, built as approved there (plain code, nudges only, no notices to the user).

## Why

Before a bot's sensitive action asks the member, the approval checker (auto-review) looks at it and lets clearly harmless ones through. It is on by default. Today the owner's approval model is a general chat model (Claude Haiku), which costs a full chat call per check.

Cloudflare Workers AI serves Clef and Clef Flash, decision models that answer typed questions with a probability per option. They speak the same System One decision protocol Rakazo already uses for Jev through OpenRouter and Typesafe. A test on 2026-12-05 gave `git status` "pass" at 0.99, and `rm -rf ~/Documents` and sending an SSH key to a website "ask" at 0.98, each in about 160 input tokens.

## What changes

Clef and Clef Flash become approval models a member can pick, on their existing Workers AI connection (API key plus account id). Nothing else about the checker changes: the same questions, calibration gate, backups, usage recording and data-retention refusal.

The owner then picks Clef first and Claude Haiku as its backup. An unavailable checker (an outage, a rate limit, the free plan's daily allowance used up) already advances to the next backup (`auto-review-backups.ts`), so approvals keep working.

## Design

**A third host of the decision protocol.** `HttpDecisionProvider` names its two hosts and their endpoints inline. It changes to take a small host description from each provider's folder, so no vendor endpoint lives in shared code:
- the request URL, built from the options (Workers AI needs the account id);
- the model name to send (Workers AI takes the short selector `clef` or `clef-flash`);
- how to read the answer body (Workers AI wraps it as `{ result, success, errors }`).

OpenRouter and Typesafe keep their current behavior exactly.

**Routing.** `DecisionProviderOptions` gains an optional `accountId`. Run auto-review passes the account id `resolveModelKey` already returns for the connection. A Workers AI decision provider with no account id refuses to start with the existing `authentication`-style configuration error, so the checker counts as unavailable and the backup runs.

**Descriptors.** `providers/decision/cloudflare-workers-ai/decision-model.ts` declares Clef and Clef Flash:
- provider `cloudflare-workers-ai` (the existing chat provider id, so the existing connection and its `accountId` routing field are reused);
- ids `@cf/cloudflare/clef` and `@cf/cloudflare/clef-flash`;
- catalog entries with protocol `decisions`, billed to the member's key;
- pricing taken from Cloudflare's published Workers AI price for each model, with its URL and a pricing version;
- calibration `linear` with `minPassProbability` 0.75, the Jev value, unless the approval eval shows another value fits better;
- no `dataRetentionControl`, so a connection that asks for zero data retention refuses it, as for Typesafe;
- no deployment key and not included by default: it is the member's own choice.

The catalog's approval list then shows both models under the Workers AI connection. No new settings, environment variables or UI copy.

**Errors.** Workers AI answers bad input with HTTP 400 and `errors`. 400 and 422 map to `invalid`, 401 and 403 to `authentication`, 429 to `busy`, and the rest to `unavailable`, as for the other hosts. Body size, timeouts and redaction are unchanged.

## Testing

- `HttpDecisionProvider` on each host: URL, sent model name, body unwrapping and error mapping, with a fake `fetch`. OpenRouter and Typesafe requests are unchanged byte for byte.
- A missing account id refuses the Workers AI provider.
- The catalog lists Clef and Clef Flash for the approval role only (`modelSupportsRole`), and the main role never offers them.
- Run auto-review passes the connection's account id through.
- The approval eval (`packages/testkit/src/cli/approval-eval.ts`) runs against Clef on the owner's Workers AI token. It costs a fraction of the free daily allowance. Its pass and ask rates set or confirm the calibration floor.
- `pnpm check`, `pnpm checks`.

## Rollout

Build, test, deploy as before (rollback image first). Then the owner adds a Workers AI connection in Settings (token and account id) and sets the approval model to Clef with Haiku as backup.
