import os
import time
import unittest
from unittest.mock import patch

import automation_import as imp


class ImportTests(unittest.TestCase):
    def setUp(self):
        self.pin, self.sha = "a"*40, "b"*40
        self.cv, self.lab, self.stable, self.br = imp.PROJECTS.values()
        self.env = {"GITHUB_RUN_ID": "123", "GITHUB_SHA": self.sha}

    def claims(self, rid, cfg):
        branch = "refs/heads/" + cfg["branch"]
        context = "environment:" + cfg["environment"] if cfg["environment"] else "ref:" + branch
        return dict(sub="repo:" + cfg["repo"] + ":" + context, runner_environment="github-hosted",
                    iss="https://token.actions.githubusercontent.com", aud=imp.api.INFISICAL,
                    actor_id="26742", event_name="workflow_dispatch", run_attempt="1",
                    repository=cfg["repo"], repository_id=rid, repository_owner_id="26742",
                    job_workflow_ref=imp.trusted(cfg)+self.pin, job_workflow_sha=self.pin,
                    workflow_ref=cfg["repo"]+"/"+imp.CALLER+"@"+branch, ref=branch,
                    sha=self.sha, workflow_sha=self.sha, run_id="123", iat=time.time(),
                    exp=time.time()+180, environment=cfg["environment"])

    def test_isolation(self):
        for rid,cfg in imp.PROJECTS.items():
            with patch.dict(os.environ, self.env | {"GITHUB_REPOSITORY_ID":rid}, clear=True):
                c = self.claims(rid,cfg)
                self.assertEqual(imp.verify_claims(c,self.pin,self.sha),cfg)
                immutable = c["sub"].replace("tsilva/", "tsilva@26742/").replace(
                    cfg["repo"].split("/")[1]+":", cfg["repo"].split("/")[1]+"@"+rid+":")
                self.assertEqual(imp.verify_claims(c|{"sub":immutable},self.pin,self.sha),cfg)
                wrong = self.cv if cfg["environment"] else self.br
                with self.assertRaises(ValueError):
                    imp.verify_claims(c|{"job_workflow_ref":imp.trusted(wrong)+self.pin},self.pin,self.sha)
                for other, entry in imp.PROJECTS.items():
                    if other != rid:
                        with self.assertRaises(ValueError):
                            imp.verify_claims(self.claims(other,entry),self.pin,self.sha)
                for k, bad in dict(actor_id="1",repository_id="1",repository="fork/test",
                                   workflow_ref="wrong",job_workflow_ref=imp.TRUSTED+"main",
                                   job_workflow_sha=self.sha,workflow_sha=self.pin,
                                   run_attempt="2",run_id="91",environment="Production",
                                   ref="refs/heads/feature",event_name="pull_request",
                                   exp=0,iat=0,sub="wrong",runner_environment="self-hosted",iss="wrong",aud="wrong").items():
                    with self.subTest(field=k),self.assertRaises(ValueError):
                        imp.verify_claims(c|{k:bad},self.pin,self.sha)

    def test_caller_has_no_inherited_secrets(self):
        for cfg in imp.PROJECTS.values():
            wf=imp.caller(cfg,self.pin)
            self.assertNotIn("inherit",wf)
            self.assertEqual(wf.count("secrets."),len(cfg["keys"]))
            self.assertIn(imp.trusted(cfg)+self.pin,wf)

    def test_environment_inputs_required_and_explicit(self):
        from pathlib import Path
        wf = (Path(imp.__file__).parents[2] / "workflows/automation-import.yml").read_text()
        header = wf.split("jobs:", 1)[0]
        self.assertEqual(header.count("required: true"), 2)
        self.assertNotIn("inputs:", header)
        for rid,cfg in imp.PROJECTS.items():
            for name in cfg["keys"]:
                self.assertEqual(name in header, bool(cfg["environment"]))
                self.assertIn(name+": ${{ secrets."+name+" }}",imp.caller(cfg,self.pin))
                with patch.dict(os.environ, {"GITHUB_REPOSITORY_ID":rid,
                                **{k: "synthetic" for k in cfg["keys"]}, name: ""}, clear=True), \
                        patch.object(imp,"login") as login, self.assertRaisesRegex(
                            SystemExit, "source validation"):
                    imp.main()
                login.assert_not_called()

    def test_stage_error_never_includes_exception_text(self):
        rid = next(iter(imp.PROJECTS))
        with patch.dict(os.environ, {"GITHUB_REPOSITORY_ID":rid,
                        "CV_SYNC_APP_PRIVATE_KEY":"fixture"}, clear=True), \
                patch.object(imp,"login",side_effect=RuntimeError("sensitive fixture")), \
                self.assertRaises(SystemExit) as result:
            imp.main()
        self.assertIn("authentication", str(result.exception))
        self.assertNotIn("sensitive fixture", str(result.exception))

    def test_single_workload_job_and_exact_sources(self):
        from pathlib import Path
        import re
        workflow = (Path(imp.__file__).parents[2] / "workflows/automation-import.yml").read_text()
        workflow += (Path(imp.__file__).parents[2] / "workflows/automation-repository-import.yml").read_text().split("jobs:\n")[1]
        jobs = re.split(r"^  [a-z]+:\n", workflow.split("jobs:\n")[1], flags=re.M)[1:]
        self.assertEqual(len(jobs), len(imp.PROJECTS))
        self.assertEqual(len({c["project"] for c in imp.PROJECTS.values()}), len(jobs))
        for rid, cfg in imp.PROJECTS.items():
            (job,) = [j for j in jobs if "github.repository_id == '" + rid + "'" in j]
            self.assertIn(cfg["repo"] + "/" + imp.CALLER + "@refs/heads/" + cfg["branch"], job)
            self.assertEqual(re.findall(r"secrets\.([A-Z_0-9]+)", job), cfg["keys"])
            self.assertEqual(re.findall(r"^    environment: (.+)$", job, re.M),
                             [cfg["environment"]] if cfg["environment"] else [])
            self.assertEqual(job.count("repository: tsilva/.github"), 1)
            self.assertEqual(job.count("uses:"), 1)
            self.assertNotIn("inputs.", job)

    def test_refuse_new_head_before_creation(self):
        with patch.dict(os.environ, self.env | {"GH_TOKEN":"fixture",
                        "CV_SYNC_APP_PRIVATE_KEY":"fixture"}), patch.object(
                        imp.api,"request",side_effect=[{"secrets":[]},{"object":{"sha":"c"*40}}]
                        ) as req, self.assertRaises(ValueError):
            imp.transfer(self.cv,"fixture",imp.inputs(self.cv))
        self.assertEqual([c.args[0] for c in req.call_args_list], ["GET","GET"])

    def test_exact_caller_contents(self):
        with patch.dict(os.environ,{"GH_TOKEN":"fixture","SHARED_DELIVERY_REVISION":self.pin}), \
                patch.object(imp.api,"request",side_effect=[
                    {"object":{"sha":self.sha}},
                    {"type":"file","encoding":"base64","content":"ZmFrZQ=="},
                ]),self.assertRaises(ValueError):
            imp.verify_head(self.cv,self.sha)

    def test_create_once(self):
        for cfg in imp.PROJECTS.values():
            values={k:("synthetic\nfixture\n" if cfg is self.cv else "fixture") for k in cfg["keys"]}
            def record(k):
                return {"secret":{"secretKey":k,"secretValue":values[k],"workspace":cfg["project"],
                                  "type":"shared","environment":"prod"}}
            with patch.dict(os.environ,self.env|values),patch.object(imp,"verify_head"), \
                    patch.object(imp.api,"request",side_effect=[
                        {"secrets":[]},{},*[record(k) for k in values],
                        {"secrets":[{"secretKey":k} for k in values]},
                    ]) as req:
                imp.transfer(cfg,"fixture",imp.inputs(cfg))
                writes=[c for c in req.call_args_list if c.args[0]!="GET"]
                self.assertEqual(len(writes),1)
                self.assertEqual(writes[0].args[0],"POST")
                self.assertEqual(writes[0].args[3]["projectId"],cfg["project"])

    def test_replay_and_partial_fail_closed(self):
        values={k:"fixture" for k in self.lab["keys"]}
        for replies in [[{"secrets":[{"secretKey":"existing"}]}],
                        [{"secrets":[]},{},{"secret":{"secretKey":"wrong","workspace":"wrong"}}]]:
            with patch.dict(os.environ,self.env|values),patch.object(imp,"verify_head"), \
                    patch.object(imp.api,"request",side_effect=replies) as req, self.assertRaises(ValueError):
                imp.transfer(self.lab,"fixture",imp.inputs(self.lab))
            self.assertEqual(req.call_count,len(replies))
        with patch.dict(os.environ,self.env,clear=True),patch.object(imp.api,"request") as req, \
                self.assertRaises(KeyError):
            imp.transfer(self.lab,"fixture",imp.inputs(self.lab))
        req.assert_not_called()
