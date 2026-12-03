"""Verify the hosted Sentry uploader with generated, non-application assets."""

import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import production_delivery as delivery

WORKFLOW = "production-sentry-upload.yml"
VAULT = "18903093-d1d1-4683-bf92-8569fbb5e462"
KEY = "SENTRY_AUTH_TOKEN"
CANARY = (1238743750, "tsilva/modelviz")


def verify_canary(config):
    if (config["githubRepositoryId"], config["repository"]) != CANARY:
        raise delivery.DeliveryError("Repository is outside the Sentry canary.")
    if delivery.required("GITHUB_EVENT_NAME") != "workflow_dispatch":
        raise delivery.DeliveryError("The Sentry canary requires a manual dispatch.")
    event = json.loads(Path(delivery.required("GITHUB_EVENT_PATH")).read_text())
    if event.get("inputs", {}).get("sentry_upload_canary") != "true":
        raise delivery.DeliveryError("The dispatch did not select the Sentry canary.")
    sha = delivery.context(config)
    delivery.verify_ci(config, sha)
    return sha


def run_sentry(assets, args, token=None):
    # Keep runner credentials and app configuration out of the CLI process.
    # cwd and HOME contain only the generated fixture and any CLI scratch files.
    cli = Path(delivery.required("RUNNER_TEMP")) / "trusted-sentry-cli"
    env = {"HOME": str(assets.parent), "SENTRY_URL": "https://sentry.io"}
    if token:
        env[KEY] = token
    try:
        subprocess.run(
            [str(cli), *args],
            cwd=assets,
            env=env,
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=150,
        )
    except (OSError, subprocess.SubprocessError):
        raise delivery.DeliveryError(
            f"Sentry CLI {args[1]} failed; CLI output suppressed."
        ) from None


def prepare_fixture(assets, release):
    script = assets / "sentry-upload-canary.js"
    source_map = script.with_suffix(".js.map")
    source = f"export const canary = {json.dumps(release)};\n"
    script.write_text(source + f"//# sourceMappingURL={source_map.name}\n")
    source_map.write_text(
        json.dumps(
            {
                "version": 3,
                "file": script.name,
                "sources": [script.with_suffix(".source.js").name],
                "sourcesContent": [source],
                "names": [],
                "mappings": "AAAA",
            }
        )
    )
    run_sentry(assets, ["sourcemaps", "inject", "."])
    match = re.search(
        r"^//# debugId=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$",
        script.read_text(),
        re.M,
    )
    data = json.loads(source_map.read_text())
    map_ids = {data[key] for key in ("debugId", "debug_id") if key in data}
    if not match or map_ids != {match[1]}:
        raise delivery.DeliveryError("The canary has no matching JavaScript and map Debug ID.")
    return match[1]


def canary():
    config = delivery.configuration()
    sha = verify_canary(config)
    release = "sentry-upload-canary-" + sha
    with tempfile.TemporaryDirectory() as scratch:
        assets = Path(scratch) / "assets"
        assets.mkdir()
        debug_id = prepare_fixture(assets, release)

        # Reuse the same reader and credential exchange as Production delivery,
        # but use a fixed, separate vault and fetch this single key.
        source = {
            "repository": config["repository"],
            "githubRepositoryId": config["githubRepositoryId"],
            "identityId": config["identityId"],
            "infisicalProjectId": VAULT,
            "secretNames": [KEY],
        }
        token = delivery.infisical_secrets(source, workflow=WORKFLOW)[KEY]
        delivery.context(config)
        run_sentry(
            assets,
            [
                "sourcemaps", "upload",
                "--org", "tsilva",
                "--project", "modelviz",
                "--release", release,
                "--wait", "--strict", ".",
            ],
            token,
        )
    print(f"Sentry accepted the ModelViz canary bundle for {release} (Debug ID {debug_id}).")


if __name__ == "__main__":
    try:
        canary()
    except delivery.DeliveryError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print("Sentry canary failed; private details suppressed.", file=sys.stderr)
        sys.exit(1)
