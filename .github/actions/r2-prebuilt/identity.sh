#!/usr/bin/env bash
# Resolve the deployment policy from the pinned action, never from the workspace.
set -euo pipefail
[[ "$GITHUB_REF" == refs/heads/main && "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]] || exit 1
[[ "$GITHUB_RUN_ID" =~ ^[1-9][0-9]*$ && "$GITHUB_RUN_ATTEMPT" =~ ^[1-9][0-9]*$ ]] || exit 1
if [[ "$GITHUB_REPOSITORY_ID" == 1520966559 ]]; then
  [[ "$GITHUB_EVENT_NAME" == workflow_dispatch && "$GITHUB_ACTOR_ID" == 26742 &&
     "$GITHUB_TRIGGERING_ACTOR" == tsilva && "$GITHUB_RUN_ATTEMPT" == 1 &&
     "$GITHUB_WORKFLOW_REF" == "tsilva/turbotoot/.github/workflows/production-delivery.yml@refs/heads/main" ]] || exit 1
fi
if [[ "$GITHUB_REPOSITORY_ID" == 1499240245 ]]; then
  [[ "$GITHUB_EVENT_NAME" == workflow_dispatch && "$GITHUB_ACTOR_ID" == 26742 &&
     "$GITHUB_TRIGGERING_ACTOR" == tsilva &&
     "$GITHUB_WORKFLOW_REF" == "tsilva/riftburn/.github/workflows/production-delivery.yml@refs/heads/main" ]] || exit 1
fi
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
