"""Production delivery operations admitted by the reviewed fleet workflow."""

import base64
import hashlib
from http.client import HTTPSConnection
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.parse import parse_qs, urlsplit

import deployment_sizes
import production_delivery as api
import sentry_promote
import vercel_fleet as fleet
from embeddingviz_delivery import ClientFailure, classify, output
from vercel_broker import require

WORKFLOW = "vercel-fleet.yml"
CALLER = ".github/workflows/production-delivery.yml"
RELEASES = json.loads(Path(__file__).with_name("fleet-releases.json").read_text())
MAX_BYTES = 800 * 1024 * 1024


def validate_adapter(body, pin, digest):
    data = base64.b64decode(body["content"])
    require((b"uses: tsilva/.github/.github/workflows/vercel-fleet.yml@" + pin.encode() + b"\n") in data)
    require(hashlib.sha256(data.replace(pin.encode(), b"PIN")).hexdigest() == digest)


SCAN = ".github/workflows/runtime-cleanup.yml"
SCAN_DIGEST = "cdf5bd76d839f3cd1d895602955a2dc654b785b7410d59bcce8e9485ac8afe0d"


def authorize_scan(cfg):
    require(cfg["repository"] == "tsilva/scummweb" and cfg["githubRepositoryId"] == 1194484994
            and api.required("GITHUB_EVENT_NAME") == "workflow_dispatch"
            and api.required("GITHUB_ACTOR_ID") == "26742" and api.required("GITHUB_TRIGGERING_ACTOR") == "tsilva")
    return fleet.revision(cfg, SCAN, SCAN_DIGEST)


def retention_inventory(cfg, legacy):
    """Project-scoped read only. Never return provider metadata or partial pages."""
    require(cfg["repository"] == "tsilva/scummweb" and cfg["githubRepositoryId"] == 1194484994)
    path = "/v7/deployments?projectId=" + cfg["vercelProjectId"] + "&limit=100"
    result = {}
    until = None
    while True:
        page = api.vercel_request(cfg, "GET", path + ("&until=" + str(until) if until else ""))
        rows, cursor = page["deployments"], page["pagination"]
        require(isinstance(rows, list) and len(rows) <= 100 and cursor["count"] == len(rows))
        for row in rows:
            ident = row["uid"]
            require(re.fullmatch("dpl_[a-zA-Z0-9]{1,80}", ident) and ident not in result
                    and row["name"] == "scummweb" and row.get("projectId", cfg["vercelProjectId"]) == cfg["vercelProjectId"])
            tags = row["meta"]
            manifest = tags.get("scummwebRuntimeManifest")
            if ident in legacy:
                old = legacy[ident]
                require(tags.get("scummwebBuildCommit", tags.get("githubCommitSha")) == old["sha"])
                if manifest is None and old.get("bundledRuntime") is True:
                    result[ident] = "bundled"
                    continue
                require(manifest is None or manifest == old.get("manifestSha256"))
                manifest = old["manifestSha256"]
            require(isinstance(manifest, str) and re.fullmatch("[a-f0-9]{64}", manifest))
            result[ident] = manifest
        require(0 < len(result) <= 1000)
        if cursor["next"] is None:
            return json.dumps(result, separators=(",", ":"))
        require(rows and re.fullmatch("[1-9][0-9]{0,15}", str(cursor["next"])))
        value = int(cursor["next"])
        require(until is None or value < until)
        until = value


def scan_retained():
    cfg = fleet.registered()
    sha, pin = authorize_scan(cfg)
    # Legacy references are read as data at the verified commit. No caller code runs here.
    item = api.request("GET", api.GITHUB + "/repos/tsilva/scummweb/contents/data/runtime-publications/"
                       + "legacy-deployments.json?ref=" + sha, api.required("GH_TOKEN"))
    require(item["type"] == "file" and item["encoding"] == "base64")
    legacy = json.loads(base64.b64decode(item["content"]))
    require(isinstance(legacy, dict))
    access = fleet.login(cfg, sha, pin, WORKFLOW, SCAN)
    os.environ["VERCEL_TOKEN"] = fleet.read(cfg, access)
    api.verify_vercel(cfg)
    output("inventory", retention_inventory(cfg, legacy))


def authorize(operation):
    cfg = fleet.registered()
    policy = RELEASES[str(cfg["githubRepositoryId"])]
    require(operation in policy["operations"])
    sha, pin = fleet.revision(cfg, CALLER, policy["digest"])
    require(api.context(cfg) == sha)
    event = api.required("GITHUB_EVENT_NAME")
    if event == "workflow_dispatch":
        inputs = json.loads(Path(api.required("GITHUB_EVENT_PATH")).read_text()).get("inputs") or {}
        require(inputs.get("cache_audit", "false") == "false")
        if cfg["repository"] == "tsilva/yomiru" and operation != "sync":
            require(inputs.get("release_sha") == sha)
        if operation == "promote":
            require(inputs.get("stage_prebuilt", "false") == "false")
    else:
        require(event == "workflow_run" and not policy.get("manualOnly"))
        if cfg["repository"] == "tsilva/yomiru":
            require(operation == "sync")
    adapters = policy.get("workflows", {})
    if cfg["repository"] in ("tsilva/demolab", "tsilva/scummweb"):
        require(set(adapters) == {"prebuilt-delivery.yml"})
    for name, digest in adapters.items():
        body = api.request("GET", api.GITHUB + "/repos/" + cfg["repository"]
                           + "/contents/.github/workflows/" + name + "?ref=" + sha, api.required("GH_TOKEN"))
        validate_adapter(body, pin, digest)
    return cfg, policy, sha, pin


def synchronize(cfg, policy):
    for group in policy["sync"]:
        require(group in ("runtime", "ga4", "providers"))
        source = api.configuration(ga4_config_only=group == "ga4", tubescribe_providers_only=group == "providers")
        require(all(source[k] == cfg[k] for k in ("githubRepositoryId", "repository", "vercelProjectId")))
        values = api.infisical_secrets(source, workflow=WORKFLOW)
        api.context(cfg)
        if group == "ga4":
            require(re.fullmatch(r"G-[A-Z0-9]{8,16}", values["PUBLIC_GA_MEASUREMENT_ID"]))
        if source["destination"] == "cloudflare-worker":
            require(cfg["repository"] == "tsilva/chatex" and group == "runtime")
            api.sync_worker(source, values[source["secretNames"][0]])
        else:
            require(source["destination"] == "vercel")
            api.sync_vercel(source, values)
        print(f"Verified {len(values)} registered configuration entries.")


def public_settings(cfg, policy):
    project = cfg["vercelProjectId"]
    meta = api.vercel_request(cfg, "GET", "/v9/projects/" + project)
    require(meta["name"] == cfg["vercelProjectName"] and (meta.get("rootDirectory") or ".") == policy["root"]
            and meta["nodeVersion"] == policy["node"] + ".x")
    fields = ("framework", "nodeVersion", "buildCommand", "installCommand", "outputDirectory",
              "directoryListing", "analyticsId", "rootDirectory", "sourceFilesOutsideRootDirectory")
    settings = {k: meta.get(k) for k in fields}
    rows = api.vercel_request(cfg, "GET", "/v10/projects/" + project + "/env")["envs"]
    overrides = json.loads(os.getenv("PUBLIC_OVERRIDES") or "{}")
    clerk_verified = False
    if cfg["repository"] == "tsilva/reshoot":
        binding, = [r for r in rows if r["key"] == "CLERK_SECRET_KEY" and "production" in r["target"]]
        require(binding["type"] == "sensitive" and binding["target"] == ["production"] and not binding.get("gitBranch"))
        require(not binding.get("customEnvironmentIds"))
        clerk_verified = True
    if policy.get("framework"):
        require(settings["framework"] == policy["framework"])
    values = {}
    for key in policy["public"]:
        require(re.fullmatch(r"(?:NEXT_PUBLIC_|VITE_|PUBLIC_)[A-Z0-9_]+|SENTRY_(?:ORG|PROJECT|BASE_URL|ENVIRONMENT)|R2_ENDPOINT", key))
        matches = [r for r in rows if r["key"] == key and "production" in r["target"] and not r.get("gitBranch")]
        if not matches and key in policy.get("optional", []):
            continue
        row, = matches
        if key in overrides:
            require(cfg["repository"] in ("tsilva/reshoot", "tsilva/tubescribe")
                    and key == "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY" and row["type"] == "sensitive"
                    and re.fullmatch("pk_live_[A-Za-z0-9_=-]+", overrides[key]))
            value = overrides[key]
        else:
            require(row["type"] in ("plain", "encrypted", "system") and re.fullmatch("[A-Za-z0-9_-]+", row["id"]))
            item = api.vercel_request(cfg, "GET", f"/v1/projects/{project}/env/{row['id']}")
            require(item["key"] == key)
            value = item["value"]
        require(isinstance(value, str) and value and not any(c in value for c in "\r\n\0"))
        if policy.get("layout"):
            require(row.get("visibility") != "secret")
            if key.endswith("SENTRY_DSN"):
                require(re.fullmatch(r"https://[a-fA-F0-9]+@[a-zA-Z0-9.-]+(/[a-zA-Z0-9._~-]+)*/[0-9]+", value))
            elif key == "NEXT_PUBLIC_DROPBOX_APP_KEY":
                require(re.fullmatch("[a-zA-Z0-9_-]{8,128}", value))
            elif key == "VITE_GA_MEASUREMENT_ID":
                require(re.fullmatch("G-[A-Z0-9]+", value))
        values[key] = value
    result = dict(settings=settings, public=values)
    if clerk_verified:
        result["clerkRuntimeVerified"] = True
    return base64.b64encode(json.dumps(result).encode()).decode()


def package_id():
    ident = api.required("PACKAGE_ID")
    require(re.fullmatch("[1-9][0-9]{0,19}", ident))
    return ident


def metadata(cfg, sha):
    ident = package_id()
    data = api.request("GET", api.GITHUB + "/repos/" + cfg["repository"] + "/actions/artifacts/" + ident,
                       api.required("GH_TOKEN"))
    run = data["workflow_run"]
    rid = api.required("GITHUB_RUN_ID")
    require(data["id"] == int(ident) and data["name"] == f"prebuilt-{rid}-1.tgz" and data["expired"] is False
            and 0 < data["size_in_bytes"] <= MAX_BYTES and run["id"] == int(rid)
            and run["head_sha"] == sha and run["head_branch"] == "main"
            and run["repository_id"] == run["head_repository_id"] == cfg["githubRepositoryId"]
            and re.fullmatch("sha256:[0-9a-f]{64}", data["digest"]))
    return data


def unpack(archive, build):
    # No extractall, devices, hard links, absolute paths or writes through links.
    # Materialize relative symlinks last and require every chain to stay inside output.
    links = {}
    seen = set()
    size = 0
    with tarfile.open(archive, "r|gz") as source:
        for entry in source:
            name = PurePosixPath(entry.name)
            if entry.isdir() and entry.name in (".", "./"):
                continue
            require(name.parts and not name.is_absolute() and ".." not in name.parts and name not in seen
                    and "\\" not in entry.name and len(entry.name) <= 1024 and len(seen) < 120000)
            seen.add(name)
            dest = build / name
            if entry.isdir():
                dest.mkdir(parents=True, exist_ok=True)
            elif entry.issym():
                require(not os.path.isabs(entry.linkname))
                links[dest] = entry.linkname
            else:
                require(entry.isreg() and not entry.issparse() and entry.size >= 0)
                size += entry.size
                require(size <= 2 * 1024**3)
                dest.parent.mkdir(parents=True, exist_ok=True)
                with dest.open("xb") as target:
                    shutil.copyfileobj(source.extractfile(entry), target)
                dest.chmod(0o755 if entry.mode & stat.S_IXUSR else 0o644)
    for path in links:
        require(not any(parent in links for parent in path.parents))
        path.parent.mkdir(parents=True, exist_ok=True)
    for path, target in links.items():
        path.symlink_to(target)
    for path in links:
        require(path.resolve(strict=True).is_relative_to(build.resolve()))
    config = build / "config.json"
    require(config.is_file() and config.stat().st_size <= 16 * 1024**2 and json.loads(config.read_text())["version"] == 3)
    require(any((build / part).is_dir() for part in ("static", "functions")))


def assemble(cfg, policy, sha, root):
    row = metadata(cfg, sha)
    path = Path(api.required("RUNNER_TEMP")) / "incoming" / row["name"]
    require(not path.is_symlink() and path.stat().st_size == row["size_in_bytes"])
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    require(row["digest"] == "sha256:" + digest)
    app = root / policy["root"]
    vercel = app / ".vercel"
    build = vercel / "output"
    build.mkdir(parents=True)
    unpack(path, build)
    if policy.get("layout") == "scummweb":
        runtime = build / "static/runtime-storage.json"
        require(runtime.stat().st_size <= 16 * 1024**2)
        value = json.loads(runtime.read_bytes())["manifestSha256"]
        require(re.fullmatch("[a-f0-9]{64}", value))
        os.environ["RUNTIME_MANIFEST"] = value
    project = cfg["vercelProjectId"]
    name = cfg["vercelProjectName"]
    (vercel / "project.json").write_text(json.dumps(dict(orgId=fleet.TEAM, projectId=project, projectName=name)))
    if app != root:
        link = dict(orgId=fleet.TEAM, id=project, name=name, directory=policy["root"])
        (root / ".vercel").mkdir()
        (root / ".vercel/repo.json").write_text(json.dumps(dict(remoteName="origin", projects=[link])))
    return digest


def manifest(policy):
    digest = os.getenv("PUBLIC_MANIFEST", "")
    require(bool(digest) == policy["assets"] or policy.get("layout") == "scummweb")
    if digest:
        require(re.fullmatch("[0-9a-f]{64}", digest))
    return digest


def receipt(sha, digest, policy):
    tags = dict(prebuiltCommit=sha, prebuiltRun=api.required("GITHUB_RUN_ID"), prebuiltAttempt="1", packageDigest=digest)
    if manifest(policy):
        tags["publicManifest"] = manifest(policy)
    name = policy.get("layout")
    if name:
        tags.update(prebuiltRunAttempt="1")
        tags[name + "BuildCommit"] = sha
        tags[name + "BuildRun"] = tags["prebuiltRun"]
        if manifest(policy):
            tags[name + "PublicManifest"] = manifest(policy)
        if name == "scummweb":
            runtime = api.required("RUNTIME_MANIFEST")
            require(re.fullmatch("[a-f0-9]{64}", runtime))
            tags[name + "RuntimeManifest"] = runtime
        if name == "yomiru":
            tags.update(yomiruReleaseCommit=sha, yomiruReleaseVersion=sha[:12], yomiruBuildMode="prebuilt")
    return tags


def upload_failure(result):
    # Provider messages can contain account names, paths and other private data.
    raw = (result.stdout + result.stderr).lower()
    categories = {
        "deployment quota": (b"rate_limit", b"rate limit", b"quota", b"too many requests", b"exceeded_limit"),
        "function limit": (b"too many functions", b"function count", b"functions per deployment"),
        "upload size": (b"too large", b"size limit", b"payload_too_large", b"max_file_size"),
        "deployment metadata": (b"invalid_meta", b"metadata", b"meta limit", b"meta should"),
        "account policy": (b"git author", b"team member", b"not a member", b"permission denied"),
        "upload file": (b"enoent", b"eisdir", b"eloop", b"symlink", b"no such file"),
        "project configuration": (b"project_settings", b"invalid_config", b"vercel.json", b"project not found"),
        "function configuration": (b"runtime", b"lambda", b"function", b"vc-config"),
        "route configuration": (b"invalid_route", b"routes", b"routing"),
        "upload validation": (b"bad_request", b"validation", b"invalid_request", b"invalid request"),
        "upload service": (b"internal_server_error", b"service unavailable", b"deployment failed"),
    }
    for reason, markers in categories.items():
        if any(marker in raw for marker in markers):
            return reason
    return classify(result)


def confirm_submission(cfg, response, expected):
    require(response["status"] == "ok" and cfg["repository"] == "tsilva/scummweb")
    deployment = api.deployment_id(response["deployment"]["id"])
    url = response["deployment"]["url"]
    require(re.fullmatch(r"https://scummweb-[a-z0-9-]+-tsilvas-projects[.]vercel[.]app", url))
    deadline = time.monotonic() + 360
    while True:
        row = api.vercel_request(cfg, "GET", "/v13/deployments/" + deployment)
        require(row["id"] == deployment and row["projectId"] == cfg["vercelProjectId"]
                and row["target"] == "production" and row["url"] == url.removeprefix("https://")
                and all(row["meta"].get(k) == v for k, v in expected.items()))
        if row["readyState"] == "READY":
            return deployment
        require(row["readyState"] in ("QUEUED", "INITIALIZING", "BUILDING", "PENDING")
                and time.monotonic() < deadline)
        time.sleep(5)


def stage(cfg, policy, root, sha, digest, sizes=None, live=None):
    args = [api.required("RUNNER_TEMP") + "/vercel-cli/node_modules/.bin/vercel",
            "deploy", "--prebuilt", "--prod", "--skip-domain", "--archive=tgz", "--yes", "--non-interactive"]
    tags = receipt(sha, digest, policy)
    scummweb = cfg["repository"] == "tsilva/scummweb"
    if scummweb:
        require(policy.get("layout") == "scummweb" and cfg["githubRepositoryId"] == 1194484994)
        args[0] = api.required("RUNNER_TEMP") + "/verified-vercel-cli/node_modules/.bin/vercel"
        args.insert(5, "--no-wait")
    args.extend(deployment_sizes.arguments(sizes, live))
    for key, value in dict(tags, githubCommitSha=sha).items():
        args += ["--meta", key + "=" + value]
    env = dict(PATH=os.environ["PATH"], CI="true", VERCEL_TELEMETRY_DISABLED="1", VERCEL_TOKEN=api.required("VERCEL_TOKEN"))
    if policy["root"] == ".":
        env.update(VERCEL_ORG_ID=fleet.TEAM, VERCEL_PROJECT_ID=cfg["vercelProjectId"])
    with tempfile.TemporaryDirectory() as home:
        require(not Path(home).resolve().is_relative_to(root.resolve()))
        result = subprocess.run(args, cwd=root, env=dict(env, HOME=home), capture_output=True, timeout=600)
    if result.returncode:
        raise ClientFailure(upload_failure(result) if scummweb else classify(result))
    if scummweb:
        try:
            return confirm_submission(cfg, json.loads(result.stdout), tags)
        except Exception:
            raise ClientFailure("submission receipt") from None
    response = json.loads(result.stdout)
    require(response["status"] == "ok")
    return api.deployment_id(response["deployment"]["id"])


def check_scummbench_preview(host):
    """Probe only the exact Vercel deployment, anonymously and without following redirects."""
    require(re.fullmatch(r"scummbench-[a-z0-9-]+-tsilvas-projects[.]vercel[.]app", host))
    connection = HTTPSConnection(host, timeout=15)
    try:
        connection.request("GET", "/")
        response = connection.getresponse()
        location = urlsplit(response.getheader("Location", ""))
        require(response.status == 302 and location.scheme == "https" and location.netloc == "vercel.com"
                and location.path == "/sso-api" and not location.fragment
                and parse_qs(location.query, keep_blank_values=True).get("url") == ["https://" + host + "/"]
                and "no-store" in [v.strip().lower() for v in response.getheader("Cache-Control", "").split(",")])
    finally:
        connection.close()


def verify_stage(cfg, policy, deployment, sha, digest):
    require(re.fullmatch("[a-f0-9]{64}", digest))
    row = api.vercel_request(cfg, "GET", "/v13/deployments/" + api.deployment_id(deployment))
    if policy.get("layout") == "scummweb" and api.required("OPERATION") == "promote":
        os.environ["RUNTIME_MANIFEST"] = row["meta"]["scummwebRuntimeManifest"]
    require(not row.get("aliasError") and row.get("checksConclusion") != "failed")
    require(row["id"] == deployment and row["projectId"] == cfg["vercelProjectId"] and row["prebuilt"] is True
            and row["target"] == "production" and row["readyState"] == "READY" and row["alias"] == []
            and all(row["meta"].get(k) == v for k, v in receipt(sha, digest, policy).items()))
    if cfg["repository"] == "tsilva/scummbench":
        require(cfg["githubRepositoryId"] == 1453828526)
        check_scummbench_preview(row["url"])
    if policy.get("layout"):
        require(cfg["vercelProjectName"] == policy["layout"])
        host = row["url"]
        require(re.fullmatch(re.escape(policy["layout"]) + r"-[a-z0-9-]+-tsilvas-projects[.]vercel[.]app", host))
        # Run only the trusted layout verifier from the same immutable checkout.
        script = Path(__file__).resolve().parents[1] / "r2-prebuilt/verify/verify.sh"
        env = {k: os.environ[k] for k in (
            "PATH", "GITHUB_REF", "GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT",
            "GITHUB_REPOSITORY_ID", "GITHUB_EVENT_NAME", "GITHUB_ACTOR_ID", "GITHUB_TRIGGERING_ACTOR",
            "GITHUB_WORKFLOW_REF", "GITHUB_REPOSITORY", "VERCEL_TOKEN")}
        env.update(DEPLOYMENT_ID=deployment, DEPLOYMENT_URL="https://" + host,
                   PUBLIC_MANIFEST=manifest(policy), RUNTIME_MANIFEST=os.getenv("RUNTIME_MANIFEST", ""))
        subprocess.run(["bash", str(script)], env=env, capture_output=True, check=True, timeout=420)


def verified_hint(cfg, row):
    """An incomplete receipt or unavailable history always means a full handoff."""
    try:
        inputs = json.loads(Path(api.required("GITHUB_EVENT_PATH")).read_text())["inputs"]
        require(inputs.get("full_handoff") in ("false", False))
        meta = row["meta"]
        prior, run_id = meta["yomiruReleaseCommit"], meta["prebuiltRun"]
        require(row["prebuilt"] is True and re.fullmatch("[a-f0-9]{40}", prior)
                and meta["prebuiltCommit"] == meta["yomiruBuildCommit"] == prior
                and meta["yomiruReleaseVersion"] == prior[:12] and meta["yomiruBuildMode"] == "prebuilt"
                and meta["prebuiltRunAttempt"] == meta["prebuiltAttempt"] == "1"
                and meta["yomiruBuildRun"] == run_id and re.fullmatch("[1-9][0-9]{0,17}", run_id)
                and re.fullmatch("[a-f0-9]{64}", meta["yomiruPublicManifest"]))
        pin = api.required("SHARED_DELIVERY_REVISION")
        workflow = "tsilva/.github/.github/workflows/broker-r2.yml@"
        run = api.request("GET", api.GITHUB + "/repos/" + cfg["repository"] + "/actions/runs/" + run_id,
                          api.required("GH_TOKEN"))
        require(run["repository"]["id"] == run["head_repository"]["id"] == cfg["githubRepositoryId"]
                and run["id"] == int(run_id) and run["run_attempt"] == 1
                and run["actor"]["id"] == run["triggering_actor"]["id"] == 26742
                and run["head_branch"] == "main" and run["head_sha"] == prior and run["path"] == CALLER
                and run["event"] == "workflow_dispatch" and run["conclusion"] == "success")
        stages = [item for item in run["referenced_workflows"] if item["path"].startswith(workflow)]
        require(len(stages) == 1 and stages[0]["path"] == workflow + pin and stages[0]["sha"] == pin)
        return prior
    except Exception:
        return None


def inspect_live(cfg, previous, sha):
    require(cfg["repository"] == "tsilva/yomiru")
    row = api.vercel_request(cfg, "GET", "/v13/deployments/" + previous)
    meta = row["meta"]
    require(row["id"] == previous and row["projectId"] == cfg["vercelProjectId"]
            and not row.get("aliasError") and row["readyState"] == "READY" and row["target"] == "production")
    output("previous", previous)
    if meta.get("yomiruReleaseCommit") != sha:
        hint = verified_hint(cfg, row)
        if hint:
            output("hint", hint)
        output("already", "false")
        return
    require(row["prebuilt"] is True and meta["yomiruBuildMode"] == "prebuilt"
            and meta["yomiruReleaseVersion"] == sha[:12] and meta["prebuiltCommit"] == sha
            and re.fullmatch("[1-9][0-9]{0,17}", meta["prebuiltRun"])
            and re.fullmatch("[1-9][0-9]{0,2}", meta["prebuiltRunAttempt"])
            and re.fullmatch("[a-f0-9]{64}", meta["yomiruPublicManifest"]))
    output("version", "gha-" + meta["prebuiltRun"] + "-" + meta["prebuiltRunAttempt"])
    output("manifest", meta["yomiruPublicManifest"])
    output("already", "true")


def main():
    step = "caller and exact CI"
    try:
        operation = api.required("OPERATION")
        if operation == "inventory":
            step = "read-only retention inventory"
            scan_retained()
            return
        cfg, policy, sha, pin = authorize(operation)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            if operation == "stage":
                step = "artifact integrity"
                digest = assemble(cfg, policy, sha, root)
                sizes = deployment_sizes.collect(root / policy["root"] / ".vercel/output")
            step = "OIDC login"
            access = fleet.login(cfg, sha, pin, WORKFLOW, CALLER)
            step = "registered binding"
            os.environ["VERCEL_TOKEN"] = fleet.read(cfg, access)
            step = "live project"
            # A new project has no live alias. This registration permits
            # settings sync only, with the exact disconnected project checked.
            if (cfg["githubRepositoryId"] == 1514899483 and cfg["repository"] == "tsilva/onlyfans"
                    and operation == "sync" and policy["operations"] == ["sync"]):
                api.verify_vercel(cfg)
                synchronize(cfg, policy)
                return
            live = fleet.live_deployment(cfg)
            previous = live["id"]
            if operation == "inspect":
                step = "live release provenance"
                inspect_live(cfg, previous, sha)
            elif operation == "sync":
                step = "runtime synchronization"
                synchronize(cfg, policy)
            elif operation == "settings":
                step = "public build settings"
                output("settings", public_settings(cfg, policy))
                output("previous", previous)
            elif operation == "stage":
                require(previous == api.required("PREVIOUS"))
                step = "staging"
                api.context(cfg)
                deployment = stage(cfg, policy, root, sha, digest, sizes, live)
                step = "staging receipt"
                verify_stage(cfg, policy, deployment, sha, digest)
                require(fleet.destination(cfg) == previous)
                output("deployment", deployment)
                output("digest", digest)
                print(f"Verified staged prebuilt deployment {deployment} for {sha}.")
            elif operation == "promote":
                require(previous == api.required("PREVIOUS"))
                step = "promotion receipt"
                deployment = api.required("SENTRY_STAGED_DEPLOYMENT")
                verify_stage(cfg, policy, deployment, sha, api.required("PACKAGE_DIGEST"))
                if manifest(policy):
                    os.environ["NEXT_MANIFEST"] = manifest(policy)
                step = "promotion and alias check"
                if cfg["repository"] == "tsilva/demolab":
                    sentry_promote.promote(cfg)
                else:
                    sentry_promote.promote()
                require(fleet.destination(cfg) == deployment)
            else:
                raise ValueError()
    except ClientFailure as failure:
        sys.exit("Broker stopped at " + str(failure) + ".")
    except Exception:
        sys.exit("Broker stopped at " + step + ".")
    finally:
        os.environ.pop("VERCEL_TOKEN", None)


if __name__ == "__main__":
    main()
