#!/bin/sh
# Run first for the ci-repair recipe. Prints the failing pull request's facts and the log of
# every failed run on its head commit, or exits 78 when there is nothing to repair. The last line
# printed before exit 78 is posted in the chat; an empty last line posts nothing.
# Needs gh (signed in with GH_TOKEN) and jq. Set by Rakazo: EVENT_REPOSITORY, EVENT_HEAD_SHA,
# EVENT_PULL_REQUESTS. Event values are only ever passed as quoted arguments, never evaluated.
set -eu

NOTHING_TO_DO=78
TAB=$(printf '\t')

stop() {
  printf '%s\n' "$1"
  exit "$NOTHING_TO_DO"
}

[ -n "${EVENT_REPOSITORY:-}" ] && [ -n "${EVENT_HEAD_SHA:-}" ] ||
  stop "The event has no repository or commit; nothing to repair."
case "$EVENT_HEAD_SHA" in
  *[!0-9a-fA-F]*) stop "The event's commit is not a commit id; nothing to repair." ;;
esac
case "$EVENT_REPOSITORY" in
  */*/* | -* | *[!A-Za-z0-9_./-]*) stop "The event's repository is not a repository name; nothing to repair." ;;
esac

for number in ${EVENT_PULL_REQUESTS:-}; do
  case "$number" in
    *[!0-9]*) stop "The event lists an invalid pull request; nothing to repair." ;;
  esac
  pr=$(gh pr view "$number" --repo "$EVENT_REPOSITORY" \
    --json number,state,isCrossRepository,headRefName,baseRefName,headRefOid,mergeStateStatus,url)
  state=$(printf '%s' "$pr" | jq -r '.state | ascii_downcase')
  [ "$state" = open ] || stop "Pull request #$number is $state; nothing to repair."
  [ "$(printf '%s' "$pr" | jq -r .isCrossRepository)" = false ] ||
    stop "Pull request #$number comes from a fork; nothing to repair."
  # A newer commit's own delivery repairs it.
  [ "$(printf '%s' "$pr" | jq -r .headRefOid)" = "$EVENT_HEAD_SHA" ] || stop ""
  # Only someone who can push may block repairs, so a pasted marker does nothing.
  marker="<!-- ci-repair: needs-person $EVENT_HEAD_SHA -->"
  comments=$(gh pr view "$number" --repo "$EVENT_REPOSITORY" --json comments)
  blocked=$(printf '%s' "$comments" | jq --arg marker "$marker" \
    '[.comments[] | select(.authorAssociation == "OWNER" or .authorAssociation == "MEMBER" or .authorAssociation == "COLLABORATOR") | select(.body | contains($marker))] | length')
  [ "$blocked" = 0 ] || stop "Pull request #$number waits on a person's decision."
  printf '%s' "$pr" | jq -r '"Pull request #\(.number): \(.url)\nBranch \(.headRefName) into \(.baseRefName), head \(.headRefOid)\nMerge state: \(.mergeStateStatus)"'
done

runs=$(gh run list --repo "$EVENT_REPOSITORY" --commit "$EVENT_HEAD_SHA" \
  --json databaseId,name,conclusion,status)
failed=$(printf '%s' "$runs" | jq -r '.[] | select(.status == "completed" and (.conclusion == "failure" or .conclusion == "timed_out" or .conclusion == "startup_failure")) | "\(.databaseId)\t\(.name)"')
# A rerun that passed, or runs still in progress: nothing failing to repair now.
[ -n "$failed" ] || stop ""

printf '%s\n' "$failed" | while IFS="$TAB" read -r id name; do
  printf '\n== Failed run %s: %s ==\n' "$id" "$name"
  log=$(gh run view "$id" --repo "$EVENT_REPOSITORY" --log-failed)
  # Lines start "job<TAB>step<TAB>timestamp "; keep the log text.
  printf '%s\n' "$log" | sed "s/^[^${TAB}]*${TAB}[^${TAB}]*${TAB}[^ ]* //"
done
