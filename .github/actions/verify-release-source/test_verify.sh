#!/usr/bin/env bash
set -euo pipefail

verify="$(cd "$(dirname "$0")" && pwd)/verify.sh"
repo=$(mktemp -d)
trap 'rm -rf "$repo"' EXIT
cd "$repo"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=Fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
git init -q
tree=$(git mktree </dev/null)
base=$(git commit-tree "$tree" -m base)
main=$(git commit-tree "$tree" -p "$base" -m main)
turbo=$(git commit-tree "$tree" -p "$base" -m turbo)
git update-ref refs/remotes/origin/main "$main"
git update-ref refs/remotes/origin/turbo "$turbo"
git update-ref --no-deref HEAD "$main"

reject() {
  if bash "$verify" 2>/dev/null; then
    echo "Unexpected success for $1" >&2
    exit 1
  fi
}

export GITHUB_EVENT_NAME=push GITHUB_REF=refs/tags/v1 GITHUB_SHA=$main
export DISPATCH_BRANCH=main DISPATCH_SHA=$turbo
bash "$verify"
GITHUB_SHA=$turbo reject "different push commit"
GITHUB_EVENT_NAME=pull_request reject "unsupported event"

export GITHUB_EVENT_NAME=workflow_dispatch GITHUB_REF=refs/heads/main DISPATCH_SHA=$main
bash "$verify"
GITHUB_REF=refs/tags/main reject "dispatch on a tag"
GITHUB_REF=refs/heads/turbo reject "wrong dispatch branch"
DISPATCH_SHA='' reject "missing SHA"
DISPATCH_SHA=${main:0:7} reject "short SHA"
DISPATCH_SHA=$base reject "checkout mismatch"
DISPATCH_BRANCH=other GITHUB_REF=refs/heads/other reject "unsupported branch"
git update-ref --no-deref HEAD "$base"
DISPATCH_SHA=$base bash "$verify"
git update-ref --no-deref HEAD "$turbo"
export DISPATCH_SHA=$turbo
reject "commit outside main"
export DISPATCH_BRANCH=turbo GITHUB_REF=refs/heads/turbo
bash "$verify"
git update-ref -d refs/remotes/origin/turbo
reject "missing remote branch"
