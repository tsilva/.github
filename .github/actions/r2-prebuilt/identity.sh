#!/usr/bin/env bash
# Resolve the deployment policy from the pinned action, never from the workspace.
set -euo pipefail
[[ "$GITHUB_REF" == refs/heads/main && "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]] || exit 1
[[ "$GITHUB_RUN_ID" =~ ^[1-9][0-9]*$ && "$GITHUB_RUN_ATTEMPT" =~ ^[1-9][0-9]*$ ]] || exit 1
case "$GITHUB_EVENT_NAME:$GITHUB_WORKFLOW_REF" in
  workflow_run:"$GITHUB_REPOSITORY/.github/workflows/production-delivery.yml@refs/heads/main" | \
  workflow_dispatch:"$GITHUB_REPOSITORY/.github/workflows/production-delivery.yml@refs/heads/main") ;;
  workflow_dispatch:"$GITHUB_REPOSITORY/.github/workflows/prebuilt-delivery.yml@refs/heads/main")
    [[ "$PROMOTE" == false ]] || exit 1 ;;
  *) exit 1 ;;
esac
jq -ce --arg id "$GITHUB_REPOSITORY_ID" --arg repo "$GITHUB_REPOSITORY" '
  .[$id] | select(.repository == $repo and (.project | test("^[a-z][a-z0-9-]*$")) and
    (.projectId | startswith("prj_")) and (.team | startswith("team_")) and
    (.runtime | type == "boolean"))' "$(dirname "${BASH_SOURCE[0]}")/projects.json"
