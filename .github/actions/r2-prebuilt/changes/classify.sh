#!/usr/bin/env bash
set -eo pipefail
docs_only=${DOCS_ONLY:-false}
case "$docs_only" in
  true) [[ "$GITHUB_EVENT_NAME" == workflow_run ]] || exit 0 ;;
  false) ;;
  *) echo "Invalid docs-only setting" >&2; exit 1 ;;
esac
manual=false
if [[ "$GITHUB_EVENT_NAME" == workflow_dispatch ]]; then
  # Only an owner dispatch can use a prior Riftburn manifest. Never skip
  # a requested release or infer a successful CI scan from a dispatch.
  if [[ "$GITHUB_REPOSITORY" != tsilva/riftburn || "$GITHUB_REPOSITORY_ID" != 1499240245 ||
        "$GITHUB_ACTOR_ID" != 26742 || "$GITHUB_TRIGGERING_ACTOR" != tsilva ||
        "$GITHUB_REF" != refs/heads/main || "$GITHUB_RUN_ATTEMPT" != 1 ]]; then exit 0; fi
  manual=true
fi
repo="repos/$GITHUB_REPOSITORY"
confirm_snapshot() {
  # Missing evidence (including partial reruns) requires a fresh scan.
  gh api "repos/$GITHUB_REPOSITORY/actions/runs/$CI_RUN/attempts/$CI_ATTEMPT/jobs?per_page=100" |
    jq -e --arg sha "$GITHUB_SHA" --argjson run "$CI_RUN" --argjson attempt "$CI_ATTEMPT" '
      .total_count == (.jobs | length) and
      ([.jobs[] | select(
        .name == "Production snapshot / Scan committed secrets" and
        .run_id == $run and .run_attempt == $attempt and .head_sha == $sha and
        .status == "completed" and .conclusion == "success")] | length == 1)' >/dev/null
}
if [[ "$manual" == false && "$docs_only" == false ]]; then
  confirm_snapshot &
  snapshot_pid=$!
fi
runs="$repo/actions/workflows/production-delivery.yml/runs"
# A successful run can have intentionally skipped publication.
# Exclude the reserved scheduled/manual read-only audit. Walk past only explicit
# skips in the remaining releases. Missing history requires a full delivery.
last_promotion() {
  local candidates run attempt sha jobs state promotion="publish / promote"
  if [[ "$GITHUB_REPOSITORY" == tsilva/curriculum-vitae ]]; then promotion="Production / publish / promote"; fi
  if [[ "$GITHUB_REPOSITORY" == tsilva/scummbench && "${GITHUB_REPOSITORY_ID:-}" == 1453828526 ]]; then
    promotion="Build, stage and promote the exact CI commit / promote / broker"
  fi
  candidates=$(gh api "$runs?branch=main&status=success&per_page=50" |
    jq -r --argjson number "$GITHUB_RUN_NUMBER" '
      [.workflow_runs[] | select(.run_number < $number) |
       select(((.event == "schedule" or .event == "workflow_dispatch") and
               .display_title == "Audit public HTML cache") | not)][:15][] |
      [.id, .run_attempt, .head_sha] | @tsv') || return 1
  while read -r run attempt sha; do
    [[ "$run" =~ ^[0-9]+$ && "$attempt" =~ ^[0-9]+$ && "$sha" =~ ^[0-9a-f]{40}$ ]] || return 1
    jobs="$repo/actions/runs/$run/attempts/$attempt/jobs?per_page=100"
    state=$(gh api "$jobs" | jq -er --arg promotion "$promotion" --arg sha "$sha" --argjson run "$run" --argjson attempt "$attempt" '
      select(.total_count == (.jobs | length)) |
      [.jobs[] | select(.run_id == $run and .run_attempt == $attempt and .head_sha == $sha and .conclusion == "success")] |
      if any(.name == $promotion) then "promoted"
      elif any((.name == "Check for documentation-only changes" or .name == "Check for documentation or test changes" or .name == "eligibility / Check for documentation or test changes") and
        any(.steps[]?; .name == "Record intentional delivery skip" and .conclusion == "success"))
      then "skipped" else error("Missing promotion or explicit delivery skip") end') || state=unknown
    if [[ "$state" == promoted ]]; then
      # A chain of intentional skips needs just one full comparison.
      gh api "$repo/compare/$sha...$GITHUB_SHA" > "$RUNNER_TEMP/changes.json" || return 1
      echo "$sha"
      return 0
    fi
    [[ "$state" == skipped ]] || return 1
  done <<< "$candidates"
  return 1
}
if base=$(last_promotion) &&
   [[ "$base" =~ ^[0-9a-f]{40}$ ]] &&
   jq -e --arg base "$base" '
     .status == "ahead" and .merge_base_commit.sha == $base and
     (.files | type == "array" and length > 0 and length < 300)' "$RUNNER_TEMP/changes.json" >/dev/null
then
  echo "base=$base" >> "$GITHUB_OUTPUT"
  if [[ "$manual" == true ]]; then exit 0; fi
  scummbench=false
  if [[ "$GITHUB_REPOSITORY" == tsilva/scummbench && "${GITHUB_REPOSITORY_ID:-}" == 1453828526 ]]; then
    scummbench=true
  fi
  if jq -e --argjson scummbench "$scummbench" --argjson docs_only "$docs_only" --arg more "${EXTRA_TEST_PATTERN:-}" '
      def doc:
        test("^docs/.+[.]md\\z") or
        test("^(README|CONTRIBUTING|CHANGELOG|CODE_OF_CONDUCT|SECURITY|AGENTS|CLAUDE|SPECS|RELEASE_CHECKLIST|DESIGN_SYSTEM|CONTEXT|PLAN)[.]md\\z");
      def nonrelease: doc or ($docs_only == false and
          (test("^(test/[A-Za-z0-9._-]+[.]test[.]mjs)\\z") or
           ($scummbench and test("^test/[A-Za-z0-9._-]+[.]test[.]js\\z")) or
           ($more != "" and test($more))));
      all(.files[];
        (.status == "added" or .status == "removed" or .status == "modified" or
          (.status == "renamed" and (.previous_filename | type == "string"))) and
        (.filename | nonrelease) and ((.previous_filename // .filename) | nonrelease))' "$RUNNER_TEMP/changes.json" >/dev/null
  then
    echo "skip_delivery=true" >> "$GITHUB_OUTPUT"
  elif [[ "$docs_only" == false && -n "${FULL_CHECK_PATTERN:-}" ]] && jq -e --arg extra "$FULL_CHECK_PATTERN" '
    # Check both sides of renames. Changes to asset generation, serving
    # or storage require a fresh verification through the public CDN.
    def delivery:
      test("^(cloudflare/|[.]github/(staging|actions)/|next[.]config[.]|vercel[.]json|pnpm-lock[.]yaml|package[.]json)") or
      test("^[.]github/workflows/(public-asset-(publish|receipt)|prebuilt-delivery|production-delivery)[.]yml$") or
      test($extra);
    all(.files[]; (.filename | delivery | not) and ((.previous_filename // .filename) | delivery | not))' "$RUNNER_TEMP/changes.json" >/dev/null
  then
    echo "storage_only=true" >> "$GITHUB_OUTPUT"
  fi
fi

if [[ "$manual" == true || "$docs_only" == true ]]; then exit 0; fi
if wait "$snapshot_pid"; then
  echo "verified=true" >> "$GITHUB_OUTPUT"
else
  echo "No matching CI snapshot. A delivery requires a fresh scan."
fi
