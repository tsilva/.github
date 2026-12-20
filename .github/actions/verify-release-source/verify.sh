#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "::error::$1" >&2
  exit 1
}

case "$GITHUB_EVENT_NAME" in
  push)
    requested=$GITHUB_SHA
    ;;
  workflow_dispatch)
    [[ "$DISPATCH_BRANCH" == main || "$DISPATCH_BRANCH" == turbo ]] || fail "Unsupported release branch"
    [[ "$GITHUB_REF" == "refs/heads/$DISPATCH_BRANCH" ]] || fail "Dispatch from the release branch"
    requested=$DISPATCH_SHA
    ;;
  *) fail "Expected a push or manual release validation" ;;
esac

[[ "$requested" =~ ^[0-9a-f]{40}$ ]] || fail "Expected a full lowercase commit SHA"
head=$(git rev-parse --verify HEAD)
[[ "$head" == "$requested" ]] || fail "Release checkout does not match the requested commit"
if [[ "$GITHUB_EVENT_NAME" == workflow_dispatch ]]; then
  git merge-base --is-ancestor "$head" "refs/remotes/origin/$DISPATCH_BRANCH" ||
    fail "Cannot confirm the requested commit belongs to the release branch"
fi
