"""Issue only an encrypted download grant to an attested, same-run key."""

import base64
import datetime
import hashlib
import hmac
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import quote, urlencode, urlsplit

import production_delivery as api

POLICY = json.loads(Path(__file__).with_name("parity.json").read_text())
TRUST = "tsilva/.github/.github/workflows/parity-reader.yml@"
RECEIVER = "tsilva/.github/.github/actions/parity-inputs@"
IDENTITY = "672c01c3-c025-40f9-b89b-5abcc03e8261"
KEYS = ("R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY")
SIGNER = "1558f6ea-b456-4990-96bf-a4066d315f41"
ACCOUNT_HASH = "26ce56bfba83d08da932ff70205a9f53a1ad645d272a992623f306e30dd988f4"
BREAKOUT = "atari2600/Breakout-Atari2600-v0/rom.a26"
OBJECTS = {
    "1181871073": ("parity", ("nes/SuperMarioBros-Nes-v0/rom.nes", BREAKOUT)),
    "1297715464": ("oracle", (BREAKOUT,)),
}


def require(ok):
    if not ok:
        raise ValueError("Rejected")


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def check(c, pin, sha, rid, run):
    cfg = POLICY[rid]
    require(all(re.fullmatch("[0-9a-f]{40}", x) for x in (pin,sha)))
    require(re.fullmatch("[0-9]+", run))
    ref = c["ref"]
    tag = c["event_name"]=="push" and cfg["branch"]=="turbo" and re.fullmatch(
        r"refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(?:\.post[0-9]+)?",ref)
    require(tag or (c["event_name"]=="workflow_dispatch" and ref=="refs/heads/"+cfg["branch"]))
    repo = cfg["repo"]
    expected = dict(iss="https://token.actions.githubusercontent.com",aud=api.INFISICAL,
                    repository=repo,repository_id=rid,repository_owner_id="26742",
                    runner_environment="github-hosted",run_attempt="1",sha=sha,workflow_sha=sha,
                    job_workflow_ref=TRUST+pin,job_workflow_sha=pin,actor_id="26742",run_id=run,
                    environment=cfg["environment"],
                    sub="repo:"+repo.replace("tsilva/","tsilva@26742/")+"@"+rid+":environment:"+cfg["environment"])
    require(all(c.get(k)==v for k,v in expected.items()))
    now = time.time()
    require(now < c["exp"] <= now+900 and now-300 <= c["iat"] <= now+30)
    for name in cfg["callers"]:
        path = ".github/workflows/"+name
        if c["workflow_ref"]==repo+"/"+path+"@"+ref:
            require(not tag or name=="release.yml")
            return path
    raise ValueError("Unknown caller")


def identity(pin, sha, rid, run):
    url = api.required("ACTIONS_ID_TOKEN_REQUEST_URL")
    host = urlsplit(url)
    require(host.scheme=="https" and host.hostname.endswith(".actions.githubusercontent.com"))
    jwt = api.request("GET",url+("&" if host.query else "?")+urlencode({"audience":api.INFISICAL}),
                      api.required("ACTIONS_ID_TOKEN_REQUEST_TOKEN"))["value"]
    claims = jwt.split(".")[1]
    c = json.loads(base64.urlsafe_b64decode(claims+"="*(-len(claims)%4)))
    return check(c,pin,sha,rid,run), c["ref"], jwt


def reviewed(cfg, path, sha, pin):
    root = api.GITHUB+"/repos/"+cfg["repo"]
    token = api.required("GH_TOKEN")
    head = api.request("GET",root+"/git/ref/heads/"+cfg["branch"],token)
    require(head["object"]["sha"]==sha)
    wf = api.request("GET",root+"/contents/"+path+"?ref="+sha,token)
    require(wf["type"]=="file" and wf["encoding"]=="base64")
    data = base64.b64decode(wf["content"]).decode()
    for prefix in (TRUST,RECEIVER):
        require(data.count(prefix+pin)==1)
        data = data.replace(prefix+pin,prefix+"PIN")
    require(digest(data)==cfg["callers"][Path(path).name])


def recipient(verified, repo, run, ctx):
    require(len(verified)==1)
    result = verified[0]["verificationResult"]
    uri = "https://github.com/"+repo+"/actions/runs/"+run+"/attempts/1"
    require(result["signature"]["certificate"]["runInvocationURI"]==uri)
    subject, = result["statement"]["subject"]
    require(subject["digest"]["sha256"]==digest(ctx))
    match = re.fullmatch("parity-([A-Za-z0-9_-]{43})",subject["name"])
    require(match)
    return match[1]


def attest(repo, path, sha, ref, run, ctx):
    challenge = Path("parity-challenge")
    challenge.write_text(ctx)
    command = ["gh","attestation","verify",str(challenge),"--repo",repo,
               "--signer-workflow",repo+"/"+path,"--signer-digest",sha,"--source-digest",sha,
               "--source-ref",ref,"--deny-self-hosted-runners","--format","json"]
    env = {"GH_TOKEN":api.required("GH_TOKEN"),"PATH":os.environ["PATH"],"HOME":os.environ["HOME"]}
    end = time.monotonic()+1200
    while time.monotonic()<end:
        result = subprocess.run(command,env=env,capture_output=True,timeout=45)
        if result.returncode==0:
            return recipient(json.loads(result.stdout),repo,run,ctx)
        time.sleep(8)
    raise RuntimeError("Attestation unavailable")


def scope(rid, cfg, account, bucket):
    environment, objects = OBJECTS[rid]
    require(cfg["project"] == SIGNER and cfg["environment"] == environment)
    require(digest(account) == cfg["account"] == ACCOUNT_HASH)
    require(bucket == cfg["bucket"] == "roms-private")
    require(tuple(obj["object_key"] for obj in cfg["assets"]) == objects)
    return objects


def read_pair(jwt):
    token = api.request("POST",api.INFISICAL+"/api/v1/auth/oidc-auth/login",
                        payload={"identityId":IDENTITY,"jwt":jwt})["accessToken"]
    query = urlencode(dict(projectId=SIGNER,environment="prod",secretPath="/",type="shared",
                           viewSecretValue="true",includeImports="false",expandSecretReferences="false"))
    values = []
    for key in KEYS:
        row = api.request("GET",api.INFISICAL+"/api/v4/secrets/"+key+"?"+query,token)["secret"]
        require(row["secretKey"]==key and row["workspace"]==SIGNER and row["environment"]=="prod"
                and row["type"]=="shared" and re.fullmatch("[!-~]{1,2048}",row["secretValue"]))
        values.append(row["secretValue"])
    return values


def presign(host, path, key, secret, now):
    stamp = now.strftime("%Y%m%dT%H%M%SZ")
    scope = stamp[:8]+"/auto/s3/aws4_request"
    args = {"X-Amz-Algorithm":"AWS4-HMAC-SHA256","X-Amz-Credential":key+"/"+scope,
            "X-Amz-Date":stamp,"X-Amz-Expires":"90","X-Amz-SignedHeaders":"host"}
    query = urlencode(sorted(args.items()),quote_via=quote)
    canonical = "\n".join(["GET",path,query,"host:"+host+"\n","host","UNSIGNED-PAYLOAD"])
    message = "\n".join(["AWS4-HMAC-SHA256",stamp,scope,digest(canonical)])
    signing = ("AWS4"+secret).encode()
    for component in scope.split("/"):
        signing = hmac.digest(signing,component.encode(),"sha256")
    signature = hmac.digest(signing,message.encode(),"sha256").hex()
    return "https://"+host+path+"?"+query+"&X-Amz-Signature="+signature


def main():
    stage = "caller"
    try:
        pin,sha,rid,run = [api.required(n) for n in ("SHARED_DELIVERY_REVISION","GITHUB_SHA",
                                                      "GITHUB_REPOSITORY_ID","GITHUB_RUN_ID")]
        cfg = POLICY[rid]
        account = api.required("R2_ACCOUNT_ID")
        objects = scope(rid, cfg, account, api.required("R2_BUCKET"))
        path,ref,_ = identity(pin,sha,rid,run)
        reviewed(cfg,path,sha,pin)
        ctx = "/".join(["parity-v1",rid,run,"1",sha])
        stage = "recipient attestation"
        key = attest(cfg["repo"],path,sha,ref,run,ctx)
        stage = "reauthorization"
        current,current_ref,jwt = identity(pin,sha,rid,run)
        require(current==path and current_ref==ref)
        reviewed(cfg,path,sha,pin)
        stage = "fixed source"
        access,secret = read_pair(jwt)
        stage = "encryption"
        now = datetime.datetime.now(datetime.timezone.utc)
        urls = [presign(account+".r2.cloudflarestorage.com","/"+cfg["bucket"]+"/"+key_path,
                        access,secret,now) for key_path in objects]
        module = Path(__file__).resolve().parents[1]/"parity-inputs/envelope.mjs"
        js = """import {readFileSync} from 'node:fs';
          import {seal} from '"""+module.as_uri()+"""';
          process.stdout.write(seal(...JSON.parse(readFileSync(0,'utf8'))));"""
        encrypted = subprocess.run(["node","--input-type=module","-e",js],input=json.dumps([key,ctx,urls]),
                                   env={"PATH":os.environ["PATH"]},text=True,capture_output=True,
                                   timeout=15,check=True).stdout
        require(re.fullmatch(r"[a-zA-Z0-9_-]{43}\.[a-zA-Z0-9_-]{16}\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]{22}",encrypted))
        with open("envelope","x") as f:
            f.write(encrypted)
        print("Verified the same-run receiver and sealed the fixed object grants.")
    except Exception:
        sys.exit("Parity authorization failed at "+stage+".")


if __name__=="__main__":
    main()
