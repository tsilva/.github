"""One owner-dispatched, run-bound delivery to a registered ephemeral key."""

import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlencode, urlsplit

import production_delivery as api

ROOT = Path(__file__).resolve().parent
SCOPES = json.loads((ROOT / "host_scopes.json").read_text())
CALLER = ".github/workflows/host-bindings.yml"
CALLER_HASH = "c854b46a7febe9b07cac7b8aedae50c1b86bb7d41cab39ca3a15eb3008a0bdd9"
TRUST = "tsilva/.github/.github/workflows/gradlab-host.yml@"
REPO = "tsilva/gradlab"
IDENTITY = "672c01c3-c025-40f9-b89b-5abcc03e8261"
REGISTER = "HOST_RECIPIENT"
ENDPOINT = api.INFISICAL + "/api/v4/secrets"


def require(ok):
    if not ok:
        raise ValueError("Host delivery rejected")


def context(pin, sha, run):
    require(all(re.fullmatch("[a-f0-9]{40}", x) for x in (pin, sha)))
    require(re.fullmatch("[1-9][0-9]{0,20}", run))
    return "/".join(("host-v1", "1265171001", pin, sha, run, "1"))


def claims(c, pin, sha, run):
    context(pin, sha, run)
    expected = dict(iss="https://token.actions.githubusercontent.com", aud=api.INFISICAL,
                    repository=REPO, repository_id="1265171001", repository_owner_id="26742",
                    runner_environment="github-hosted", run_attempt="1", ref="refs/heads/main",
                    sha=sha, workflow_sha=sha, job_workflow_ref=TRUST+pin, job_workflow_sha=pin,
                    actor_id="26742", event_name="workflow_dispatch", run_id=run,
                    workflow_ref=REPO+"/"+CALLER+"@refs/heads/main",
                    sub="repo:tsilva@26742/gradlab@1265171001:ref:refs/heads/main")
    require(all(c.get(k) == v for k, v in expected.items()) and not c.get("environment"))
    now = time.time()
    require(now < c["exp"] <= now+900 and now-300 <= c["iat"] <= now+30)


def check_ci(rows, sha):
    require(rows and rows[0]["head_sha"] == sha and rows[0]["head_branch"] == "main"
            and rows[0]["path"] == ".github/workflows/gradlab-python-checks.yml"
            and rows[0]["event"] == "push" and rows[0]["conclusion"] == "success"
            and rows[0]["repository"]["id"] == 1265171001)


def reviewed(pin, sha):
    def get(path):
        return api.request("GET", api.GITHUB+"/repos/"+REPO+path, api.required("GH_TOKEN"))
    require(get("/git/ref/heads/main")["object"]["sha"] == sha)
    wf = get("/contents/"+CALLER+"?ref="+sha)
    require(wf["type"] == "file" and wf["encoding"] == "base64")
    data = base64.b64decode(wf["content"]).decode()
    require(data.count(TRUST+pin) == 1)
    require(hashlib.sha256(data.replace(TRUST+pin, TRUST+"PIN").encode()).hexdigest() == CALLER_HASH)
    check_ci(get("/actions/workflows/gradlab-python-checks.yml/runs?event=push&branch=main&head_sha="+sha
                 + "&per_page=1")["workflow_runs"], sha)


def login(pin, sha, run):
    url = api.required("ACTIONS_ID_TOKEN_REQUEST_URL")
    host = urlsplit(url)
    require(host.scheme == "https" and host.hostname.endswith(".actions.githubusercontent.com"))
    jwt = api.request("GET", url+("&" if host.query else "?")+urlencode({"audience": api.INFISICAL}),
                      api.required("ACTIONS_ID_TOKEN_REQUEST_TOKEN"))["value"]
    part = jwt.split(".")[1]
    claims(json.loads(base64.urlsafe_b64decode(part+"="*(-len(part) % 4))), pin, sha, run)
    reviewed(pin, sha)
    return api.request("POST", api.INFISICAL+"/api/v1/auth/oidc-auth/login",
                       payload={"identityId": IDENTITY, "jwt": jwt})["accessToken"]


def read(token, group, name):
    cfg = SCOPES[group]
    require(name in cfg["keys"] or (group == "tracking" and name == REGISTER))
    query = urlencode(dict(projectId=cfg["project"], environment="prod", secretPath="/", type="shared",
                           viewSecretValue="true", includeImports="false", expandSecretReferences="false"))
    row = api.request("GET", ENDPOINT+"/"+name+"?"+query, token)["secret"]
    require(row["workspace"] == cfg["project"] and row["environment"] == "prod"
            and row["secretKey"] == name and row["type"] == "shared")
    value = row["secretValue"]
    require(re.fullmatch(r"[!-~]{1,4096}", value))
    return value


def recipient(record, ctx):
    obj = json.loads(record)
    require(set(obj) == {"context", "expires", "key", "challenge"} and obj["context"] == ctx)
    now = time.time()
    require(now < obj["expires"] <= now+900)
    require(all(re.fullmatch(r"[A-Za-z0-9_-]{43}", obj[k]) for k in ("key", "challenge")))
    return obj


def wait_for_recipient(token, ctx):
    # The administrator learns the immutable run ID only after dispatch.
    for attempt in range(24):
        try:
            return recipient(read(token, "tracking", REGISTER), ctx)
        except api.ProviderHTTPError as exc:
            if exc.status != 404 or attempt == 23:
                raise
            time.sleep(5)


def seal(target, data):
    require(set(data) == set(SCOPES))
    for group, cfg in SCOPES.items():
        require(set(data[group]) == set(cfg["keys"]))
    res = subprocess.run(["node", str(ROOT/"host_seal.mjs")], env={"PATH": os.environ["PATH"]},
                         input=json.dumps([target, data]), text=True, capture_output=True,
                         check=True, timeout=15)
    require(re.fullmatch(r"[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}", res.stdout))
    return res.stdout


def main():
    stage = "caller or CI"
    try:
        pin, sha, run = [api.required(n) for n in ("SHARED_DELIVERY_REVISION", "GITHUB_SHA", "GITHUB_RUN_ID")]
        ctx = context(pin, sha, run)
        token = login(pin, sha, run)
        stage = "recipient"
        target = wait_for_recipient(token, ctx)
        stage = "fixed sources"
        data = {g: {k: read(token, g, k) for k in c["keys"]} for g, c in SCOPES.items()}
        stage = "revalidation"
        reviewed(pin, sha)
        require(recipient(read(token, "tracking", REGISTER), ctx) == target)
        stage = "encryption"
        envelope = seal(target, data)
        with open("host-envelope", "x", encoding="ascii") as output:
            output.write(envelope)
        print("Sealed only the registered host bindings for this invocation.")
    except Exception:
        sys.exit("Host delivery stopped at "+stage+".")


if __name__ == "__main__":
    main()
