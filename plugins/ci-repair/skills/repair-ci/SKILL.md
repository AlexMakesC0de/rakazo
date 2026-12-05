---
name: repair-ci
description: Fix a pull request whose CI failed and push the fix to its branch. Use when a run opens with a failed CI run's output from the ci-repair run-first script.
---

# Repair CI

1. Use the run-first output: it has the pull request, its branch and the failed jobs' logs. Do not fetch the logs again.
2. Work in a separate checkout in your workspace, at exactly `EVENT_HEAD_SHA` on the pull request's head branch. If the branch has moved past that commit, stop: the newer commit's own run repairs it.
3. If the branch is behind its base or conflicts with it, merge the base in first. A failure already fixed there needs no other change. Regenerate lockfiles rather than hand-merging them. If a conflict needs a person's choice, comment on the pull request with the files, the choice to make and the line `<!-- ci-repair: needs-person EVENT_HEAD_SHA -->` (with the commit filled in), then stop.
4. Tell CI-caused failures from code-caused ones. A runner that died, a network or registry outage, a rate limit, or a test that fails with no related change is CI-caused: rerun the failed jobs once with `gh run rerun <run id> --failed`, change no code, and say in the chat that a second failure will start one more repair.
5. For a code-caused failure, fix the cause. Never skip tests, loosen assertions or turn checks off. Run the failing test or check locally when you can.
6. Never edit `.github/workflows`. If the fix belongs there, say so instead.
7. Commit only the fix, with `BOT_COMMIT_EMAIL` as the author email, and push to the head branch without force. A rejected push means someone pushed meanwhile: stop.
8. If nothing is failing any more, push nothing.
9. Report in a few lines: what failed, why, what changed, the pushed commit, and that CI will report back.
