"""Authenticated entrypoint for the two fixed GradLab operations."""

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

POLICY = json.loads(Path(__file__).with_name("gradlab").joinpath("callers.json").read_text())
PROJECT = "1f701d34-da7a-4afe-a18b-1ae2f439c60e"
IDENTITY = "672c01c3-c025-40f9-b89b-5abcc03e8261"
TRUST = "tsilva/.github/.github/workflows/gradlab-modal.yml@"
REPO = "tsilva/gradlab"
REPOSITORY_ID = "1265171001"
VERIFY = "verify-modal-access.yml"
ROOT = api.GITHUB + "/repos/" + REPO
KEYS = ("MODAL_TOKEN_ID", "MODAL_TOKEN_SECRET")
CLIENT = "/tmp/gradlab-modal-client"


def require(ok):
    if not ok:
        raise ValueError("Invalid delivery context")


def check_claims(c, pin, sha, verify):
    require(all(re.fullmatch("[a-f0-9]{40}", value) for value in (pin, sha)))
    expected = dict(iss="https://token.actions.githubusercontent.com", aud=api.INFISICAL,
                    repository=REPO, repository_id=REPOSITORY_ID, repository_owner_id="26742",
                    runner_environment="github-hosted", run_attempt="1", ref="refs/heads/main",
                    sha=sha, workflow_sha=sha, job_workflow_ref=TRUST+pin, job_workflow_sha=pin,
                    actor_id="26742", event_name="workflow_dispatch", run_id=api.required("GITHUB_RUN_ID"),
                    sub="repo:tsilva@26742/gradlab@1265171001:ref:refs/heads/main")
    require(all(c.get(k)==v for k,v in expected.items()) and not c.get("environment"))
    now = time.time()
    require(now < c["exp"] <= now+900 and now-300 <= c["iat"] <= now+30)
    for name in POLICY:
        if c.get("workflow_ref")==REPO+"/.github/workflows/"+name+"@refs/heads/main":
            require((name==VERIFY) is verify)
            return name
    raise ValueError("Unknown workflow")


def reviewed(name, sha, pin):
    current(sha)
    for f in {name, "gradlab-modal-eval.yml"}:
        wf = api.request("GET",ROOT+"/contents/.github/workflows/"+f+"?ref="+sha,
                         api.required("GH_TOKEN"))
        require(wf["type"]=="file" and wf["encoding"]=="base64")
        data = base64.b64decode(wf["content"]).decode()
        if f != "gradlab-train-image.yml":
            require(data.count(TRUST+pin)==1)
        require(hashlib.sha256(data.replace(TRUST+pin,TRUST+"PIN").encode()).hexdigest()==POLICY[f])


def current(sha):
    require(api.request("GET",ROOT+"/git/ref/heads/main",api.required("GH_TOKEN"))["object"]["sha"]==sha)


def read_keys(sha, verify):
    pin = api.required("SHARED_DELIVERY_REVISION")
    url = api.required("ACTIONS_ID_TOKEN_REQUEST_URL")
    host = urlsplit(url)
    require(host.scheme=="https" and host.hostname.endswith(".actions.githubusercontent.com"))
    jwt = api.request("GET",url+("&" if host.query else "?")+urlencode({"audience":api.INFISICAL}),
                      api.required("ACTIONS_ID_TOKEN_REQUEST_TOKEN"))["value"]
    claims = jwt.split(".")[1]
    name = check_claims(json.loads(base64.urlsafe_b64decode(claims+"="*(-len(claims)%4))),pin,sha,verify)
    reviewed(name,sha,pin)
    session = api.request("POST",api.INFISICAL+"/api/v1/auth/oidc-auth/login",
                          payload={"identityId":IDENTITY,"jwt":jwt})["accessToken"]
    query = urlencode(dict(projectId=PROJECT,environment="prod",secretPath="/",type="shared",
                           viewSecretValue="true",includeImports="false",expandSecretReferences="false"))
    result = {}
    for key in KEYS:
        row = api.request("GET",api.INFISICAL+"/api/v4/secrets/"+key+"?"+query,session)["secret"]
        require(row["secretKey"]==key and row["workspace"]==PROJECT and row["environment"]=="prod"
                and row["type"]=="shared" and re.fullmatch(r"[!-~]{1,2048}",row["secretValue"]))
        result[key] = row["secretValue"]
    return result


def validate(req):
    require(type(req["verify_only"]) is bool)
    if req["verify_only"]:
        require(not req["cleanup_authorized"] and not req["deploy_required"])
        return
    require(re.fullmatch(r"docker:ghcr\.io/tsilva/gradlab/gradlab-train@sha256:[0-9a-f]{64}",
                         req["runtime_image_ref"]))
    for key in ("source_sha","runtime_build_source_sha"):
        require(re.fullmatch("[a-f0-9]{40}",req[key]))
    require(re.fullmatch("[a-f0-9]{64}",req["runtime_input_sha256"]))
    names = json.loads(req["protected_modal_apps_json"])
    require(isinstance(names,list) and all(isinstance(s,str) and len(s)<=128 for s in names))
    require(type(req["cleanup_authorized"]) is bool and type(req["deploy_required"]) is bool)


def receipt(req, result):
    app = "gradlab-eval-v3-"+req["source_sha"][:12]
    expected = {key:req[key] for key in ("runtime_image_ref","runtime_build_source_sha","runtime_input_sha256")}
    expected.update(app_name=app, source_deployment=req["source_sha"], schema_version=7,
                    presigned_object_transport=True)
    require(all(result.get(k)==v for k,v in expected.items()))
    digest = result["train_config_contract_sha256"]
    require(re.fullmatch("[a-f0-9]{64}",digest))
    expected["train_config_contract_sha256"] = digest
    return dict(schema_version=3,source_sha=req["source_sha"],runtime_image_ref=req["runtime_image_ref"],
                runtime_build_source_sha=req["runtime_build_source_sha"],
                runtime_input_sha256=req["runtime_input_sha256"],modal_app_name=app,startup_probe=expected,
                workflow_run_id=api.required("GITHUB_RUN_ID"),workflow_run_attempt="1")


def main():
    stage = "request"
    try:
        req = json.loads(api.required("REQUEST"))
        validate(req)
        sha = api.required("GITHUB_SHA")
        stage = "identity or fixed source"
        keys = read_keys(sha,req["verify_only"])
        current(sha)
        stage = "provider authentication" if req["verify_only"] else "deployment"
        command = ["sudo","-n","-u","nobody","--","/usr/bin/env","-i","PATH=/usr/bin:/bin",
                   "HOME=/nonexistent",CLIENT+"/bin/python","-I","-B",CLIENT+"/adapter.py"]
        proc = subprocess.run(command, input=json.dumps([keys,req]), text=True, capture_output=True,
                              cwd=CLIENT, env={"PATH":"/usr/bin:/bin"}, check=True, timeout=1450)
        if req["verify_only"]:
            require(proc.stdout.strip()=="verified")
            print("Verified Modal access to gradlab-eval without deployment or app changes.")
        else:
            safe = receipt(req,json.loads(proc.stdout))
            with open(api.required("GITHUB_OUTPUT"),"a") as out:
                print("receipt="+json.dumps(safe,separators=(",",":")),file=out)
    except Exception:
        sys.exit("GradLab operation failed at "+stage+". No provider output returned.")


if __name__=="__main__":
    main()
