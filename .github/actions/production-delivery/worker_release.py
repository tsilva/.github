"""Publish a registered, reviewed module. No application checkout or caller-supplied configuration."""
import hashlib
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

ROOT = Path(__file__).parent
WORKERS = json.loads((ROOT / "workers.json").read_text())
GRANTS = json.loads((ROOT / "worker-grants.json").read_text())
UUID = r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"
WORKFLOW = "worker-release.yml"
ACCESS = json.loads((ROOT / "worker-access.json").read_text())


def digest(data):
    return hashlib.sha256(data).hexdigest()


def caller(name, pin):
    row = WORKERS[name]
    require(re.fullmatch("[a-z0-9-]+", name) and "sha256" in row)
    require(pin == "PIN" or re.fullmatch("[0-9a-f]{40}", pin))
    return ((ROOT / "worker-caller.yml.template").read_text()
            .replace("WORKER_NAME", name).replace("OWNER_REPO", row["repository"])
            .replace("REPO_NUMBER", str(row["githubRepositoryId"])).replace("HUB_PIN", pin))


def authorize(name):
    row = WORKERS[name]
    require(api.required("GITHUB_EVENT_NAME") == "workflow_dispatch"
            and api.required("GITHUB_ACTOR_ID") == api.required("GITHUB_REPOSITORY_OWNER_ID") == "26742"
            and api.required("GITHUB_TRIGGERING_ACTOR") == "tsilva"
            and api.required("GITHUB_REPOSITORY") == row["repository"]
            and api.required("GITHUB_REPOSITORY_ID") == str(row["githubRepositoryId"])
            and api.required("BUILD_REVISION") == api.required("SHARED_DELIVERY_REVISION"))
    path = ".github/workflows/release-" + name + ".yml"
    sha, pin = fleet.revision(row, path, digest(caller(name, "PIN").encode()))
    return dict(row, name=name, sha=sha, pin=pin, caller=path)


def artifact(cfg):
    ident = api.required("PACKAGE_ID")
    require(re.fullmatch("[1-9][0-9]{0,19}", ident))
    item = api.request("GET", api.GITHUB + "/repos/" + cfg["repository"] + "/actions/artifacts/" + ident,
                       api.required("GH_TOKEN"))
    run = item["workflow_run"]
    filename = cfg["name"] + ".mjs"
    require(item["id"] == int(ident) and item["name"] == filename and item["expired"] is False
            and 0 < item["size_in_bytes"] <= 2 * 1024 * 1024
            and item["digest"] == "sha256:" + cfg["sha256"]
            and run["id"] == int(api.required("GITHUB_RUN_ID")) and run["head_sha"] == cfg["sha"]
            and run["head_branch"] == "main" and run["repository_id"] == run["head_repository_id"]
            == cfg["githubRepositoryId"])
    return item


def read_module(cfg):
    item = artifact(cfg)
    filename = item["name"]
    directory = Path(api.required("RUNNER_TEMP")) / "worker-transfer"
    path, = directory.iterdir()
    require(path.name == filename and path.resolve() == path and path.is_file()
            and path.stat().st_nlink == 1 and path.stat().st_size == item["size_in_bytes"])
    module = path.read_bytes()
    require(digest(module) == cfg["sha256"])
    return module


def secret_key(name):
    require(name in WORKERS)
    return key_name(name)


def key_name(name):
    require(re.fullmatch("[a-z0-9-]{1,63}", name))
    return "CF_WORKER_" + name.upper().replace("-", "_") + "_TOKEN"


def enrollment(cfg):
    # No automatic grants. A binding change needs independent setup and review.
    name = cfg["name"]
    row = WORKERS[name]
    require(all(cfg.get(k) == row[k] for k in ("repository", "githubRepositoryId", "adapter")))
    require(set(ACCESS) == {"vault", "identity", "account"})
    require(set(GRANTS) <= set(WORKERS))
    grant = GRANTS[name]
    require(set(grant) == {"subject", "bucket", "date", "flags", "previous", "key"})
    require(grant["key"] == secret_key(name))
    require(sum(other["key"] == grant["key"] for other in GRANTS.values()) == 1)
    grant = dict(grant, **ACCESS)
    require(all(re.fullmatch(UUID, grant[k]) for k in ("vault", "identity", "previous")))
    repo = cfg["repository"]
    rid = str(cfg["githubRepositoryId"])
    require(re.fullmatch("[a-f0-9]{32}", grant["account"]))
    require(grant["subject"] in {"repo:" + repo, "repo:tsilva@26742/" + repo.split("/")[1] + "@" + rid})
    require(grant["identity"] != fleet.IDENTITY and
            all(row["vault"] != grant["vault"] for row in fleet.REGISTRY.values()))
    require(re.fullmatch(r"20\d\d-\d\d-\d\d", grant["date"]) and isinstance(grant["flags"], list)
            and all(re.fullmatch("[a-z0-9_]+", v) for v in grant["flags"]))
    if cfg["adapter"] in ("monitor", "observer", "homepage"):
        require(grant["bucket"] is None)
    else:
        require(re.fullmatch("[a-z0-9-]{3,63}", grant["bucket"]))
        require(sum(other["bucket"] == grant["bucket"] for other in GRANTS.values()) == 1)
    return grant


def credential(cfg, grant):
    # Resolve the secret exclusively from the reviewed checkout. No caller path or identifier.
    require(grant == enrollment(cfg))
    return _read_key(cfg, grant, WORKFLOW)


def _read_key(cfg, grant, workflow):
    key = key_name(cfg["name"])
    require(key == grant["key"] and all(grant[k] == ACCESS[k] for k in ACCESS))
    from urllib.parse import urlsplit
    url = api.required("ACTIONS_ID_TOKEN_REQUEST_URL")
    host = urlsplit(url)
    require(host.scheme == "https" and host.hostname.endswith(".actions.githubusercontent.com"))
    jwt = api.request("GET", url + ("&" if host.query else "?") + urlencode({"audience": api.INFISICAL}),
                      api.required("ACTIONS_ID_TOKEN_REQUEST_TOKEN"))["value"]
    fleet.claims(dict(cfg, subject=grant["subject"]), jwt, cfg["sha"], cfg["pin"], workflow, cfg["caller"])
    access = api.request("POST", api.INFISICAL + "/api/v1/auth/oidc-auth/login",
                         payload={"identityId": grant["identity"], "jwt": jwt})["accessToken"]
    query = urlencode(dict(projectId=grant["vault"], environment="prod", secretPath="/", type="shared",
                           includeImports="false", expandSecretReferences="false", viewSecretValue="true"))
    item = api.request("GET", SECRETS + "/" + key + "?" + query, access)["secret"]
    require(item["workspace"] == grant["vault"] and item["environment"] == "prod" and item["type"] == "shared"
            and item["secretPath"] == "/" and item["secretKey"] == key and re.fullmatch("[!-~]{1,4096}", item["secretValue"]))
    return item["secretValue"]


def bindings(cfg, grant):
    if not grant["bucket"]:
        return []
    result = [dict(name="SITE_ASSETS", type="r2_bucket", bucket_name=grant["bucket"])]
    if cfg["adapter"] == "nesvibes":
        result.append(dict(name="REVISION", type="plain_text", text=cfg["revision"]))
    return result


class Versions:
    def __init__(self, cfg, grant, token):
        self.base = api.CLOUDFLARE + "/accounts/" + grant["account"] + "/workers/scripts/" + cfg["name"]
        self.token, self.cfg, self.grant = token, cfg, grant

    def request(self, path, payload=None):
        data = api.request("GET" if payload is None else "POST", self.base + path, self.token, payload)
        require(data["success"] is True)
        return data["result"]

    def active(self):
        assignment, = self.request("/deployments")["deployments"][0]["versions"]
        require(assignment["percentage"] == 100 and re.fullmatch(UUID, assignment["version_id"]))
        return assignment["version_id"]

    def verify(self, version, annotations=None):
        require(re.fullmatch(UUID, version))
        record = self.request("/versions/" + version)
        require(record["id"] == version)
        resources = record["resources"]
        runtime = resources["script_runtime"]
        require(runtime["compatibility_date"] == self.grant["date"]
                and sorted(runtime.get("compatibility_flags", [])) == sorted(self.grant["flags"])
                and not runtime.get("migration_tag"))
        actual = {b["name"]: b for b in resources["bindings"]}
        expected = bindings(self.cfg, self.grant)
        # One reviewed transition. Only the recorded rollback can carry the old pin.
        if self.cfg["name"] == "nesvibes-site-asset-publisher" and version == "fabe6554-624d-4a61-b486-48cd07750797":
            require(version == self.grant["previous"] and not annotations)
            require(self.cfg["revision"] == "5f2a5338a36d1bbe3b7f60af10b939336aa99f0d")
            expected[1]["text"] = "49a12c42579682db8ed2978388d6a6cb8c3405f5"
        require(len(expected) == len(actual) == len(resources["bindings"]))
        for binding in expected:
            require(all(actual[binding["name"]].get(k) == v for k, v in binding.items()))
        if annotations:
            require(all(record["annotations"].get(k) == v for k, v in annotations.items()))

    def stage(self, module, annotations):
        meta = dict(main_module="index.js", compatibility_date=self.grant["date"],
                    compatibility_flags=self.grant["flags"], bindings=bindings(self.cfg, self.grant),
                    annotations=annotations)
        return self.upload(meta, {"index.js": module})

    def upload(self, meta, modules):
        boundary = secrets.token_hex(32)
        part = ("--" + boundary + "\r\nContent-Disposition: form-data; name=").encode()
        data = part + b'"metadata"\r\nContent-Type: application/json\r\n\r\n' + json.dumps(meta).encode() + b"\r\n"
        for name, module in modules.items():
            require(re.fullmatch(r"[a-z0-9-]+[.]m?js", name) and boundary.encode() not in module)
            data += part + f'"{name}"; filename="{name}"\r\n'.encode()
            data += b"Content-Type: application/javascript+module\r\n\r\n" + module + b"\r\n"
        data += ("--" + boundary + "--\r\n").encode()
        req = urllib.request.Request(self.base + "/versions", data=data, method="POST",
                                     headers={"Authorization": "Bearer " + self.token,
                                              "Content-Type": "multipart/form-data; boundary=" + boundary})
        with urllib.request.build_opener(api.NoRedirect()).open(req, timeout=60) as response:
            result = json.load(response)
        require(result["success"] is True)
        return result["result"]["id"]

    def promote(self, version):
        self.request("/deployments", dict(strategy="percentage", versions=[dict(version_id=version, percentage=100)]))


def health(cfg):
    host = "https://" + cfg["name"] + ".eng-tiago-silva.workers.dev"
    adapter = cfg["adapter"]
    # Identify this client consistently with the other production delivery probes.
    headers = {"User-Agent": "production-delivery"}
    opener = urllib.request.build_opener(api.NoRedirect())
    if adapter == "homepage":
        for path, marker in [("/", "public-results-v1"), ("/replays.html", "public-replays-v1")]:
            req = urllib.request.Request("https://scummbench.tsilva.eu" + path, headers=headers)
            with opener.open(req, timeout=15) as r:
                require(r.status == 200 and r.headers.get("X-ScummBench-Page") == marker
                        and r.headers.get("X-ScummBench-Cache") in ("MISS", "HIT"))
        return
    path = {"monitor": "/observe", "observer": "/before/" + "0"*64 + "/" + "0"*36}.get(adapter, "/verify")
    method = "POST"
    if adapter == "nesvibes":
        path, method = "/site-assets/" + "0"*64 + "/roms/licensed/nes/catalog.json", "GET"
    try:
        req = urllib.request.Request(host + path, method=method, headers=headers)
        with opener.open(req, timeout=15):
            raise ValueError("Unexpected public success")
    except urllib.error.HTTPError as error:
        require(error.code == (405 if method == "GET" else 401)
                and error.headers.get("Cache-Control") == "no-store" and not error.headers.get("cf-mitigated"))


def publish(cfg, grant, module, cf):
    require(digest(module) == cfg["sha256"])
    previous = cf.active()
    require(previous == grant["previous"])
    cf.verify(previous)
    annotations = {"workers/tag": cfg["sha"][:12], "workers/message": cfg["sha"] + " sha256:" + cfg["sha256"]}
    require(authorize(cfg["name"]) == cfg)
    version = cf.stage(module, annotations)
    require(version != previous)
    # The uploaded version may not be visible on the first read. Do not retry
    # the write, verification mismatches, or reads of the active deployment.
    for delay in (1, 2, 4, None):
        try:
            cf.verify(version, annotations)
            break
        except api.ProviderHTTPError as error:
            if error.status != 404 or delay is None:
                raise
            time.sleep(delay)
    require(authorize(cfg["name"]) == cfg and cf.active() == previous)
    cf.verify(previous)
    evidence = dict(worker=cfg["name"], repository=cfg["repository"], commit=cfg["sha"], hub=cfg["pin"],
                    sha256=cfg["sha256"], run=api.required("GITHUB_RUN_ID"), attempt=1,
                    artifact=api.required("PACKAGE_ID"), version=version, rollback=previous)
    print("Verified candidate", json.dumps(evidence), flush=True)
    cf.promote(version)
    for delay in (0, 2, 4, 8):
        time.sleep(delay)
        current = cf.active()
        if current == version:
            break
        require(current == previous)
    require(current == version)
    cf.verify(version, annotations)
    health(cfg)
    require(cf.active() == version)
    print("Verified release", json.dumps(evidence))
    with open(api.required("GITHUB_STEP_SUMMARY"), "a") as out:
        out.write("### Verified Worker release\n\n```json\n" + json.dumps(evidence, indent=2) + "\n```\n")


def main(mode="publish"):
    if len(sys.argv) == 4 and sys.argv[1] == "caller":
        print(caller(*sys.argv[2:]), end="")
        return
    require(len(sys.argv) == 1 and mode in ("check", "publish"))
    cfg = authorize(api.required("WORKER_NAME"))
    grant = enrollment(cfg)
    if mode == "check":
        artifact(cfg)
        health(cfg)
        return
    data = read_module(cfg)
    promote = api.required("PROMOTE")
    require(promote in ("true", "false"))
    cf = Versions(cfg, grant, credential(cfg, grant))
    if promote == "false":
        previous = cf.active()
        require(previous == grant["previous"])
        cf.verify(previous)
        health(cfg)
        require(cf.active() == previous and authorize(cfg["name"]) == cfg)
        print("Read-only verification passed", cfg["name"], cfg["sha"], previous, digest(data))
        return
    publish(cfg, grant, data, cf)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Worker delivery incomplete. Inspect the active version and retained rollback before retrying.")
