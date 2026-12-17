"""Fixed, non-promoting EmbeddingViz deployment verification."""

import base64
import hashlib
import hmac
import json
import re
import sys
import time
from urllib.parse import urlencode, urlsplit

import production_delivery as api

REPO = "tsilva/embeddingviz"
RID = "1228841811"
CALLER = ".github/workflows/vercel-broker-pilot.yml"
DIGEST = "6658014094f469e59a7490822e2e6784aed3357c21d596112485f48a1c778df7"
PREFIX = "tsilva/.github/.github/workflows/vercel-broker-"
IDENTITY = "672c01c3-c025-40f9-b89b-5abcc03e8261"
VAULT = "91e0cf6e-5b49-43ad-9a40-d3b91aeff2ad"
SCOPE = dict(projectId=VAULT, environment="prod", secretPath="/")
SECRETS = api.INFISICAL + "/api/v4/secrets"
NAME = "VERCEL_TOKEN"
PROJECT = "prj_2Nu7WItUtZ7nUkLlQawAdsdi9zyt"
TEAM = "team_eE2Iv7IMqPOx8ZVN2xNfR2f0"
DOMAIN = "embeddingviz.tsilva.eu"


def require(condition):
    if not condition:
        raise ValueError("Broker request rejected")


def check_claims(c, operation, sha, pin, run):
    require(operation in ("import", "check"))
    require(all(re.fullmatch("[0-9a-f]{40}", x) for x in (pin, sha)))
    expected = dict(
        iss="https://token.actions.githubusercontent.com", aud=api.INFISICAL,
        repository=REPO, repository_owner_id="26742", repository_id=RID,
        environment="Production", sub="repo:" + REPO + ":environment:Production",
        ref="refs/heads/main", event_name="workflow_dispatch", actor_id="26742",
        workflow_ref=REPO + "/" + CALLER + "@refs/heads/main",
        job_workflow_ref=PREFIX + operation + ".yml@" + pin, job_workflow_sha=pin,
        sha=sha, workflow_sha=sha, run_id=run, run_attempt="1",
        runner_environment="github-hosted",
    )
    require(all(c.get(k) == v for k, v in expected.items()))
    now = time.time()
    require(now < c["exp"] <= now + 900 and now - 300 <= c["iat"] <= now + 30)


def reviewed(sha, pin):
    def get(path):
        return api.request("GET", api.GITHUB + "/repos/" + REPO + path, api.required("GH_TOKEN"))

    require(get("/git/ref/heads/main")["object"]["sha"] == sha)
    wf = get("/contents/" + CALLER + "?ref=" + sha)
    require(wf["type"] == "file" and wf["encoding"] == "base64")
    data = base64.b64decode(wf["content"])
    require(data.count(pin.encode()) == 2)
    require(hashlib.sha256(data.replace(pin.encode(), b"PIN")).hexdigest() == DIGEST)
    ci = get("/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=" + sha + "&per_page=1")
    run = ci["workflow_runs"][0]
    require(run["head_sha"] == sha and run["head_branch"] == "main" and run["event"] == "push"
            and run["path"] == ".github/workflows/ci.yml" and run["conclusion"] == "success"
            and str(run["repository"]["id"]) == RID)


def validate_source():
    require(re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", VAULT))
    require(SCOPE == dict(projectId=VAULT, environment="prod", secretPath="/"))
    require(NAME == "VERCEL_TOKEN")


def login(operation, sha, pin):
    validate_source()
    url = api.required("ACTIONS_ID_TOKEN_REQUEST_URL")
    host = urlsplit(url)
    require(host.scheme == "https" and host.hostname.endswith(".actions.githubusercontent.com"))
    jwt = api.request("GET", url + ("&" if host.query else "?") + urlencode({"audience": api.INFISICAL}),
                      api.required("ACTIONS_ID_TOKEN_REQUEST_TOKEN"))["value"]
    payload = jwt.split(".")[1]
    check_claims(json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4))),
                 operation, sha, pin, api.required("GITHUB_RUN_ID"))
    reviewed(sha, pin)
    return api.request("POST", api.INFISICAL + "/api/v1/auth/oidc-auth/login",
                       payload={"identityId": IDENTITY, "jwt": jwt})["accessToken"]


def read(token):
    query = urlencode(dict(SCOPE, type="shared", includeImports="false",
                           expandSecretReferences="false", viewSecretValue="true"))
    row = api.request("GET", SECRETS + "/" + NAME + "?" + query, token)["secret"]
    require(row["workspace"] == VAULT and row["environment"] == "prod"
            and row["secretKey"] == NAME and row["type"] == "shared")
    value = row["secretValue"]
    require(re.fullmatch("[!-~]{1,4096}", value))
    return value


def verify(value):
    # No HTTP verb, URL, account, alias or resource is accepted from a caller.
    project = api.request("GET", api.VERCEL + "/v9/projects/" + PROJECT + "?teamId=" + TEAM, value)
    require(project["id"] == PROJECT and project["name"] == "embeddingviz"
            and project["accountId"] == TEAM and str(project["link"]["repoId"]) == RID)
    alias = api.request("GET", api.VERCEL + "/v4/aliases/" + DOMAIN
                        + "?projectId=" + PROJECT + "&teamId=" + TEAM, value)
    require(alias["alias"] == DOMAIN and alias["projectId"] == PROJECT)
    deployment = alias["deploymentId"]
    require(re.fullmatch(r"dpl_[a-zA-Z0-9]{1,80}", deployment))
    record = api.request("GET", api.VERCEL + "/v13/deployments/" + deployment + "?teamId=" + TEAM, value)
    require(record["id"] == deployment and record["projectId"] == PROJECT
            and record["target"] == "production" and record["readyState"] == "READY"
            and api.production_aliases_assigned(record))


def provision(token, sha, pin):
    value = api.required(NAME)
    query = urlencode(dict(SCOPE, recursive="true", includeImports="false",
                           viewSecretValue="false", expandSecretReferences="false"))
    require(api.request("GET", SECRETS + "?" + query, token)["secrets"] == [])
    verify(value)
    reviewed(sha, pin)
    item = dict(secretKey=NAME, secretValue=value, skipMultilineEncoding=True)
    api.request("POST", SECRETS + "/batch", token, dict(SCOPE, secrets=[item]), read_json=False)
    require(hmac.compare_digest(read(token), value))


def main(operation):
    stage = "authorization"
    try:
        sha, pin = api.required("GITHUB_SHA"), api.required("SHARED_DELIVERY_REVISION")
        token = login(operation, sha, pin)
        if operation == "import":
            stage = "create and compare"
            provision(token, sha, pin)
        else:
            require(operation == "check")
            stage = "source validation"
            value = read(token)
            stage = "project and deployment verification"
            verify(value)
        stage = "revision recheck"
        reviewed(sha, pin)
        print("Verified the registered project and its READY Production deployment.")
    except Exception:
        sys.exit("Broker stopped at " + stage + ".")
