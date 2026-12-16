import base64
import gzip
import json
import os
import time
import unittest
from unittest.mock import patch

import cv_sync as cv


def package(data):
    return base64.b64encode(gzip.compress(json.dumps(data).encode())).decode()


class CVTests(unittest.TestCase):
    def setUp(self):
        self.data = {n: ("text" if n.endswith("md") else "{}") for n in cv.FILES}
        self.pin, self.sha = "a"*40, "b"*40
        self.env = {"GITHUB_RUN_ID":"1", "GITHUB_EVENT_NAME":"workflow_dispatch",
                    "VERIFY_ONLY":"true", "CV_PACKAGE":package(self.data), "GITHUB_SHA":self.sha,
                    "CLIENT_ID":"synthetic"}

    def test_exact_package(self):
        self.assertEqual(cv.unpack(package(self.data)),self.data)
        for data in [{}, self.data|{"../extra":"x"},self.data|{"CV.md":"x"*1500001},
                     self.data|{"web/src/data/cv-data.json":"invalid"}]:
            with self.assertRaises(ValueError):
                cv.unpack(package(data))

    def test_caller(self):
        c = dict(iss="https://token.actions.githubusercontent.com",aud=cv.api.INFISICAL,
                 repository=cv.REPO,repository_id=cv.RID,repository_owner_id="26742",
                 runner_environment="github-hosted",run_attempt="1",ref="refs/heads/main",
                 sha=self.sha,workflow_sha=self.sha,job_workflow_ref=cv.TRUST+self.pin,
                 job_workflow_sha=self.pin,workflow_ref=cv.REPO+"/"+cv.ENTRY+"@refs/heads/main",
                 sub="repo:"+cv.REPO+":ref:refs/heads/main",run_id="1",
                 event_name="workflow_dispatch",actor_id="26742",iat=time.time(),exp=time.time()+180)
        with patch.dict(os.environ,self.env,clear=True):
            cv.verify(c,self.pin,self.sha)
            for k,v in dict(repository_id="2",runner_environment="self-hosted",run_attempt="2",
                            workflow_ref="wrong",job_workflow_ref=cv.TRUST+"main",environment="Production",
                            actor_id="1",ref="refs/tags/v1",exp=0,event_name="pull_request").items():
                with self.subTest(field=k),self.assertRaises(ValueError):
                    cv.verify(c|{k:v},self.pin,self.sha)

    def test_verify_only_revokes_on_both_paths(self):
        for count in (1,2):
            with patch.dict(os.environ,self.env,clear=True), \
                    patch.dict(cv.POLICY,{"client":cv.digest("synthetic")}), \
                    patch.object(cv,"reader",return_value="fixture"), \
                    patch.object(cv,"current"),patch.object(cv,"app_token",return_value="fixture"), \
                    patch.object(cv,"publish") as publish,patch.object(cv.api,"request",side_effect=[
                        {"total_count":count,"repositories":[{"id":int(cv.RID)}]},{}]) as req:
                if count==1:
                    cv.main()
                else:
                    with self.assertRaises(ValueError):
                        cv.main()
                publish.assert_not_called()
                self.assertEqual(req.call_args.args[:2],("DELETE",cv.api.GITHUB+"/installation/token"))

    def test_no_op_has_no_writes(self):
        entries = []
        for name,value in self.data.items():
            raw = value.encode()
            sha = cv.hashlib.sha1(b"blob "+str(len(raw)).encode()+b"\x00"+raw).hexdigest()
            entries.append(dict(path=name,type="blob",mode="100644",sha=sha))
        with patch.object(cv.api,"request",side_effect=[
                {"tree":{"sha":self.sha}},{"truncated":False,"tree":entries}]) as req:
            cv.publish("fixture",self.sha,self.data)
        self.assertTrue(all(c.args[0]=="GET" for c in req.call_args_list))

    def test_required_checks(self):
        runs = [dict(name=n,status="completed",conclusion="success",app={"slug":"github-actions"})
                for n in cv.CHECKS]
        checks = {"total_count":3,"check_runs":runs}
        statuses = {"total_count":0,"statuses":[]}
        self.assertTrue(cv.ready(checks,statuses))
        runs[0]["app"]["slug"]="another-app"
        self.assertFalse(cv.ready(checks,statuses))
        runs[0]["conclusion"]="failure"
        with self.assertRaises(ValueError):
            cv.ready(checks,statuses)
