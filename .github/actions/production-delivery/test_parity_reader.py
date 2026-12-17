import datetime
import json
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit, parse_qs

import parity_reader as reader


class TestParity(unittest.TestCase):
    def test_cross_product(self):
        pin,sha,run = "a"*40,"b"*40,"123"
        for rid,cfg in reader.POLICY.items():
            repo = cfg["repo"]
            for name in cfg["callers"]:
                path = ".github/workflows/"+name
                ref = "refs/heads/"+cfg["branch"]
                c = dict(iss="https://token.actions.githubusercontent.com",aud=reader.api.INFISICAL,
                         repository=repo,repository_id=rid,repository_owner_id="26742",
                         runner_environment="github-hosted",run_attempt="1",ref=ref,
                         sha=sha,workflow_sha=sha,job_workflow_ref=reader.TRUST+pin,
                         job_workflow_sha=pin,actor_id="26742",event_name="workflow_dispatch",run_id=run,
                         environment=cfg["environment"],workflow_ref=repo+"/"+path+"@"+ref,
                         sub="repo:"+repo.replace("tsilva/","tsilva@26742/")+"@"+rid+":environment:"+cfg["environment"],
                         iat=time.time(),exp=time.time()+180)
                self.assertEqual(reader.check(c,pin,sha,rid,run),path)
                for other in reader.POLICY:
                    if other!=rid:
                        with self.assertRaises(ValueError):
                            reader.check(c,pin,sha,other,run)
                for k,v in dict(repository_id="2",runner_environment="self-hosted",run_attempt="2",
                                workflow_ref="wrong",job_workflow_ref=reader.TRUST+"main",
                                environment="Production",actor_id="1",ref="refs/tags/v1",exp=0,
                                event_name="pull_request",sub="wrong",run_id="99").items():
                    with self.subTest(k=k),self.assertRaises(ValueError):
                        reader.check(c|{k:v},pin,sha,rid,run)
                if name=="release.yml":
                    tag = "refs/tags/v1.0.1.post77"
                    push = c|dict(ref=tag,event_name="push",workflow_ref=repo+"/"+path+"@"+tag)
                    self.assertEqual(reader.check(push,pin,sha,rid,run),path)

    def test_cryptographic_subject(self):
        uri="https://github.com/x/y/actions/runs/1/attempts/1"
        subject=dict(name="parity-"+"A"*43,digest={"sha256":reader.digest("context")})
        result=[dict(verificationResult=dict(signature=dict(certificate=dict(runInvocationURI=uri)),
                                             statement=dict(subject=[subject])))]
        self.assertEqual(reader.recipient(result,"x/y","1","context"),"A"*43)
        for args in [("x/z","1","context"),("x/y","2","context"),("x/y","1","other")]:
            with self.assertRaises(ValueError):
                reader.recipient(result,*args)
        with self.assertRaises(ValueError):
            reader.recipient(result*2,"x/y","1","context")

    def test_scope_and_integrity(self):
        root=Path(__file__).parents[1]
        assets=json.loads((root/"parity-inputs/assets.json").read_text())
        self.assertEqual({x["project"] for x in reader.POLICY.values()}, {reader.SIGNER})
        for rid,cfg in reader.POLICY.items():
            self.assertEqual(cfg["assets"],assets[rid])
            self.assertEqual(len(cfg["assets"]),1 if cfg["environment"]=="oracle" else 2)
            for asset in cfg["assets"]:
                now=datetime.datetime(2025,1,1,tzinfo=datetime.timezone.utc)
                url=reader.presign("example.invalid","/private/"+asset["object_key"],"test","fixture",now)
                self.assertNotIn("fixture",url)
                self.assertEqual(parse_qs(urlsplit(url).query)["X-Amz-Expires"],["90"])

    def test_oracle_cannot_extend_the_shared_signer(self):
        rid = "1297715464"
        cfg = reader.POLICY[rid]
        other = reader.POLICY["1181871073"]
        with patch.object(reader, "digest", return_value=reader.ACCOUNT_HASH):
            self.assertEqual(reader.scope(rid, cfg, "fixture", "roms-private"), (reader.BREAKOUT,))
        for change in (dict(project="other"), dict(environment="parity"), dict(account="other"),
                       dict(bucket="other"), dict(assets=other["assets"]), dict(assets=cfg["assets"]*2),
                       dict(assets=[dict(object_key="../other")])):
            with self.subTest(field=next(iter(change))), patch.dict(reader.POLICY, {rid:cfg | change}), \
                    patch.object(reader.api, "required", side_effect=[
                        "a"*40, "b"*40, rid, "123", "fixture", "roms-private"]), \
                    patch.object(reader, "digest", return_value=reader.ACCOUNT_HASH), \
                    patch.object(reader, "identity") as login, patch.object(reader, "read_pair") as read, \
                    patch.object(reader, "presign") as sign, self.assertRaisesRegex(SystemExit, "at caller"):
                reader.main()
            login.assert_not_called()
            read.assert_not_called()
            sign.assert_not_called()

    def test_no_read_until_proof(self):
        with patch.object(reader.api,"required",side_effect=[
                "a"*40,"b"*40,"1297715464","123","fixture","roms-private"]), \
                patch.object(reader,"digest",return_value=reader.POLICY["1297715464"]["account"]), \
                patch.object(reader,"identity",return_value=("test","ref","token")), \
                patch.object(reader,"reviewed"),patch.object(reader,"attest",side_effect=ValueError), \
                patch.object(reader,"read_pair") as read,self.assertRaises(SystemExit):
            reader.main()
        read.assert_not_called()
