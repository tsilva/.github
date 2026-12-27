#!/usr/bin/env bash
set -euo pipefail
policy=$(bash "$(dirname "$0")/../identity.sh")
VERCEL_PROJECT_ID=$(jq -er .projectId <<< "$policy")
VERCEL_ORG_ID=$(jq -er .team <<< "$policy")
project_name=$(jq -er .project <<< "$policy")
test -n "$VERCEL_TOKEN"
[[ "$DEPLOYMENT_ID" =~ ^dpl_[A-Za-z0-9]+$ ]]
if jq -e .runtime <<< "$policy" >/dev/null; then
  [[ "$RUNTIME_MANIFEST" =~ ^[a-f0-9]{64}$ ]] || exit 1
else
  [[ -z "$RUNTIME_MANIFEST" ]] || exit 1
fi
[[ -z "$PUBLIC_MANIFEST" || "$PUBLIC_MANIFEST" =~ ^[a-f0-9]{64}$ ]] || exit 1
vercel_get() {
  printf 'Authorization: Bearer %s\n' "$VERCEL_TOKEN" |
    curl --silent --show-error --fail --max-time 20 --retry 2 --header @- \
      "https://api.vercel.com$1?teamId=$VERCEL_ORG_ID"
}
deadline=$((SECONDS + 360))
while true; do
  deployment=$(vercel_get "/v13/deployments/$DEPLOYMENT_ID")
  state=$(jq -er '.readyState' <<< "$deployment")
  case "$state" in
    READY) break ;;
    QUEUED|INITIALIZING|BUILDING|PENDING) ;;
    *) echo "Unexpected Vercel deployment state: $state" >&2; exit 1 ;;
  esac
  if (( SECONDS >= deadline )); then
    echo "Timed out waiting for $DEPLOYMENT_ID" >&2
    exit 1
  fi
  sleep 5
done
printf '%s\n' "$deployment" |
  jq -e --arg host "${DEPLOYMENT_URL#https://}" --arg project "$VERCEL_PROJECT_ID" \
    --arg slug "$project_name" --arg public_manifest "$PUBLIC_MANIFEST" --arg runtime_manifest "$RUNTIME_MANIFEST" \
    --arg id "$DEPLOYMENT_ID" --arg commit "$GITHUB_SHA" --arg run "$GITHUB_RUN_ID" \
    --arg attempt "$GITHUB_RUN_ATTEMPT" '
      .id == $id and .url == $host and .projectId == $project and .target == "production"
      and .readyState == "READY" and .alias == [] and .prebuilt == true
      and .checksConclusion != "failed" and .checks["deployment-alias"].state != "failed"
      and (.meta[$slug + "PublicManifest"] // "") == $public_manifest
      and .meta[$slug + "BuildCommit"] == $commit and .meta[$slug + "BuildRun"] == $run
      and .meta.prebuiltCommit == $commit and .meta.prebuiltRun == $run
      and .meta.prebuiltAttempt == $attempt and .meta.prebuiltRunAttempt == $attempt and (.meta[$slug + "RuntimeManifest"] // "") == $runtime_manifest
    '
vercel_get "/v6/deployments/$DEPLOYMENT_ID/files" |
  jq -e --argjson policy "$policy" '
    def function_paths($parent):
      ($parent + [.name]) as $path
      | if .type == "lambda" then ($path | join("/"))
        else (.children[]? | function_paths($path))
        end;
    [.[] | select(.name == "out") | function_paths([])] as $functions
    | ($policy.required | all(. as $name | $functions | index($name) != null))
    and ($policy.project != "riftburn" or ($functions | length == 0))
    and ($policy.project != "aigrounds" or ($functions | all(
      test("^out/(playgrounds/[a-z0-9-]+|experimental/transformer-forward-pass)([./]|$)") | not)))
    and ($policy.project != "modelarchviz" or ($functions | all(
      test("^out/models/[a-z0-9-]+([./]|$)") | not)))
    and ($policy.forbidden | all(. as $name | $functions | index($name) == null))
    and ($policy.staticRoutes | all(. as $route | $functions | all(
    . != ("out/" + $route) and
    (startswith("out/" + $route + ".") or startswith("out/" + $route + "/") | not))))'
