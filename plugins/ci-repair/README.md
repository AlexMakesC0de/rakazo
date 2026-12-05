# CI repair

Starts a repair when CI fails on a pull request. A script gathers the failure before the bot's first turn; the bot fixes the cause and pushes to the pull request's branch. Rakazo starts at most one run per failing commit and at most 3 in a row after a person's last commit.

## What you need

- Rakazo reachable from GitHub (`INGRESS_PROVIDER`).
- A bot just for CI, with its own computer. Install `gh` and `jq` on that computer if they are missing.
- A fine-grained GitHub token for the chosen repositories only: contents, pull requests and actions read and write, metadata read, no workflows permission.

## Setup

1. Give the CI bot a command credential named `GH_TOKEN` holding the token.
2. In the CI bot's computer, run `gh auth setup-git` once, so `git push` uses the token.
3. Add an Always allow rule on `shell` for the CI bot, so a repair runs without approval cards.
4. Protect each base branch so changes need a pull request.
5. Create a routine on the CI bot:
   - trigger: Git event, set to "Failed CI runs";
   - Run first: `sh <path to this plugin>/run-first.sh`, or the script's contents;
   - instruction: "CI failed on a pull request. Use the repair-ci skill to fix it and push to the pull request's branch.";
   - model: the bot's cheaper model.
6. On each repository, add a webhook: the routine's Git event URL and secret, content type `application/json`, the "Workflow runs" event only.

## Notes

- The token is yours, so pushes show as you and start CI, which Actions' own token would not.
- Rakazo hides the values it knows (the bot's credentials and the run's secrets) in what the bot sees. GitHub already masks the repository's secrets in logs. Secret-looking text in logs is not masked otherwise.
- After a push, a new failure starts the next repair and a pass ends it silently. A pull request that conflicts after the push, or CI that never starts, gets no further run.
