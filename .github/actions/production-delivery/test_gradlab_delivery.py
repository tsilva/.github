import json
import os
import time
import unittest
from unittest.mock import patch

import gradlab_delivery as delivery
from gradlab import retirement


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        self.rev = "a"*40
        self.sha = "b"*40
        self.req = dict(runtime_image_ref="docker:ghcr.io/tsilva/gradlab/gradlab-train@sha256:"+"c"*64,
                        runtime_build_source_sha=self.sha,source_sha=self.sha,runtime_input_sha256="d"*64,
                        protected_modal_apps_json="[]",deploy_required=True,cleanup_authorized=False,
                        verify_only=False)

    def test_request(self):
        delivery.validate(self.req)
        for k,bad in dict(runtime_image_ref="docker:ghcr.io/fork/user@sha256:"+"e"*64,
                          source_sha="main",verify_only=True,cleanup_authorized="yes",
                          protected_modal_apps_json="[1]",runtime_input_sha256="x").items():
            with self.subTest(field=k),self.assertRaises(ValueError):
                delivery.validate(self.req|{k:bad})

    def test_caller(self):
        c = dict(iss="https://token.actions.githubusercontent.com",aud=delivery.api.INFISICAL,
                 repository=delivery.REPO,repository_id=delivery.REPOSITORY_ID,repository_owner_id="26742",
                 runner_environment="github-hosted",run_attempt="1",ref="refs/heads/main",
                 sha=self.sha,workflow_sha=self.sha,job_workflow_ref=delivery.TRUST+self.rev,
                 job_workflow_sha=self.rev,actor_id="26742",event_name="workflow_dispatch",run_id="1",
                 sub="repo:tsilva@26742/gradlab@1265171001:ref:refs/heads/main",iat=time.time(),exp=time.time()+180)
        with patch.dict(os.environ,{"GITHUB_RUN_ID":"1"},clear=True):
            for name in delivery.POLICY:
                c["workflow_ref"]=delivery.REPO+"/.github/workflows/"+name+"@refs/heads/main"
                mode = name==delivery.VERIFY
                self.assertEqual(delivery.check_claims(c,self.rev,self.sha,mode),name)
                with self.assertRaises(ValueError):
                    delivery.check_claims(c,self.rev,self.sha,not mode)
                for k,v in dict(repository_id="2",runner_environment="self-hosted",run_attempt="2",
                                workflow_ref="wrong",job_workflow_ref=delivery.TRUST+"main",
                                environment="Production",actor_id="1",ref="refs/tags/v1",exp=0,
                                event_name="pull_request").items():
                    with self.subTest(k=k),self.assertRaises(ValueError):
                        delivery.check_claims(c|{k:v},self.rev,self.sha,mode)

    def test_receipt_reconstruction(self):
        result = dict(self.req, app_name="gradlab-eval-v3-"+self.sha[:12],
                      source_deployment=self.sha,schema_version=7,presigned_object_transport=True,
                      train_config_contract_sha256="c"*64,unknown="sensitive fixture")
        with patch.dict(os.environ,{"GITHUB_RUN_ID":"1"},clear=True):
            self.assertNotIn("sensitive fixture",json.dumps(delivery.receipt(self.req,result)))
            with self.assertRaises(ValueError):
                delivery.receipt(self.req,result|{"runtime_input_sha256":"a"*64})

    def test_verify_only(self):
        req = self.req|dict(verify_only=True, deploy_required=False)
        with patch.dict(os.environ, {"GITHUB_SHA":self.sha,"REQUEST":json.dumps(req,indent=2)},clear=True), \
                patch.object(delivery,"read_keys",return_value={"synthetic":"fixture"}), \
                patch.object(delivery,"current"),patch.object(delivery.subprocess,"run") as client:
            client.return_value.stdout="verified"
            delivery.main()
            self.assertNotIn("fixture",str(client.call_args.args))
            self.assertEqual(client.call_args.kwargs["env"],{"PATH":"/usr/bin:/bin"})
            self.assertIn("nobody",client.call_args.args[0])

    def test_retirement_scope(self):
        rows = [dict(state="deployed",description="gradlab-eval-v3-"+s,app_id=s,created_at=s,
                     tasks=1 if s=="busy" else 0) for s in ("busy","protected","target","idle")]
        plan=retirement.plan_modal_app_retirements({"gradlab-eval":rows},protected_app_names={
            "gradlab-eval-v3-protected"},target_app_name="gradlab-eval-v3-target",workspace_limit=4,reserve=1)
        self.assertEqual([x.app_id for x in plan],["idle"])
