#!/usr/bin/env bash
# Opens the pull request of the next release, or updates the one that is open. Its merge publishes.
set -euo pipefail

git fetch --quiet --tags origin main
# A folder of its own: nothing changes in the one you work in.
work=$(mktemp -d)
trap 'git worktree remove --force "$work"' EXIT
git worktree add --quiet --detach "$work" origin/main
cd "$work"

next=$(just release-next)
if [[ -z $next ]]; then
  echo "[release] no change on main waits for a release"
  exit 0
fi
just version

title="chore: release v$next"
git add --all
git commit --quiet --message "$title"
git push --quiet --force origin HEAD:refs/heads/release

if [[ $(gh pr view release --json state --jq .state 2>/dev/null) == OPEN ]]; then
  gh pr edit release --title "$title"
else
  gh pr create --base main --head release --title "$title" \
    --body "Merging this publishes v$next on npm and on GitHub. Read the changelogs first."
fi
