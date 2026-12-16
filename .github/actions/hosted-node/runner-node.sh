#!/usr/bin/env bash
# Use only complete, stable installations from the hosted tool cache.
set -euo pipefail

if [[ ${RUNNER_ENVIRONMENT:-} != github-hosted || ${RUNNER_OS:-} != Linux ||
      ${RUNNER_ARCH:-} != X64 || -z ${RUNNER_TOOL_CACHE:-} ]]; then
  exit 0
fi

major=${1:-24}
case "$major" in
  22) minor=18 ;;
  24) minor=2 ;;
  26) minor=0 ;;
  *) exit 0 ;;
esac
while IFS= read -r path; do
  version=${path##*/}
  [[ "$version" =~ ^$major\.([0-9]+)\.[0-9]+$ ]] || continue
  # The publisher entry point uses import.meta.main.
  (( BASH_REMATCH[1] >= minor )) || continue
  root="$RUNNER_TOOL_CACHE/node/$version/x64"
  [[ -f "$root.complete" && -x "$root/bin/node" ]] || continue
  if [[ $("$root/bin/node" --version) == "v$version" ]]; then
    echo "$root/bin" >> "$GITHUB_PATH"
    echo "found=true" >> "$GITHUB_OUTPUT"
    echo "Using hosted Node $version"
    exit 0
  fi
done < <(printf '%s\n' "$RUNNER_TOOL_CACHE"/node/"$major".* | sort -Vr)
