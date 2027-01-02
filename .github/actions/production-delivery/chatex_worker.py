"""Chatex-only transfer, prebuilt module publication and runtime synchronization."""

import base64
import hashlib
import hmac
import json
from pathlib import Path
import re
import secrets
import sys
import time
from urllib.parse import urlencode
import urllib.request

import production_delivery as api
import vercel_fleet as fleet
from vercel_broker import SECRETS, require

REPO = "tsilva/chatex"
RID = 1399606887
TOKEN = "CLOUDFLARE_API_TOKEN"
RUNTIME = "OPENAI_API_KEY"
VAULT = "d8ebefd0-0703-483f-bae3-10f3caf573a7"
SOURCE = "b36d2fc6-cc3e-47f6-9264-857b204a97e9"
SCOPE = dict(projectId=VAULT, environment="prod", secretPath="/")
TRANSFER = ".github/workflows/chatex-worker-import.yml"
TRANSFER_HASH = "4eb63b827cc764cdb79e37f2a5d99096fdfa206c3c9d2c22790864a60584e311"
CALLER = ".github/workflows/production-delivery.yml"
# Retired caller. Never authorize a legacy upload with the new website hash.
RELEASE_HASH = "a221364c618cb8e1e09ec5bbce47a7c9a4750eb57c53b8c3b4a12d7bcb379a55"
WORKER = json.loads(Path(__file__).with_name("chatex-worker.json").read_text())
URL = api.CLOUDFLARE + "/accounts/" + WORKER["account_id"] + "/workers/scripts/chatex-rooms"
MAX_BYTES = 2 * 1024 * 1024


def authorize(mode):
    require(mode in ("import", "check", "deploy", "sync"))
    require(api.required("GITHUB_REPOSITORY_ID") == str(RID) and api.required("GITHUB_REPOSITORY") == REPO)
    cfg = fleet.registered()
    app = api.configuration()
    require(cfg["repository"] == app["repository"] == REPO
            and cfg["githubRepositoryId"] == app["githubRepositoryId"] == RID
            and cfg["vercelProjectId"] == app["vercelProjectId"]
            and app["destination"] == "cloudflare-worker" and app["workerName"] == WORKER["name"] == "chatex-rooms"
            and app["cloudflareAccountId"] == WORKER["account_id"]
            and app["healthUrl"] == "https://chatex-rooms.eng-tiago-silva.workers.dev/health"
            and app["secretNames"] == [RUNTIME] and app["infisicalProjectId"] == SOURCE
            and VAULT not in (SOURCE, cfg["vault"]))
    event = api.required("GITHUB_EVENT_NAME")
    if event == "workflow_dispatch":
        require(api.required("GITHUB_ACTOR_ID") == "26742" and api.required("GITHUB_TRIGGERING_ACTOR") == "tsilva")
    if mode == "import":
        require(event == "workflow_dispatch")
        sha, pin = fleet.revision(cfg, TRANSFER, TRANSFER_HASH)
    else:
        require(event in ("workflow_dispatch", "workflow_run"))
        if event == "workflow_dispatch":
            inputs = json.loads(Path(api.required("GITHUB_EVENT_PATH")).read_text())["inputs"]
            require(inputs == {"stage_prebuilt": "false"})
        sha, pin = fleet.revision(cfg, CALLER, RELEASE_HASH)
        require(api.context(cfg) == sha)
    body = api.request("GET", api.GITHUB + "/repos/" + REPO + "/contents/worker/wrangler.jsonc?ref=" + sha,
                       api.required("GH_TOKEN"))
    require(body["type"] == "file" and body["encoding"] == "base64"
            and json.loads(base64.b64decode(body["content"])) == WORKER)
    return cfg, app, sha, pin


def read(access, name):
    require(name in (TOKEN, RUNTIME))
    scope = SCOPE if name == TOKEN else dict(SCOPE, projectId=SOURCE)
    query = urlencode(dict(scope, type="shared", includeImports="false", expandSecretReferences="false",
                           viewSecretValue="true"))
    row = api.request("GET", SECRETS + "/" + name + "?" + query, access)["secret"]
    require(row["workspace"] == scope["projectId"] and row["environment"] == "prod"
            and row["type"] == "shared" and row["secretKey"] == name
            and re.fullmatch("[!-~]{1,4096}", row["secretValue"]))
    return row["secretValue"]


def transfer(cfg, sha, pin, value):
    access = fleet.login(cfg, sha, pin, "chatex-worker-import.yml", TRANSFER)
    query = urlencode(dict(SCOPE, recursive="true", includeImports="false", viewSecretValue="false",
                           expandSecretReferences="false"))
    require(api.request("GET", SECRETS + "?" + query, access)["secrets"] == [])
    require(fleet.revision(cfg, TRANSFER, TRANSFER_HASH) == (sha, pin))
    item = dict(secretKey=TOKEN, secretValue=value, skipMultilineEncoding=True)
    api.request("POST", SECRETS + "/batch", access, dict(SCOPE, secrets=[item]), read_json=False)
    require(hmac.compare_digest(read(access, TOKEN), value))


def artifact(sha, verify_bytes=True):
    ident, digest = api.required("PACKAGE_ID"), api.required("PACKAGE_DIGEST")
    require(re.fullmatch("[1-9][0-9]{0,19}", ident) and re.fullmatch("[a-f0-9]{64}", digest))
    row = api.request("GET", api.GITHUB + "/repos/" + REPO + "/actions/artifacts/" + ident,
                      api.required("GH_TOKEN"))
    run = row["workflow_run"]
    rid = api.required("GITHUB_RUN_ID")
    name = f"chatex-{rid}-1.js"
    require(row["id"] == int(ident) and row["name"] == name and row["expired"] is False
            and run["id"] == int(rid) and run["head_sha"] == sha and run["head_branch"] == "main"
            and run["repository_id"] == run["head_repository_id"] == RID
            and row["digest"] == "sha256:" + digest and 0 < row["size_in_bytes"] <= MAX_BYTES)
    if verify_bytes:
        root = Path(api.required("RUNNER_TEMP")) / "worker-transfer"
        path, = root.iterdir()
        require(path.name == name and path.resolve() == path and path.is_file()
                and path.stat().st_nlink == 1 and path.stat().st_size == row["size_in_bytes"])
        data = path.read_bytes()
        require(hashlib.sha256(data).hexdigest() == digest)
        return data


def cloud(token, suffix, payload=None):
    if payload is not None:
        require(suffix == "/secrets" and payload["name"] == RUNTIME and payload["type"] == "secret_text")
    result = api.request("GET" if payload is None else "PUT", URL + suffix, token, payload)
    require(result["success"] is True)
    return result["result"]


def bindings():
    objects = [dict(type="durable_object_namespace", **b) for b in WORKER["durable_objects"]["bindings"]]
    limits = [dict(type="ratelimit", **b) for b in WORKER["ratelimits"]]
    return objects + limits


def version(token, uid):
    require(re.fullmatch("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", uid))
    info = cloud(token, "/versions/" + uid)
    require(info["id"] == uid)
    resources = info["resources"]
    runtime = resources["script_runtime"]
    require(runtime["migration_tag"] == "v1" and runtime["compatibility_date"] == WORKER["compatibility_date"]
            and runtime["compatibility_flags"] == WORKER["compatibility_flags"])
    expected = bindings() + [dict(name=k, text=v, type="plain_text") for k, v in WORKER["vars"].items()]
    expected.append(dict(name=RUNTIME, type="secret_text"))
    actual = {b["name"]: b for b in resources["bindings"]}
    require(len(actual) == len(resources["bindings"]) == len(expected))
    for b in expected:
        require(all(actual[b["name"]].get(k) == v for k, v in b.items()))
    namespaces = [actual[k]["namespace_id"] for k in ("ROOMS", "USAGE")]
    require(all(namespaces) and len(set(namespaces)) == 2)
    return namespaces


def active(token):
    release = cloud(token, "/deployments")["deployments"][0]
    entry, = release["versions"]
    require(entry["percentage"] == 100)
    return entry["version_id"]


def check_secret(token):
    item, = cloud(token, "/secrets")
    require(item["name"] == RUNTIME and item["type"] == "secret_text")


def upload(token, module):
    # The untrusted module is opaque. No caller-supplied metadata or migration commands.
    boundary = secrets.token_hex(32)
    require(boundary.encode() not in module)
    meta = dict(main_module="index.js", compatibility_date=WORKER["compatibility_date"],
                compatibility_flags=WORKER["compatibility_flags"], bindings=bindings(),
                keep_bindings=["plain_text", "json", "secret_text", "secret_key"],
                observability=WORKER["observability"])
    opening = ("--" + boundary + "\r\nContent-Disposition: form-data; name=").encode()
    data = (opening + b'"metadata"\r\nContent-Type: application/json\r\n\r\n' + json.dumps(meta).encode()
            + b"\r\n" + opening + b'"index.js"; filename="index.js"\r\nContent-Type: application/javascript+module\r\n\r\n'
            + module + b"\r\n--" + boundary.encode() + b"--\r\n")
    req = urllib.request.Request(URL, data=data, method="PUT",
                                 headers={"Authorization": "Bearer " + token,
                                          "Content-Type": "multipart/form-data; boundary=" + boundary})
    with urllib.request.build_opener(api.NoRedirect()).open(req, timeout=60) as response:
        require(json.load(response)["success"] is True)


def publish(token, app, module, sha):
    before = active(token)
    namespaces = version(token, before)
    check_secret(token)
    require(api.context(app) == sha and active(token) == before)
    upload(token, module)
    for delay in (0, 2, 4, 8):
        time.sleep(delay)
        current = active(token)
        if current != before:
            break
    require(current != before and version(token, current) == namespaces == version(token, before))
    check_secret(token)
    api.verify_worker_health(app)
    with open(api.required("GITHUB_OUTPUT"), "a") as out:
        out.write(f"deployed={current}\nrollback={before}\n")


def synchronize(access, token, app, sha):
    current, previous = api.required("DEPLOYED"), api.required("ROLLBACK")
    require(current != previous and active(token) == current)
    namespaces = version(token, current)
    require(version(token, previous) == namespaces)
    check_secret(token)
    value = read(access, RUNTIME)
    require(api.context(app) == sha and active(token) == current)
    cloud(token, "/secrets", dict(name=RUNTIME, type="secret_text", text=value))
    check_secret(token)
    require(version(token, active(token)) == namespaces == version(token, previous))
    api.verify_worker_health(app)


def main(mode):
    stage = "authorization"
    try:
        cfg, app, sha, pin = authorize(mode)
        if mode == "import":
            stage = "existing Worker access"
            token = api.required(TOKEN)
            require(re.fullmatch("[!-~]{1,4096}", token))
            version(token, active(token))
            check_secret(token)
            stage = "one-time transfer"
            transfer(cfg, sha, pin, token)
            print("Verified the isolated transfer.")
            return
        stage = "artifact verification"
        module = artifact(sha, mode != "check")
        if mode == "check":
            return
        stage = "reader authentication"
        access = fleet.login(cfg, sha, pin, "chatex-worker.yml", CALLER)
        token = read(access, TOKEN)
        if mode == "deploy":
            stage = "Worker publication and rollback checks"
            publish(token, app, module, sha)
        else:
            stage = "runtime synchronization and health"
            synchronize(access, token, app, sha)
        print("Verified the registered Worker operation.")
    except Exception:
        sys.exit("Chatex delivery stopped at " + stage + ".")
