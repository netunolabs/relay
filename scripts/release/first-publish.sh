#!/usr/bin/env bash
# Publishes 0.0.0 of the three packages by hand, then allows release.yml to publish the next ones.
# Any argument makes it a dry run.
set -euo pipefail

dry_run=${1:-}
version=0.0.0
names=(relay-server relay-client relay)

on_npm() {
  npm view "@netunolabs/$1@$version" version >/dev/null 2>&1
}

for name in "${names[@]}"; do
  if [[ ! -f dist/netunolabs-$name-$version.tgz ]]; then
    echo "dist/ has no $name $version: this is only for the commit where the versions start" >&2
    exit 1
  fi
done

if [[ -z $dry_run ]]; then
  if ! user=$(npm whoami 2>/dev/null); then
    echo "npm is not logged in: run 'npm login' and try again" >&2
    exit 1
  fi
  if [[ -n $(git status --porcelain) ]]; then
    echo "there are changes without a commit: what goes to npm must match a commit" >&2
    exit 1
  fi
  read -r -p "Publish ${names[*]} $version on npm as $user? (y/N) " answer
  [[ $answer == y ]] || exit 1
fi

for name in "${names[@]}"; do
  if on_npm "$name"; then
    echo "@netunolabs/$name $version is already on npm"
    continue
  fi
  npm publish "./dist/netunolabs-$name-$version.tgz" --access public ${dry_run:+--dry-run}
  [[ -n $dry_run ]] && continue
  until on_npm "$name"; do
    echo "npm does not show @netunolabs/$name yet, next check in 30 seconds"
    sleep 30
  done
done

for name in "${names[@]}"; do
  npm trust github "@netunolabs/$name" --file release.yml --repo netunolabs/relay --env npm \
    --allow-publish ${dry_run:+--dry-run}
done
echo "npm drops this permission if release.yml does not publish a version within 2 days."
