#!/usr/bin/env bash
# The digest covers Linux x64 package contents, executable bits and symlinks.
set -euo pipefail
tools="$(cd "$(dirname "$0")" && pwd)"
expected=b5efed3fe90c56ee4cc6bdade5eb1adb8782a0c342894d0a1096db1f0c9e487b
cached="$RUNNER_TEMP/verified-vercel-cli"
verify() {
  [[ -d "$1" && ! -L "$1" && -d "$1/node_modules" && ! -L "$1/node_modules" ]] || return 1
  local actual
  actual=$(node "$tools/cli-tree.mjs" "$1/node_modules") || return 1
  if [[ "$actual" != "$expected" ]]; then
    echo "CLI tree mismatch ($actual)" >&2
    return 1
  fi
}

if verify "$cached"; then
  cli=$cached
  source=cache
else
  # The restored directory may contain links or extra executables. Never
  # install over it or add it to PATH when verification has failed.
  cli=$(mktemp -d "$RUNNER_TEMP/vercel-cli.XXXXXXXX")
  cp "$tools"/cli/{package.json,package-lock.json,.npmrc} "$cli/"
  (cd "$cli" && npm ci --prefer-offline --no-fund --no-audit --ignore-scripts --min-release-age=1)
  unlink "$cli/node_modules/.package-lock.json"
  verify "$cli" || { echo "Unrecognized locked CLI installation" >&2; exit 1; }
  source=lockfile
  if [[ ! -e "$cached" && ! -L "$cached" ]]; then
    mv -T "$cli" "$cached"
    cli=$cached
    echo "save=true" >> "$GITHUB_OUTPUT"
  fi
fi
test -x "$cli/node_modules/.bin/vercel"
echo "$cli/node_modules/.bin" >> "$GITHUB_PATH"
echo "Verified Vercel CLI from $source in ${SECONDS}s"
