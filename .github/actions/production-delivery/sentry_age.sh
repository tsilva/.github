#!/usr/bin/env bash
set -euo pipefail

archive="$RUNNER_TEMP/sentry-age.tar.gz"
curl --fail --silent --show-error --location --retry 3 \
  https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-amd64.tar.gz \
  --output "$archive"
echo "63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd  $archive" | sha256sum --check
tar -xOzf "$archive" age/age > "$RUNNER_TEMP/sentry-age"
chmod u+x "$RUNNER_TEMP/sentry-age"
rm "$archive"
