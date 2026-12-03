"""Upload a synthetic canary or exact-commit build to a pinned Sentry project."""

import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import production_delivery as delivery
import sentry_bundle

WORKFLOW = "production-sentry-upload.yml"
VAULT = "18903093-d1d1-4683-bf92-8569fbb5e462"
KEY = "SENTRY_AUTH_TOKEN"
HANDOFF_KEY = "SENTRY_MAP_HANDOFF_IDENTITY"
CANARY = (1238743750, "tsilva/modelviz")
READER = "672c01c3-c025-40f9-b89b-5abcc03e8261"
PROJECTS = {"1228841811": ("tsilva/embeddingviz", "embeddingviz")}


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


def production_context():
    caller_id = delivery.required("GITHUB_REPOSITORY_ID")
    target = PROJECTS.get(caller_id)
    if not target or delivery.required("GITHUB_REPOSITORY_OWNER_ID") != "26742":
        raise delivery.DeliveryError("Repository has no pinned Production Sentry destination.")
    repository, project = target
    config = {"githubRepositoryId": int(caller_id), "repository": repository}
    sha = delivery.context(config)
    delivery.verify_ci(config, sha)
    return config, project, sha


def verify_artifact(config, sha):
    artifact_id = delivery.required("SENTRY_ARTIFACT_ID")
    if not re.fullmatch(r"[1-9][0-9]{0,19}", artifact_id):
        raise delivery.DeliveryError("Invalid source-map artifact ID.")
    artifact = delivery.request(
        "GET",
        delivery.GITHUB + f"/repos/{config['repository']}/actions/artifacts/{artifact_id}",
        delivery.required("GH_TOKEN"),
    )
    run = artifact.get("workflow_run") or {}
    if (
        artifact.get("id") != int(artifact_id)
        or artifact.get("name") != sentry_bundle.artifact_name()
        or artifact.get("expired") is not False
        or not re.fullmatch(r"sha256:[a-f0-9]{64}", artifact.get("digest") or "")
        or not 1 <= artifact["size_in_bytes"] <= sentry_bundle.MAX_BYTES * 1.05
        or run.get("id") != int(delivery.required("GITHUB_RUN_ID"))
        or run.get("repository_id") != config["githubRepositoryId"]
        or run.get("head_repository_id") != config["githubRepositoryId"]
        or run.get("head_branch") != "main"
        or run.get("head_sha") != sha
    ):
        raise delivery.DeliveryError("Source-map artifact does not belong to the exact Production run.")


def production_upload():
    config, project, sha = production_context()
    verify_artifact(config, sha)
    source = config | {
        "identityId": READER,
        "infisicalProjectId": VAULT,
        "secretNames": [HANDOFF_KEY, KEY],
    }
    keys = delivery.infisical_secrets(source, workflow=WORKFLOW)
    with tempfile.TemporaryDirectory() as work:
        assets = Path(work) / "assets"
        assets.mkdir()
        count = sentry_bundle.unpack(
            Path(delivery.required("RUNNER_TEMP")) / "sentry-handoff",
            assets,
            keys[HANDOFF_KEY],
        )
        delivery.context(config)
        destination = ["--org", "tsilva", "--project", project]
        run_sentry(
            assets,
            [
                "sourcemaps", "upload",
                *destination,
                "--release", sha,
                "--no-rewrite", "--wait", "--strict", ".",
            ],
            keys[KEY],
        )
        run_sentry(assets, ["releases", "new", *destination, sha], keys[KEY])
        run_sentry(assets, ["releases", "finalize", *destination, sha], keys[KEY])
    print(f"Sentry processed {count} source-map pairs for {project} release {sha}.")


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["check-artifact"]:
            configuration, _, revision = production_context()
            verify_artifact(configuration, revision)
        elif sys.argv[1:] == ["production"]:
            production_upload()
        elif not sys.argv[1:]:
            canary()
        else:
            raise delivery.DeliveryError("Unknown trusted upload mode.")
    except (delivery.DeliveryError, sentry_bundle.BundleError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print("Trusted Sentry upload failed; private details suppressed.", file=sys.stderr)
        sys.exit(1)
