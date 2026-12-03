#!/usr/bin/env bash
set -euo pipefail
curl --fail --silent --show-error --location --retry 3 \
  https://github.com/getsentry/sentry-cli/releases/download/3.8.2/sentry-cli-Linux-x86_64 \
  --output "$RUNNER_TEMP/trusted-sentry-cli"
echo "c958865f9d4000183509ea21b1f04925d5390de6d8d87386b9e69f2b305070c3  $RUNNER_TEMP/trusted-sentry-cli" | sha256sum --check
chmod u+x "$RUNNER_TEMP/trusted-sentry-cli"
