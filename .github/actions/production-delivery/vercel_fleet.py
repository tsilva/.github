"""Registered Vercel projects and the temporary, owner-only bootstrap."""

import base64
import hashlib
import hmac
import json
from pathlib import Path
import re
import sys
import time
from urllib.parse import urlencode, urlsplit

import production_delivery as api
from vercel_broker import IDENTITY, TEAM, SECRETS, NAME, require

REGISTRY = json.loads(Path(__file__).with_name("vercel-fleet.json").read_text())
IMPORT = "vercel-fleet-import.yml"
IMPORT_CALLER = ".github/workflows/vercel-token-import.yml"
IMPORT_HASH = "ab12d3ac9221fe02494edb65564bef483eabe30566fe2220a9e00069eef730b2"
PREFIX = "tsilva/.github/.github/workflows/"


def registered():
    rid = api.required("GITHUB_REPOSITORY_ID")
    config = REGISTRY[rid]
    require(api.required("GITHUB_REPOSITORY_OWNER_ID") == "26742")
    require(config["repository"] == api.required("GITHUB_REPOSITORY") == "tsilva/" + config["vercelProjectName"])
    require(re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", config["vault"]))
    require(re.fullmatch("prj_[A-Za-z0-9]+", config["vercelProjectId"]))
    for key in ("vault", "vercelProjectId", "repository"):
        require(len({x[key] for x in REGISTRY.values()}) == len(REGISTRY))
    return dict(config, githubRepositoryId=int(rid), vercelTeamId=TEAM)


def scope(config):
    return dict(projectId=config["vault"], environment="prod", secretPath="/")


def revision(config, caller, expected_hash):
    sha = api.required("GITHUB_SHA")
    pin = api.required("SHARED_DELIVERY_REVISION")
    require(all(re.fullmatch("[a-f0-9]{40}", x) for x in (pin, sha)))
    require(api.required("GITHUB_RUN_ATTEMPT") == "1" and api.required("GITHUB_REF") == "refs/heads/main")
    require(api.required("GITHUB_WORKFLOW_REF") == config["repository"] + "/" + caller + "@refs/heads/main")
    root = api.GITHUB + "/repos/" + config["repository"]
    gh = api.required("GH_TOKEN")
    require(api.request("GET", root + "/git/ref/heads/main", gh)["object"]["sha"] == sha)
    wf = api.request("GET", root + "/contents/" + caller + "?ref=" + sha, gh)
    require(wf["type"] == "file" and wf["encoding"] == "base64")
    data = base64.b64decode(wf["content"])
    require(pin.encode() in data and hashlib.sha256(data.replace(pin.encode(), b"PIN")).hexdigest() == expected_hash)
    api.verify_ci(config, sha)
    return sha, pin


def claims(config, jwt, sha, pin, workflow, caller):
    part = jwt.split(".")[1]
    c = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
    ref = PREFIX + workflow + "@" + pin
    subject = config["subject"] + ":environment:Production"
    if config["repository"] == "tsilva/bodybeat":
        subject += ":job_workflow_ref:" + ref
    event = api.required("GITHUB_EVENT_NAME")
    require(event == "workflow_dispatch" or (workflow != IMPORT and event == "workflow_run"))
    if event == "workflow_dispatch":
        require(c["actor_id"] == "26742" and api.required("GITHUB_TRIGGERING_ACTOR") == "tsilva")
    expected = dict(iss="https://token.actions.githubusercontent.com", aud=api.INFISICAL,
                    sub=subject, repository_id=str(config["githubRepositoryId"]), repository=config["repository"],
                    repository_owner_id="26742", workflow_sha=sha, sha=sha, ref="refs/heads/main",
                    event_name=event, runner_environment="github-hosted", run_id=api.required("GITHUB_RUN_ID"),
                    run_attempt="1", environment="Production", job_workflow_ref=ref, job_workflow_sha=pin,
                    workflow_ref=config["repository"] + "/" + caller + "@refs/heads/main")
    require(all(c.get(k) == v for k, v in expected.items()))
    now = time.time()
    require(now < c["exp"] <= now + 900 and now - 300 <= c["iat"] <= now + 30)


def login(config, sha, pin, workflow, caller):
    url = api.required("ACTIONS_ID_TOKEN_REQUEST_URL")
    host = urlsplit(url)
    require(host.scheme == "https" and host.hostname.endswith(".actions.githubusercontent.com"))
    jwt = api.request("GET", url + ("&" if host.query else "?") + urlencode({"audience": api.INFISICAL}),
                      api.required("ACTIONS_ID_TOKEN_REQUEST_TOKEN"))["value"]
    claims(config, jwt, sha, pin, workflow, caller)
    return api.request("POST", api.INFISICAL + "/api/v1/auth/oidc-auth/login",
                       payload={"identityId": IDENTITY, "jwt": jwt})["accessToken"]


def read(config, token):
    query = urlencode(dict(scope(config), type="shared", includeImports="false",
                           expandSecretReferences="false", viewSecretValue="true"))
    row = api.request("GET", SECRETS + "/" + NAME + "?" + query, token)["secret"]
    require(row["workspace"] == config["vault"] and row["environment"] == "prod"
            and row["type"] == "shared" and row["secretKey"] == NAME)
    require(re.fullmatch("[!-~]{1,4096}", row["secretValue"]))
    return row["secretValue"]


def destination(config):
    return live_deployment(config)["id"]


def onlyfans(config):
    return (config.get("githubRepositoryId") == 1514899483 and config["repository"] == "tsilva/onlyfans"
            and config["productionDomains"] == ["onlyfans.tsilva.eu"])


def initial_candidate(config):
    return onlyfans(config) or api.turbotoot(config)


def before_first_release(config):
    """Treat only a verified, empty destination as a first release. Fail closed on ambiguous reads."""
    require(initial_candidate(config))
    project = api.verify_vercel(config)
    name, = config["productionDomains"]
    domain = api.vercel_request(config, "GET", "/v9/projects/" + config["vercelProjectId"] + "/domains/" + name)
    require(domain["name"] == name and domain["projectId"] == project["id"] and domain["verified"] is True
            and not domain.get("gitBranch") and not domain.get("redirect") and not domain.get("customEnvironmentId"))
    if project["targets"].get("production") is not None:
        return False
    try:
        row = api.vercel_request(config, "GET", "/v4/aliases/" + name)
    except api.ProviderHTTPError as error:
        if error.status != 404:
            raise
        return True
    require(row["projectId"] == project["id"] and row["alias"] == name)
    return row["deploymentId"] is None


def release_base(config):
    if initial_candidate(config) and before_first_release(config):
        return None
    return live_deployment(config)


def live_deployment(config):
    project = config["vercelProjectId"]
    api.verify_vercel(config)
    current = set()
    for domain in config["productionDomains"]:
        alias = api.vercel_request(config, "GET", "/v4/aliases/" + domain)
        require(alias["projectId"] == project and alias["alias"] == domain)
        current.add(api.deployment_id(alias["deploymentId"]))
    deployment, = current
    record = api.vercel_request(config, "GET", "/v13/deployments/" + deployment)
    require(record["projectId"] == project and record["id"] == deployment
            and record["target"] == "production" and record["readyState"] == "READY"
            and api.production_aliases_assigned(record))
    return record


def create(config, access):
    query = urlencode(dict(scope(config), recursive="true", includeImports="false",
                           viewSecretValue="false", expandSecretReferences="false"))
    require(api.request("GET", SECRETS + "?" + query, access)["secrets"] == [])
    value = api.required(NAME)
    require(re.fullmatch("[!-~]{1,4096}", value))
    revision(config, IMPORT_CALLER, IMPORT_HASH)
    item = dict(secretKey=NAME, secretValue=value, skipMultilineEncoding=True)
    api.request("POST", SECRETS + "/batch", access, dict(scope(config), secrets=[item]), read_json=False)
    require(hmac.compare_digest(read(config, access), value))


def provision():
    stage = "owner authorization"
    try:
        require(api.required("GITHUB_EVENT_NAME") == "workflow_dispatch")
        config = registered()
        sha, pin = revision(config, IMPORT_CALLER, IMPORT_HASH)
        stage = "project and alias verification"
        destination(config)
        stage = "identity verification"
        access = login(config, sha, pin, IMPORT, IMPORT_CALLER)
        stage = "isolated import and comparison"
        create(config, access)
        print("Verified the single registered Production credential in the isolated source.")
    except Exception:
        sys.exit("Provisioning stopped at " + stage + ".")
