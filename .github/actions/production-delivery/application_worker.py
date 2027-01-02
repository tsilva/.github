"""Owner-dispatched delivery of verified application modules. No user-defined destinations."""
import base64
import json
from pathlib import Path
import re
import sys
import time
import urllib.error
import urllib.request

import chatex_worker as rooms
import worker_release as shared
from worker_release import api, digest, fleet, require

ROOT = Path(__file__).parent
APPS = json.loads((ROOT / "application-workers.json").read_text())
WORKFLOW = "application-worker.yml"
LIMIT = 2 * 1024 * 1024


def caller(name, pin):
    row = APPS[name]
    require(pin == "PIN" or re.fullmatch("[a-f0-9]{40}", pin))
    return ((ROOT / "application-caller.yml.template").read_text()
            .replace("WORKER_NAME", name).replace("OWNER_REPO", row["repository"])
            .replace("REPO_NUMBER", str(row["githubRepositoryId"])).replace("HUB_PIN", pin))


def authorize(name):
    row = APPS[name]
    repo = row["repository"]
    rid = str(row["githubRepositoryId"])
    require(api.required("GITHUB_EVENT_NAME") == "workflow_dispatch"
            and api.required("GITHUB_ACTOR_ID") == api.required("GITHUB_REPOSITORY_OWNER_ID") == "26742"
            and api.required("GITHUB_TRIGGERING_ACTOR") == "tsilva"
            and api.required("GITHUB_REPOSITORY") == repo and api.required("GITHUB_REPOSITORY_ID") == rid
            and api.required("BUILD_REVISION") == api.required("SHARED_DELIVERY_REVISION"))
    require(re.fullmatch("[a-z0-9-]{1,63}", name) and name not in shared.WORKERS
            and row["key"] == shared.key_name(name) and re.fullmatch(shared.UUID, row["previous"]))
    require(row["subject"] in {"repo:" + repo, "repo:tsilva@26742/" + repo.split("/")[1] + "@" + rid})
    require(sum(v["key"] == row["key"] for v in [*APPS.values(), *shared.GRANTS.values()]) == 1)
    require(sum((v["repository"], v["caller"]) == (repo, row["caller"]) for v in APPS.values()) == 1)
    require(set(shared.ACCESS) == {"vault", "identity", "account"})
    require(shared.ACCESS["identity"] != fleet.IDENTITY and
            all(r["vault"] != shared.ACCESS["vault"] for r in fleet.REGISTRY.values()))
    sha, pin = fleet.revision(row, row["caller"], digest(caller(name, "PIN").encode()))
    return dict(row, name=name, sha=sha, pin=pin)


def encode(modules):
    return json.dumps({k: base64.b64encode(v).decode("ascii") for k, v in modules.items()},
                      sort_keys=True, separators=(",", ":")).encode("ascii")


def pack():
    name = api.required("WORKER_NAME")
    directory = Path(api.required("RUNNER_TEMP"))
    modules = {k: (directory / "workers" / name / k).read_bytes() for k in APPS[name]["modules"]}
    body = encode(modules)
    require(len(body) <= LIMIT and all(modules.values()))
    (directory / (name + ".json")).write_bytes(body)


def unpack(cfg, data):
    require(0 < len(data) <= LIMIT)
    obj = json.loads(data)
    require(type(obj) is dict and set(obj) == set(cfg["modules"]))
    modules = {k: base64.b64decode(obj[k], validate=True) for k in cfg["modules"]}
    require(all(modules.values()) and encode(modules) == data)
    return modules


def artifact(cfg):
    ident = api.required("PACKAGE_ID")
    require(re.fullmatch("[1-9][0-9]{0,19}", ident))
    item = api.request("GET", api.GITHUB + "/repos/" + cfg["repository"] + "/actions/artifacts/" + ident,
                       api.required("GH_TOKEN"))
    run = item["workflow_run"]
    require(item["id"] == int(ident) and item["name"] == cfg["name"] + ".json" and item["expired"] is False
            and 0 < item["size_in_bytes"] <= LIMIT and re.fullmatch("sha256:[a-f0-9]{64}", item["digest"])
            and run["id"] == int(api.required("GITHUB_RUN_ID")) and run["head_sha"] == cfg["sha"]
            and run["head_branch"] == "main" and run["repository_id"] == run["head_repository_id"]
            == cfg["githubRepositoryId"])
    return item


def bindings(name):
    def protected(key):
        return dict(name=key, type="secret_text")
    if name == "chatex-rooms":
        values = [dict(name=k, text=v, type="plain_text") for k, v in rooms.WORKER["vars"].items()]
        return rooms.bindings() + values + [protected("OPENAI_API_KEY")]
    if name == "dontflinch-companion":
        return [dict(name="ROOMS", type="durable_object_namespace", class_name="Room"),
                dict(name="ATTEMPTS", type="ratelimit", namespace_id="1501986294", simple=dict(limit=10, period=60)),
                protected("ROOM_KEY")]
    if name == "riftburn-arena":
        return [dict(name="ROOM", type="durable_object_namespace", class_name="Crucible"),
                protected("RIFTBURN_STATS_PIN")]
    if name in ("scummweb-runtime-publisher", "scummweb-site-asset-publisher"):
        return [dict(name="RUNTIME" if name == "scummweb-runtime-publisher" else "SITE_ASSETS",
                     type="r2_bucket", bucket_name="scummvm-games")]
    require(name in ("scummweb-privacy-prompt", "scummweb-legacy-assets", "cv-portfolio-cache"))
    return []


def inspect(cfg, record, uid, annotations=None):
    require(record["id"] == uid and re.fullmatch(shared.UUID, uid))
    runtime = record["resources"]["script_runtime"]
    rows = record["resources"]["bindings"]
    actual = {b["name"]: b for b in rows}
    expected = bindings(cfg["name"])
    require(len(rows) == len(expected) == len(actual))
    namespaces = {}
    for b in expected:
        data = actual[b["name"]]
        if b["type"] == "ratelimit":
            data = dict(data, namespace_id=str(data["namespace_id"]))
        require(all(data.get(k) == v for k, v in b.items()))
        if b["type"] == "durable_object_namespace":
            require(not data.get("script_name") and data["namespace_id"])
            namespaces[b["name"]] = data["namespace_id"]
    require(len(set(namespaces.values())) == len(namespaces))
    flags = ["nodejs_compat"] if cfg["name"] == "chatex-rooms" else []
    require((runtime.get("migration_tag") or "") == ("v1" if namespaces else "")
            and runtime["compatibility_date"] == cfg["date"] and runtime.get("compatibility_flags", []) == flags)
    if annotations:
        require(all(record["annotations"].get(k) == v for k, v in annotations.items()))
    return namespaces


class InspectRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def probe(url, status, method="GET"):
    req = urllib.request.Request(url, method=method, headers={"User-Agent": "production-delivery"})
    try:
        response = urllib.request.build_opener(InspectRedirect()).open(req, timeout=20)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        require(response.code == status and not response.headers.get("cf-mitigated"))
        return response.headers, response.read(16384)


def health(name):
    origin = "https://" + name + ".eng-tiago-silva.workers.dev"
    if name == "chatex-rooms":
        api.verify_worker_health(dict(healthUrl=origin + "/health"))
    elif name == "riftburn-arena":
        info = json.loads(probe(origin + "/health", 200)[1])
        require(info["protocol"] == 1 and info["transport"] == "split")
        for endpoint in ("/stats", "/stats/history"):
            probe(origin + endpoint, 401)
    elif name == "dontflinch-companion":
        require(probe("https://dontflinch.tsilva.eu/remote/v1", 404)[0].get("Cache-Control") == "no-store")
    elif name == "scummweb-privacy-prompt":
        h, data = probe("https://scummweb.tsilva.eu/api/privacy-prompt", 200)
        result = json.loads(data)
        require("no-store" in h.get("Cache-Control", "") and set(result) == {"showPrompt", "countryKnown"}
                and all(type(v) is bool for v in result.values()))
    elif name == "scummweb-legacy-assets":
        h, _ = probe("https://scummweb.tsilva.eu/opengraph-image", 307)
        require(h.get("X-Scummweb-Legacy") == "edge" and h.get("Cache-Control") == "no-cache"
                and h.get("Location") == "https://games.scummweb.tsilva.eu/site-assets/"
                "64d093a31605192c5dc322bbd9e6ce98e0c65a89e84bb3d68ba24b1e1d1897de/brand/web-seo/"
                "og-image-1200x630.jpg?v=64d093a31605192c5dc322bbd9e6ce98e0c65a89e84bb3d68ba24b1e1d1897de")
    elif name == "cv-portfolio-cache":
        for path in ("/projects/crystal-clash", "/oss/agentbridge"):
            h, _ = probe("https://www.tsilva.eu" + path, 308)
            require(h.get("Location") in (path + "/", "https://www.tsilva.eu" + path + "/")
                    and h.get("X-Portfolio-Cache") == "REDIRECT")
            h, _ = probe("https://www.tsilva.eu" + path + "/", 200)
            require(h.get("X-Portfolio-Cache") in ("HIT", "MISS") and h.get("X-Portfolio-Release"))
    else:
        require(name in ("scummweb-runtime-publisher", "scummweb-site-asset-publisher"))
        path = "/check" if name == "scummweb-runtime-publisher" else "/verify"
        require(probe(origin + path, 401, "POST")[0].get("Cache-Control") == "no-store")


def stage(cf, cfg, modules, annotations):
    # The script versions endpoint inherits only from latest. Never copy a pending version.
    require(cf.request("/versions?per_page=1")["items"][0]["id"] == cfg["previous"])
    items = bindings(cfg["name"])
    values = [dict(name=b["name"], type="inherit") if b["type"] == "secret_text" else b for b in items]
    meta = dict(main_module=cfg["modules"][0], compatibility_date=cfg["date"],
                bindings=values, annotations=annotations)
    if cfg["name"] == "chatex-rooms":
        meta["compatibility_flags"] = ["nodejs_compat"]
    require(cf.active() == cfg["previous"])
    return cf.upload(meta, modules)


# Remove both reviewed exceptions when recording the active rollback versions.
RECOVERY = {
    "chatex-rooms": {
        "previous": "2af1f9a7-d906-4d8a-88db-a7b9e0046fb8",
        "version": "cbeaf4f6-7c1f-4637-a067-2f9a55272db6",
        "source": "680c4577f0d480b57d0bfe9860a70020254e5586",
        "digest": "sha256:972280bb846b7379d25fbccf11d46b72d5347f8ef5e993454cb959dca2a80ec9",
    },
    "dontflinch-companion": {
        "previous": "490f4371-f134-40a6-b6b9-e1e199f8a56b",
        "version": "b0326925-db1d-4dd5-b471-280d4ce64b72",
        "source": "9a81b17ca52a4c53eeeef8e3ff85bdedb8a5b8f0",
        "digest": "sha256:8f20b264394a49f8bd495637a238fc619317e782693c8cf5215eb6d693ceaf2f",
    },
}


def recovery(cf, cfg, package, spaces):
    row = RECOVERY.get(cfg["name"])
    if row is None:
        return None
    require(cfg["previous"] == row["previous"] and package == row["digest"])
    uid = row["version"]
    require(cf.request("/versions?per_page=1")["items"][0]["id"] == uid)
    source = row["source"]
    annotations = {"workers/tag": source[:12], "workers/message": source + " " + package}
    require(inspect(cfg, cf.request("/versions/" + uid), uid, annotations) == spaces)
    return uid, annotations


def verify_latest(cf, previous, uid):
    # The version detail can be visible before the list refreshes.
    for delay in (1, 2, 4, None):
        latest = cf.request("/versions?per_page=1")["items"][0]["id"]
        if latest == uid:
            return
        require(latest == previous and delay is not None)
        time.sleep(delay)


def verify_upload(verify, uid, annotations, spaces):
    # Retry only propagation of the new version, never a write or a mismatch.
    for delay in (1, 2, 4, None):
        try:
            require(verify(uid, annotations) == spaces)
            return
        except api.ProviderHTTPError as error:
            if error.status != 404 or delay is None:
                raise
            time.sleep(delay)


def deliver(cfg, item, modules, promote):
    name = cfg["name"]
    require(authorize(name) == cfg)
    grant = dict(cfg, **shared.ACCESS)
    token = shared._read_key(cfg, grant, WORKFLOW)
    cf = shared.Versions(cfg, grant, token)
    previous = cfg["previous"]

    def verify(uid, annotations=None):
        require(re.fullmatch(shared.UUID, uid))
        return inspect(cfg, cf.request("/versions/" + uid), uid, annotations)

    require(all(token.encode() not in module for module in modules.values()))
    require(cf.active() == previous)
    spaces = verify(previous)
    if name == "chatex-rooms":
        rooms.check_secret(token)
    health(name)
    require(cf.active() == previous and authorize(name) == cfg)
    evidence = dict(worker=name, commit=cfg["sha"], hub=cfg["pin"], run=api.required("GITHUB_RUN_ID"),
                    artifact=item["id"], attempt=1, rollback=previous, package=item["digest"],
                    modules={k: digest(v) for k, v in modules.items()})
    pending = recovery(cf, cfg, item["digest"], spaces)
    if pending:
        evidence["staged_source"] = RECOVERY[name]["source"]
        evidence["staged_version"] = pending[0]
    if not promote:
        print("Verified application check", json.dumps(evidence))
        return
    if pending:
        uid, annotations = pending
    else:
        annotations = {"workers/tag": cfg["sha"][:12], "workers/message": cfg["sha"] + " " + item["digest"]}
        uid = stage(cf, cfg, modules, annotations)
        require(uid != previous)
        verify_upload(verify, uid, annotations, spaces)
    verify_latest(cf, previous, uid)
    require(authorize(name) == cfg and cf.active() == previous and verify(previous) == spaces)
    evidence["version"] = uid
    print("Verified candidate", json.dumps(evidence), flush=True)
    cf.promote(uid)
    for delay in (0, 2, 4, 8):
        time.sleep(delay)
        current = cf.active()
        if current == uid:
            break
        require(current == previous)
    require(current == uid and verify(uid, annotations) == spaces)
    if name == "chatex-rooms":
        rooms.check_secret(token)
    health(name)
    require(cf.active() == uid)
    print("Verified application release", json.dumps(evidence))


def main(mode="publish"):
    cfg = authorize(api.required("WORKER_NAME"))
    item = artifact(cfg)
    if mode == "check":
        return
    require(mode == "publish")
    directory = Path(api.required("RUNNER_TEMP")) / "worker-transfer"
    path, = directory.iterdir()
    require(path.name == item["name"] and path.resolve() == path and path.is_file()
            and path.stat().st_nlink == 1 and path.stat().st_size == item["size_in_bytes"])
    data = path.read_bytes()
    require("sha256:" + digest(data) == item["digest"])
    modules = unpack(cfg, data)
    mode = api.required("PROMOTE")
    require(mode in ("false", "true"))
    if mode == "true":
        require(api.required("REVIEWED_SHA256") == digest(data))
    try:
        deliver(cfg, item, modules, mode == "true")
    except Exception as error:
        # Keep provider responses, URLs and runtime values out of the log.
        trace = error.__traceback__
        while trace.tb_next and trace.tb_next.tb_frame.f_code.co_filename == __file__:
            trace = trace.tb_next
        sys.exit("Application release stopped at verification line " + str(trace.tb_lineno) + ". Check live state.")
