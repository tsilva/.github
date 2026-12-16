"""CV publication from fixed data, without executing the generating repository."""
import base64
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlencode

import production_delivery as api

POLICY = json.loads(Path(__file__).with_name("cv-sync.json").read_text())
REPO = "tsilva/curriculum-vitae"
RID = "751968666"
BRANCH = "codex/automated-cv-sync"
TITLE = "chore: sync generated CV data"
FILES = {"CV.md", "web/src/data/cv-data.json", "web/src/data/github-data.json"}
CHECKS = {"Verify / Node and pnpm checks", "Dependency review / Review dependency changes",
          "scan / Scan committed secrets"}
ENTRY = ".github/workflows/sync-cv-data.yml"
TRUST = "tsilva/.github/.github/workflows/cv-sync-publish.yml@"
PROJECT = "b1212394-b926-4c4b-9cba-07f26b80a0a1"
IDENTITY = "672c01c3-c025-40f9-b89b-5abcc03e8261"
URL = api.GITHUB + "/repos/" + REPO


def require(ok):
    if not ok:
        raise ValueError("publication refused")


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def unpack(encoded):
    require(0 < len(encoded) <= 120000)
    with gzip.GzipFile(fileobj=io.BytesIO(base64.b64decode(encoded, validate=True))) as f:
        blob = f.read(1500001)
    require(len(blob) <= 1500000)
    data = json.loads(blob)
    require(isinstance(data, dict) and set(data) == FILES)
    for name,value in data.items():
        require(isinstance(value, str) and value.strip() and "\0" not in value)
        if name.endswith(".json"):
            require(isinstance(json.loads(value), (list, dict)))
    return data


def verify(c, pin, sha):
    require(all(re.fullmatch("[0-9a-f]{40}", x) for x in (pin, sha)))
    expected = dict(iss="https://token.actions.githubusercontent.com", aud=api.INFISICAL,
                    repository=REPO, repository_id=RID, repository_owner_id="26742",
                    runner_environment="github-hosted", run_attempt="1", ref="refs/heads/main",
                    sha=sha, workflow_sha=sha, job_workflow_ref=TRUST+pin, job_workflow_sha=pin,
                    workflow_ref=REPO+"/"+ENTRY+"@refs/heads/main",
                    sub="repo:"+REPO+":ref:refs/heads/main", run_id=api.required("GITHUB_RUN_ID"))
    require(all(c.get(k)==v for k,v in expected.items()) and not c.get("environment"))
    require(c["event_name"] == api.required("GITHUB_EVENT_NAME"))
    require(c["event_name"] == "schedule" or
            (c["event_name"] == "workflow_dispatch" and c["actor_id"] == "26742"))
    now = time.time()
    require(now < c["exp"] <= now+900 and now-300 <= c["iat"] <= now+30)


def current(sha):
    head = api.request("GET", URL+"/git/ref/heads/main", api.required("GH_TOKEN"))
    require(head["object"]["sha"] == sha)


def reader(sha):
    pin = api.required("SHARED_DELIVERY_REVISION")
    url = api.required("ACTIONS_ID_TOKEN_REQUEST_URL")
    require(re.fullmatch(r"https://[a-zA-Z0-9.-]+\.actions\.githubusercontent\.com/[^#]+",url))
    jwt = api.request("GET", url+("&" if "?" in url else "?")+urlencode({"audience":api.INFISICAL}),
                      api.required("ACTIONS_ID_TOKEN_REQUEST_TOKEN"))["value"]
    claims = jwt.split(".")[1]
    verify(json.loads(base64.urlsafe_b64decode(claims+"="*(-len(claims)%4))), pin, sha)
    current(sha)
    wf = api.request("GET", URL+"/contents/"+ENTRY+"?ref="+sha, api.required("GH_TOKEN"))
    source = base64.b64decode(wf["content"]).decode()
    require(source.count(TRUST+pin) == 1 and
            digest(source.replace(TRUST+pin,TRUST+"PIN")) == POLICY["caller"])
    session = api.request("POST", api.INFISICAL+"/api/v1/auth/oidc-auth/login",
                          payload={"identityId":IDENTITY, "jwt":jwt})["accessToken"]
    name = "CV_SYNC_APP_PRIVATE_KEY"
    params = urlencode(dict(projectId=PROJECT, environment="prod", secretPath="/", type="shared",
                            viewSecretValue="true", includeImports="false", expandSecretReferences="false"))
    row = api.request("GET", api.INFISICAL+"/api/v4/secrets/"+name+"?"+params, session)["secret"]
    require(row["secretKey"]==name and row["workspace"]==PROJECT and row["environment"]=="prod"
            and row["type"]=="shared")
    return row["secretValue"]


def app_token(client, key):
    # The private key and signed JWT travel only in anonymous pipes.
    js = """
    const [client,key] = JSON.parse(require("node:fs").readFileSync(0,"utf8"));
    const enc = x => Buffer.from(JSON.stringify(x)).toString("base64url");
    const now = Math.floor(Date.now()/1000);
    const msg = enc({alg:"RS256",typ:"JWT"})+"."+enc({iss:client,iat:now-60,exp:now+300});
    process.stdout.write(msg+"."+require("node:crypto").sign("RSA-SHA256",
      Buffer.from(msg), key).toString("base64url"));
    """
    jwt = subprocess.run(["node","-e",js],input=json.dumps([client,key]),env={"PATH":os.environ["PATH"]},
                         text=True,capture_output=True,check=True,timeout=10).stdout
    inst = api.request("GET",URL+"/installation",jwt)
    require(inst["account"]["id"]==26742 and inst["app_slug"]=="tsilva-cv-data-sync"
            and inst["repository_selection"]=="selected" and type(inst["id"]) is int)
    scope = {"contents":"write","pull_requests":"write","checks":"read"}
    return api.request("POST",api.GITHUB+"/app/installations/"+str(inst["id"])+"/access_tokens",
                       jwt,dict(repository_ids=[int(RID)],permissions=scope))["token"]


def scoped(token):
    result = api.request("GET",api.GITHUB+"/installation/repositories",token)
    require(result["total_count"]==1 and result["repositories"][0]["id"]==int(RID))


def main():
    data = unpack(api.required("CV_PACKAGE"))
    sha = api.required("GITHUB_SHA")
    client = api.required("CLIENT_ID")
    require(digest(client)==POLICY["client"])
    token = app_token(client,reader(sha))
    try:
        scoped(token)
        current(sha)
        mode = api.required("VERIFY_ONLY")
        require(mode in ("true", "false"))
        if mode == "false":
            publish(token,sha,data)
        else:
            print("Verified data, caller and App repository access without publication.")
    finally:
        api.request("DELETE",api.GITHUB+"/installation/token",token,read_json=False)


def validate_pr(pr, sha, head):
    require(pr["base"]["sha"]==sha and pr["base"]["ref"]=="main" and
            pr["head"]["sha"]==head and pr["head"]["ref"]==BRANCH and
            pr["state"]=="open" and not pr["draft"] and pr["user"]["login"]=="tsilva-cv-data-sync[bot]"
            and pr["title"]==TITLE and pr["head"]["repo"]["id"]==int(RID))


def ready(checks, statuses):
    require(checks["total_count"]==len(checks["check_runs"])<100)
    require(statuses["total_count"]==len(statuses["statuses"])<100)
    success = set()
    for c in checks["check_runs"]:
        if c["status"]=="completed":
            require(c["conclusion"] in ("success","skipped","neutral"))
            if c["conclusion"]=="success" and c["app"]["slug"]=="github-actions":
                success.add(c["name"])
    require(not any(s["state"] in ("failure","error") for s in statuses["statuses"]))
    return CHECKS <= success


def publish(token,sha,data):
    def get(path):
        return api.request("GET",URL+path,token)

    def write(method,path,body):
        current(sha)
        return api.request(method,URL+path,token,body)

    def inspect(num,head):
        pr = get("/pulls/"+str(num))
        validate_pr(pr,sha,head)
        changed = get("/pulls/"+str(num)+"/files?per_page=10")
        require(0 < pr["changed_files"]==len(changed)<=len(FILES)
                and all(f["filename"] in FILES and f["status"]=="modified" for f in changed))

    base = get("/git/commits/"+sha)["tree"]["sha"]
    tree = get("/git/trees/"+base+"?recursive=1")
    require(not tree["truncated"])
    existing = {x["path"]:x for x in tree["tree"] if x["path"] in FILES}
    require(set(existing)==FILES and all(x["type"]=="blob" and x["mode"]=="100644"
                                          for x in existing.values()))
    updated = []
    for name in sorted(FILES):
        value = data[name].encode()
        oid = hashlib.sha1(b"blob "+str(len(value)).encode()+b"\x00"+value).hexdigest()
        if existing[name]["sha"]!=oid:
            updated.append(dict(path=name, type="blob", mode="100644", content=data[name]))
    if not updated:
        print("Generated data already matches main.")
        return
    prs = get("/pulls?state=open&base=main&head=tsilva:"+BRANCH)
    require(len(prs)<=1)
    parents = [sha]
    refs = get("/git/matching-refs/heads/"+BRANCH)
    previous_refs = [r["object"]["sha"] for r in refs if r["ref"]=="refs/heads/"+BRANCH]
    require(len(previous_refs)<=1)
    if prs:
        previous = prs[0]["head"]["sha"]
        number = prs[0]["number"]
        require(previous_refs == [previous])
        inspect(number, previous)
        parents.append(previous)
    elif previous_refs:
        # Never force-push or remove a branch another actor may have changed.
        previous = previous_refs[0]
        closed = get("/pulls?state=closed&base=main&head=tsilva:"+BRANCH+"&per_page=1")
        require(len(closed)==1 and closed[0]["merged_at"] and
                closed[0]["head"]["sha"]==previous and
                closed[0]["head"]["repo"]["id"]==int(RID) and
                closed[0]["user"]["login"]=="tsilva-cv-data-sync[bot]")
        parents.append(previous)
    newtree = write("POST","/git/trees",dict(base_tree=base, tree=updated))
    head = write("POST","/git/commits",dict(message=TITLE,tree=newtree["sha"],parents=parents))["sha"]
    require(re.fullmatch("[a-f0-9]{40}",head))
    if prs:
        inspect(number,previous)
        write("PATCH","/git/refs/heads/"+BRANCH,dict(sha=head,force=False))
    elif previous_refs:
        write("PATCH","/git/refs/heads/"+BRANCH,dict(sha=head,force=False))
    else:
        write("POST","/git/refs",dict(ref="refs/heads/"+BRANCH,sha=head))
    if not prs:
        pr = write("POST","/pulls",dict(title=TITLE,head=BRANCH,base="main",body=POLICY["body"]))
        number = pr["number"]
    for _ in range(40):
        current(sha)
        inspect(number,head)
        route = "/commits/"+head
        if ready(get(route+"/check-runs?per_page=100"), api.request(
                "GET",URL+route+"/status?per_page=100",api.required("GH_TOKEN"))):
            inspect(number,head)
            result = write("PUT","/pulls/"+str(number)+"/merge",dict(sha=head,merge_method="squash"))
            require(result["merged"] is True)
            print("Merged the verified generated data.")
            return
        time.sleep(30)
    raise RuntimeError("Revision checks did not pass")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("CV publication failed. Check the pinned caller, App installation and sync checks.")
