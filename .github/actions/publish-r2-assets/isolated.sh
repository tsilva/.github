#!/usr/bin/env bash
# No credentials, workflow commands or runner services in the browser process.
set -euo pipefail
exported=(PATH HOME RUNNER_TEMP GITHUB_REPOSITORY GITHUB_REPOSITORY_ID GITHUB_EVENT_NAME
          GITHUB_REF GITHUB_WORKFLOW_REF GITHUB_RUN_ID GITHUB_RUN_ATTEMPT GITHUB_SHA
          GITHUB_ACTOR_ID GITHUB_TRIGGERING_ACTOR)
case "$1" in
  assets) exported+=(FILE DIGEST STORED GITHUB_OUTPUT GITHUB_STEP_SUMMARY); script=finish.mjs ;;
  protected) exported+=(PROTECTED_PATHS); script=../r2-prebuilt/protected/check.mjs ;;
  *) exit 2 ;;
esac
clean=()
for name in "${exported[@]}"; do clean+=("$name=${!name}"); done
exec env -i "${clean[@]}" node "$(dirname "$0")/$script"
