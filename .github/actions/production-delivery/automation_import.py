"""One-time owner dispatch. Only create records in a dedicated empty project."""

import base64
import hmac
import json
import os
import re
import sys
import time
from pathlib import Path
from urllib.parse import urlencode, urlsplit

import production_delivery as api

IDENTITY = "672c01c3-c025-40f9-b89b-5abcc03e8261"
TRUSTED = "tsilva/.github/.github/workflows/automation-import.yml@"
CALLER = ".github/workflows/import-automation.yml"
PROJECTS = json.loads(Path(__file__).with_name("automation-projects.json").read_text())


def guard(condition):
    if not condition:
        raise ValueError("automation import refused")


def trusted(config):
    if config["environment"]:
        return TRUSTED
    return TRUSTED.replace("automation-import", "automation-repository-import")


def caller(config, pin):
    lines = [
        "name: One-time Infisical import",
        "on: workflow_dispatch",
        "permissions:",
        "  contents: read",
        "  id-token: write",
        "jobs:",
        "  provision:",
        "    if: github.actor_id == '26742' && github.run_attempt == '1'",
        "    uses: " + trusted(config) + pin,
    ]
    if not config["environment"]:
        lines += ["    secrets:"] + [
            "      " + key + ": ${{ secrets." + key + " }}" for key in config["keys"]
        ]
    return "\n".join(lines) + "\n"


def verify_claims(c, pin, sha):
    guard(re.fullmatch("[a-f0-9]{40}", pin) and re.fullmatch("[a-f0-9]{40}", sha))
    repo_id = api.required("GITHUB_REPOSITORY_ID")
    config = PROJECTS[repo_id]
    repo = config["repo"]
    branch = "refs/heads/" + config["branch"]
    context = ("environment:" + config["environment"] if config["environment"]
               else "ref:" + branch)
    immutable = repo.replace("tsilva/", "tsilva@26742/") + "@" + repo_id
    guard(c.get("sub") in {"repo:" + name + ":" + context for name in (repo, immutable)})
    guard(c.get("runner_environment") == "github-hosted")
    expected = {
        "iss": "https://token.actions.githubusercontent.com", "aud": api.INFISICAL,
        "repository": repo, "repository_id": repo_id, "repository_owner_id": "26742",
        "actor_id": "26742", "event_name": "workflow_dispatch", "run_attempt": "1",
        "workflow_ref": repo + "/" + CALLER + "@" + branch, "ref": branch,
        "sha": sha, "workflow_sha": sha, "run_id": api.required("GITHUB_RUN_ID"),
        "job_workflow_ref": trusted(config) + pin, "job_workflow_sha": pin,
    }
    guard(all(c.get(k) == v for k, v in expected.items()))
    guard(c.get("environment") == config["environment"])
    now = time.time()
    guard(now < c["exp"] <= now + 900 and now - 300 <= c["iat"] <= now + 30)
    return config


def verify_head(config, sha):
    path = api.GITHUB + "/repos/" + config["repo"]
    token = api.required("GH_TOKEN")
    head = api.request("GET", path + "/git/ref/heads/" + config["branch"], token)
    guard(head["object"]["sha"] == sha)
    wf = api.request("GET", path + "/contents/" + CALLER + "?ref=" + sha, token)
    guard(wf["type"] == "file" and wf["encoding"] == "base64")
    guard(base64.b64decode(wf["content"]) == caller(config, api.required("SHARED_DELIVERY_REVISION")).encode())


def login():
    url = api.required("ACTIONS_ID_TOKEN_REQUEST_URL")
    host = urlsplit(url)
    guard(host.scheme == "https" and host.hostname.endswith(".actions.githubusercontent.com"))
    jwt = api.request("GET", url + ("&" if host.query else "?") + urlencode({"audience": api.INFISICAL}),
                      api.required("ACTIONS_ID_TOKEN_REQUEST_TOKEN"))["value"]
    claims = jwt.split(".")[1]
    sha = api.required("GITHUB_SHA")
    config = verify_claims(json.loads(base64.urlsafe_b64decode(claims + "=" * (-len(claims) % 4))),
                           api.required("SHARED_DELIVERY_REVISION"), sha)
    verify_head(config, sha)
    result = api.request("POST", api.INFISICAL + "/api/v1/auth/oidc-auth/login",
                         payload={"identityId": IDENTITY, "jwt": jwt})
    return config, result["accessToken"]


def inputs(config):
    names = config["keys"]
    values = {key: os.environ.pop(key) for key in names}
    guard(all(value.strip() and "\0" not in value for value in values.values()))
    if "CV_SYNC_APP_PRIVATE_KEY" not in values:
        guard(all("\r" not in v and "\n" not in v for v in values.values()))
    return values


def transfer(config, token, values):
    names = config["keys"]
    guard(sorted(values) == sorted(names))
    endpoint = api.INFISICAL + "/api/v4/secrets"
    scope = {"projectId": config["project"], "environment": "prod", "secretPath": "/"}
    options = dict(includeImports="false", expandSecretReferences="false")
    listing = urlencode(dict(scope, **options, viewSecretValue="false", recursive="true"))
    guard(api.request("GET", endpoint + "?" + listing, token)["secrets"] == [])
    verify_head(config, api.required("GITHUB_SHA"))
    # Bulk create, never update or upsert. An interrupted write needs administrative review.
    batch = [dict(secretKey=k, secretValue=v, skipMultilineEncoding=True) for k, v in values.items()]
    api.request("POST", endpoint + "/batch", token, dict(scope, secrets=batch), read_json=False)
    query = urlencode(dict(scope, **options, viewSecretValue="true", type="shared"))
    for name in names:
        saved = api.request("GET", endpoint + "/" + name + "?" + query, token)["secret"]
        guard(saved["workspace"] == config["project"] and saved["environment"] == "prod"
              and saved["secretKey"] == name and saved["type"] == "shared"
              and hmac.compare_digest(saved["secretValue"].encode(), values[name].encode()))
    guard(sorted(x["secretKey"] for x in api.request("GET", endpoint + "?" + listing, token)["secrets"]) == sorted(names))
    print("Verified initial Infisical import and exact in-memory readback.")


def main():
    stage = "source validation"
    try:
        config = PROJECTS[api.required("GITHUB_REPOSITORY_ID")]
        values = inputs(config)
        stage = "caller verification or authentication"
        verified, token = login()
        guard(verified == config)
        stage = "destination validation, creation or readback"
        transfer(verified, token, values)
    except Exception:
        sys.exit("Import failed during " + stage + ". Keep original credentials.")


if __name__ == "__main__":
    main()
