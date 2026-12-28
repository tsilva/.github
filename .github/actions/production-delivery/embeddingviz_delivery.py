"""Fixed EmbeddingViz delivery. Only static data crosses the build boundary."""

import base64
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import zipfile

import deployment_sizes
import production_delivery as api
import sentry_project
import sentry_promote
import vercel_broker as broker
from vercel_broker import require

CALLER = ".github/workflows/production-delivery.yml"
ORIGIN_DIGEST = "f116e8c2322ced5366f80472e3277b8a09ea1c861f3ed22a3628f56fc7777ad0"
DIGEST = "31c0d54a580927485289313250a0cebf3370bbc8fa82432de6ae802ac6c4d1ee"
WORKFLOW = "embeddingviz-delivery.yml"
MAX_SIZE = 96 * 1024 * 1024
STATIC = re.compile(
    r"index\.html|robots\.txt|sitemap\.xml|"
    r"assets/[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:css|js|mjs|wasm)|"
    r"brand/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+\.(?:png|ico|json|webmanifest)"
)


def github(path):
    return api.request("GET", api.GITHUB + "/repos/" + broker.REPO + path, api.required("GH_TOKEN"))


def output(key, value):
    require(value and not any(c in value for c in "\r\n\0"))
    with open(api.required("GITHUB_OUTPUT"), "a") as out:
        print(f"{key}={value}", file=out)


def validate_caller(data, pin):
    require(re.fullmatch("[0-9a-f]{40}", pin))
    digest = hashlib.sha256(data.replace(pin.encode(), b"PIN")).hexdigest()
    if digest == ORIGIN_DIGEST:
        # Only the immediate successor of the last origin release can seed
        # the release marker and headers before the edge policy is activated.
        require(data.count(pin.encode()) == 1 and api.required("GITHUB_EVENT_NAME") == "workflow_run")
        commit = github("/commits/" + api.required("GITHUB_SHA"))
        require([p["sha"] for p in commit["parents"]] == ["af157943dcdb3c4b78a3df3880bf502ce7b7dfbb"])
        return "origin"
    require(data.count(pin.encode()) == 4 and digest == DIGEST)
    return "cdn"


def mode(event, inputs):
    if event == "workflow_run":
        return "promote"
    require(event == "workflow_dispatch" and api.required("GITHUB_ACTOR_ID") == "26742"
            and api.required("GITHUB_TRIGGERING_ACTOR") == "tsilva")
    require(set(inputs) == {"stage_prebuilt", "cache_audit"} and inputs["cache_audit"] == "false"
             and inputs["stage_prebuilt"] in ("true", "false"))
    return "stage" if inputs["stage_prebuilt"] == "true" else "promote"


def authorize(operation):
    require(operation in ("prepare", "stage", "promote"))
    require(api.required("GITHUB_RUN_ATTEMPT") == "1"
            and re.fullmatch("[1-9][0-9]{0,19}", api.required("GITHUB_RUN_ID")))
    config = sentry_project.configuration()
    require(config["repository"] == broker.REPO and config["githubRepositoryId"] == int(broker.RID)
            and config["vercelTeamId"] == broker.TEAM and config["vercelProjectId"] == broker.PROJECT
            and config["productionDomains"] == [broker.DOMAIN])
    sha = api.context(config)
    api.verify_ci(config, sha)
    wf = github("/contents/" + CALLER + "?ref=" + sha)
    require(wf["type"] == "file" and wf["encoding"] == "base64")
    profile = validate_caller(base64.b64decode(wf["content"]), api.required("SHARED_DELIVERY_REVISION"))
    event = json.loads(Path(api.required("GITHUB_EVENT_PATH")).read_text())
    intent = mode(api.required("GITHUB_EVENT_NAME"), event.get("inputs"))
    require(operation != "promote" or intent == "promote")
    return config, sha, intent, profile


def token(config):
    broker.validate_source()
    jwt = api.workflow_oidc(config, workflow=WORKFLOW)
    part = jwt.split(".")[1]
    claims = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    require(claims["runner_environment"] == "github-hosted" and claims["run_attempt"] == "1"
            and claims["run_id"] == api.required("GITHUB_RUN_ID")
            and claims["workflow_sha"] == api.required("GITHUB_SHA")
            and claims["job_workflow_sha"] == api.required("SHARED_DELIVERY_REVISION"))
    access = api.request("POST", api.INFISICAL + "/api/v1/auth/oidc-auth/login",
                         payload={"identityId": broker.IDENTITY, "jwt": jwt})["accessToken"]
    return broker.read(access)


def destination(config):
    broker.verify(api.required("VERCEL_TOKEN"))
    project = "/v9/projects/" + broker.PROJECT
    record = api.vercel_request(config, "GET", project)
    require(record["nodeVersion"] == "24.x" and (record.get("rootDirectory") or ".") == ".")
    alias = api.vercel_request(config, "GET", "/v4/aliases/" + broker.DOMAIN)
    require(alias["projectId"] == broker.PROJECT and alias["alias"] == broker.DOMAIN
            and api.deployment_id(alias["deploymentId"]))
    return alias["deploymentId"]


def public_dsn(config):
    rows = api.vercel_request(config, "GET", "/v10/projects/" + broker.PROJECT + "/env")["envs"]
    key = "VITE_SENTRY_DSN"
    row, = [r for r in rows if r["key"] == key and "production" in r["target"] and not r.get("gitBranch")]
    require(row["type"] in ("plain", "encrypted") and re.fullmatch("[A-Za-z0-9_-]+", row["id"]))
    setting = api.vercel_request(config, "GET", f"/v1/projects/{broker.PROJECT}/env/{row['id']}")
    require(setting["key"] == key and re.fullmatch(
        r"https://[a-f0-9]{32}@o[0-9]+\.ingest(?:\.[a-z]+)?\.sentry\.io/[0-9]+", setting["value"]))
    return setting["value"]


def artifact(sha):
    artifact_id = api.required("STATIC_ID")
    require(re.fullmatch("[1-9][0-9]{0,19}", artifact_id))
    run_id = api.required("GITHUB_RUN_ID")
    name = f"static-{run_id}-1.bin"
    row = github("/actions/artifacts/" + artifact_id)
    run = row["workflow_run"]
    require(row["id"] == int(artifact_id) and row["name"] == name and row["expired"] is False
            and 0 < row["size_in_bytes"] <= MAX_SIZE
            and run["id"] == int(run_id) and run["head_sha"] == sha and run["head_branch"] == "main"
            and run["repository_id"] == run["head_repository_id"] == int(broker.RID))
    path = Path(api.required("RUNNER_TEMP")) / "incoming" / name
    require(not path.is_symlink() and path.stat().st_size == row["size_in_bytes"])
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    require(row["digest"] == "sha256:" + digest)
    return path, digest


PUBLIC_IMAGES = (
    "favicon/favicon-32.png", "favicon/favicon-16.png", "favicon/favicon.ico",
    "apple-touch-icon.png", "og-image-1200x630.png", "android-chrome-192.png",
)


def image_routes(static, html):
    # The static handoff includes these bytes for independent validation.
    # Only this trusted adapter constructs routes. No caller-supplied URLs.
    images = []
    for name in PUBLIC_IMAGES:
        source = "brand/web-seo/" + name
        path = static / source
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        url = f"https://assets-embeddingviz.tsilva.eu/site-assets/{digest}/{path.name}?v={digest}"
        require(f'"{url}"' in html)
        images.append((path, {"src": "^/" + source.replace(".", r"\.") + "$", "status": 307,
                              "headers": {"Location": url, "Cache-Control": "no-cache"}}))
    for path, _ in images:
        path.unlink()
    return [route for _, route in images]


def assemble(archive, root, manifest=None):
    # Reconstruct the CLI input from scratch. No caller project files,
    # functions, routes, symlinks or executable hooks are accepted.
    vercel = root / ".vercel"
    build = vercel / "output"
    static = build / "static"
    static.mkdir(parents=True)
    (vercel / "project.json").write_text(json.dumps({
        "orgId": broker.TEAM, "projectId": broker.PROJECT, "projectName": "embeddingviz",
    }))
    headers = {"Cache-Control": "public, max-age=0, must-revalidate",
               "Cloudflare-CDN-Cache-Control": "public, max-age=86400"}
    if manifest:
        headers["Link"] = "<https://assets-embeddingviz.tsilva.eu>; rel=preconnect; crossorigin"
    routes = [{"src": "^/$", "headers": headers, "continue": True}, {"handle": "filesystem"}]
    with zipfile.ZipFile(archive) as bundle:
        items = bundle.infolist()
        require(1 <= len(items) <= 512 and sum(i.file_size for i in items) <= MAX_SIZE)
        for item in items:
            require(item.orig_filename == item.filename and STATIC.fullmatch(item.filename)
                    and item.compress_type == zipfile.ZIP_STORED
                    and stat.S_ISREG(item.external_attr >> 16))
            dest = static / item.filename
            dest.parent.mkdir(parents=True, exist_ok=True)
            with dest.open("xb") as file:
                file.write(bundle.read(item))
        html = (static / "index.html").read_text()
        require(f'data-dpl-id="gha-{api.required("GITHUB_RUN_ID")}-1"' in html)
        if manifest is None:
            require(any((static / "assets").glob("index-*.js")))
        else:
            require(re.fullmatch("[a-f0-9]{64}", manifest))
            expected = f"https://assets-embeddingviz.tsilva.eu/site-assets/{manifest}/publication.json?v={manifest}"
            require(f'<meta name="release-manifest" content="{expected}">' in html)
            require(not (static / "assets").exists())
            require('src="https://assets-embeddingviz.tsilva.eu/site-assets/vite/' in html)
            routes[1:1] = image_routes(static, html)
    (build / "config.json").write_text(json.dumps({"version": 3, "routes": routes}))


class ClientFailure(Exception):
    """Report only a fixed classification, never text from the client."""


def classify(result):
    data = (result.stdout + result.stderr).lower()
    if any(v in data for v in (b"not_authorized", b"unauthorized", b"forbidden", b"invalid_token",
                                b"invalid token", b"authentication", b"not authenticated")):
        return "client authentication"
    if any(v in data for v in (b"econnreset", b"etimedout", b"enotfound", b"network error",
                                b"fetch failed", b"eai_again", b"timed out")):
        return "client transport"
    if any(v in data for v in (b"home directory", b"interactive_confirmation_required",
                                b"prebuilt", b"invalid_project_link", b"archive")):
        return "prebuilt packaging"
    return "client rejection"


def live_sizes(config, previous):
    try:
        row = api.vercel_request(config, "GET", "/v13/deployments/" + api.deployment_id(previous))
        if (row["projectId"] == broker.PROJECT and row["id"] == previous and row["target"] == "production"
                and row["readyState"] == "READY" and api.production_aliases_assigned(row)):
            return row
    except Exception:
        # Optional read. A missing baseline cannot relax or block the existing delivery checks.
        pass
    return None


def stage(root, sha, digest, sizes=None, live=None):
    run = api.required("GITHUB_RUN_ID")
    args = [api.required("RUNNER_TEMP") + "/vercel-cli/node_modules/.bin/vercel",
            "deploy", "--prebuilt", "--prod", "--skip-domain", "--archive=tgz", "--yes", "--non-interactive"]
    args.extend(deployment_sizes.arguments(sizes, live))
    for key, value in dict(prebuiltCommit=sha, githubCommitSha=sha, prebuiltRun=run,
                           prebuiltAttempt="1", staticDigest=digest).items():
        args += ["--meta", key + "=" + value]
    # The CLI refuses noninteractive deployments of HOME. Keep even an
    # empty client profile entirely outside the tree sent to Vercel.
    env = dict(PATH=os.environ["PATH"], CI="true", VERCEL_TELEMETRY_DISABLED="1",
               VERCEL_ORG_ID=broker.TEAM, VERCEL_PROJECT_ID=broker.PROJECT,
               VERCEL_TOKEN=api.required("VERCEL_TOKEN"))
    with tempfile.TemporaryDirectory() as home:
        require(not Path(home).resolve().is_relative_to(root.resolve()))
        try:
            result = subprocess.run(args, cwd=root, env=dict(env, HOME=home), capture_output=True, timeout=360)
        except subprocess.TimeoutExpired:
            raise ClientFailure("client transport") from None
        except OSError:
            raise ClientFailure("client startup") from None
    if result.returncode:
        raise ClientFailure(classify(result))
    try:
        response = json.loads(result.stdout)
        deployment = response["deployment"]["id"]
        require(response["status"] == "ok" and api.deployment_id(deployment))
        return deployment
    except Exception:
        raise ClientFailure("client receipt") from None


def verify_stage(config, deployment, sha, digest):
    require(api.deployment_id(deployment) and re.fullmatch("[a-f0-9]{64}", digest))
    row = api.vercel_request(config, "GET", "/v13/deployments/" + deployment)
    meta = row["meta"]
    require(row["id"] == deployment and row["projectId"] == broker.PROJECT and row["prebuilt"] is True
            and row["target"] == "production" and row["readyState"] == "READY" and row["alias"] == []
            and meta["prebuiltCommit"] == sha and meta["prebuiltRun"] == api.required("GITHUB_RUN_ID")
            and meta["prebuiltAttempt"] == "1" and meta["staticDigest"] == digest)


def main(operation):
    step = "authorization"
    try:
        config, sha, intent, profile = authorize(operation)
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            if operation == "stage":
                step = "static artifact verification"
                archive, digest = artifact(sha)
                assemble(archive, root, api.required("PUBLIC_MANIFEST") if profile == "cdn" else None)
                sizes = deployment_sizes.collect(root / ".vercel/output")
            step = "OIDC and isolated source"
            os.environ["VERCEL_TOKEN"] = token(config)
            step = "project and alias verification"
            previous = destination(config)
            if operation == "prepare":
                step = "public build configuration"
                output("dsn", public_dsn(config))
                output("profile", profile)
                output("intent", intent)
                output("previous", previous)
                return
            require(previous == api.required("PREVIOUS"))
            if operation == "stage":
                step = "prebuilt staging"
                api.context(config)
                deployment = stage(root, sha, digest, sizes, live_sizes(config, previous))
                step = "staging receipt"
                verify_stage(config, deployment, sha, digest)
                require(destination(config) == previous)
                output("deployment", deployment)
                output("digest", digest)
                print(f"Verified staged prebuilt deployment {deployment} for {sha}.")
            else:
                step = "promotion receipt"
                verify_stage(config, api.required("SENTRY_STAGED_DEPLOYMENT"), sha, api.required("STATIC_DIGEST"))
                step = "promotion and alias check"
                sentry_promote.promote()
    except ClientFailure as error:
        sys.exit("EmbeddingViz delivery stopped at " + str(error) + ".")
    except Exception:
        sys.exit("EmbeddingViz delivery stopped at " + step + ".")
    finally:
        os.environ.pop("VERCEL_TOKEN", None)


if __name__ == "__main__":
    main(sys.argv[1])
