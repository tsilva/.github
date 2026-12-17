import base64
import hashlib
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import vercel_broker as b


class BrokerTests(unittest.TestCase):
    pin = "a" * 40
    sha = "b" * 40

    def test_owner_dispatch_only(self):
        c = dict(iss="https://token.actions.githubusercontent.com", aud=b.api.INFISICAL,
                 repository=b.REPO, repository_owner_id="26742", repository_id=b.RID,
                 environment="Production", sub="repo:tsilva/embeddingviz:environment:Production",
                 ref="refs/heads/main", event_name="workflow_dispatch", actor_id="26742",
                 workflow_ref=b.REPO + "/" + b.CALLER + "@refs/heads/main",
                 job_workflow_ref=b.PREFIX + "check.yml@" + self.pin, job_workflow_sha=self.pin,
                 sha=self.sha, workflow_sha=self.sha, run_id="55", run_attempt="1",
                 runner_environment="github-hosted", iat=time.time(), exp=time.time()+180)
        b.check_claims(c, "check", self.sha, self.pin, "55")
        for field in c:
            with self.subTest(field=field), self.assertRaises((ValueError, KeyError)):
                b.check_claims({k: v for k, v in c.items() if k != field}, "check", self.sha, self.pin, "55")
        for field, value in dict(run_attempt="2", actor_id="42", repository_id="123",
                                 environment="Preview", exp=0, ref="refs/heads/test").items():
            with self.assertRaises(ValueError):
                b.check_claims(dict(c, **{field: value}), "check", self.sha, self.pin, "55")
        for op in ("import", "delete", "POST", "promote"):
            with self.assertRaises(ValueError):
                b.check_claims(c, op, self.sha, self.pin, "55")

    def test_changed_caller_and_failed_ci(self):
        head = {"object": {"sha": self.sha}}
        caller = b"example @PIN @PIN"
        run = dict(repository=dict(id=int(b.RID)), event="push", path=".github/workflows/ci.yml",
                   head_branch="main", head_sha=self.sha, conclusion="success")
        for extra, conclusion in [(b"", "success"), (b"\nnew-job", "success"), (b"", "failure")]:
            wf = dict(type="file", encoding="base64",
                      content=base64.b64encode(caller.replace(b"PIN", self.pin.encode()) + extra))
            ci = dict(workflow_runs=[dict(run, conclusion=conclusion)])
            with patch.object(b.api, "required", return_value="fake"), \
                 patch.object(b, "DIGEST", hashlib.sha256(caller).hexdigest()), \
                 patch.object(b.api, "request", side_effect=[head, wf, ci]):
                if extra or conclusion != "success":
                    with self.assertRaises(ValueError):
                        b.reviewed(self.sha, self.pin)
                else:
                    b.reviewed(self.sha, self.pin)

    def test_fixed_reads(self):
        project = dict(id=b.PROJECT, name="embeddingviz", accountId=b.TEAM, link=dict(repoId=b.RID))
        alias = dict(projectId=b.PROJECT, alias=b.DOMAIN, deploymentId="dpl_123")
        deployment = dict(id="dpl_123", projectId=b.PROJECT, target="production",
                          readyState="READY", aliasAssigned=True)
        for i, changes in [(0, {}), (0, dict(accountId="other")), (0, dict(id="other")),
                           (1, dict(alias="example.org")), (1, dict(deploymentId="dpl_x/../env")),
                           (2, dict(target="preview")), (2, dict(aliasAssigned=False)),
                           (2, dict(readyState="ERROR"))]:
            rows = [project, alias, deployment]
            rows[i] = dict(rows[i], **changes)
            with patch.object(b.api, "request", side_effect=rows) as req:
                if changes:
                    with self.assertRaises(ValueError):
                        b.verify("synthetic")
                else:
                    self.assertIsNone(b.verify("synthetic"))
                    self.assertEqual(req.call_count, 3)
                for call in req.call_args_list:
                    method, url, token = call.args
                    self.assertEqual(method, "GET")
                    self.assertTrue(url.startswith("https://api.vercel.com/"))
                    self.assertNotIn("/env", url)
                    self.assertIn("teamId=" + b.TEAM, url)

    def test_import_cannot_overwrite(self):
        with patch.object(b.api, "required", return_value="synthetic"), \
             patch.object(b.api, "request", return_value={"secrets": [{}]}) as request:
            with self.assertRaises(ValueError):
                b.provision("synthetic", self.sha, self.pin)
            self.assertEqual(request.call_count, 1)
            self.assertEqual(request.call_args.args[0], "GET")

    def test_check_has_no_secret_input_or_caller_checkout(self):
        directory = Path(__file__).resolve().parents[2] / "workflows"
        check = (directory / "vercel-broker-check.yml").read_text()
        self.assertNotIn("secrets.", check)
        self.assertNotIn("inputs.", check)
        for path in directory.glob("vercel-broker-*.yml"):
            text = path.read_text()
            self.assertIn("repository: tsilva/.github", text)
            self.assertIn("ref: ${{ steps.trust.outputs.revision }}", text)
            self.assertNotIn("upload-artifact", text)

    def test_registered_source(self):
        self.assertEqual(b.VAULT, "91e0cf6e-5b49-43ad-9a40-d3b91aeff2ad")
        b.validate_source()
        for attr, bad in [("VAULT", "$(cat pilot-project)"),
                          ("SCOPE", dict(b.SCOPE, projectId="wrong")),
                          ("SCOPE", dict(b.SCOPE, environment="dev")),
                          ("SCOPE", dict(b.SCOPE, secretPath="/other")),
                          ("NAME", "OTHER")]:
            with patch.object(b, attr, bad), patch.object(b.api, "request") as req:
                for op in ("check", "import"):
                    with self.assertRaises(ValueError):
                        b.login(op, self.sha, self.pin)
                req.assert_not_called()

    def test_import_and_read_are_bound_to_the_same_registered_source(self):
        row = dict(workspace=b.VAULT, environment="prod", type="shared",
                   secretKey=b.NAME, secretValue="synthetic")
        with patch.object(b.api, "required", return_value="synthetic"), \
             patch.object(b, "reviewed"), patch.object(b, "verify"), \
             patch.object(b.api, "request", side_effect=[{"secrets": []}, {}, {"secret": row}]) as req:
            b.provision("fake", self.sha, self.pin)
            listing, creation, comparison = req.call_args_list
            self.assertIn("projectId=" + b.VAULT, listing.args[1])
            self.assertEqual(creation.args[0:2], ("POST", b.SECRETS + "/batch"))
            self.assertEqual(creation.args[3]["projectId"], b.VAULT)
            self.assertIn("projectId=" + b.VAULT, comparison.args[1])
            self.assertIn("/VERCEL_TOKEN?", comparison.args[1])
        with patch.object(b.api, "request", return_value={"secret": dict(row, workspace="wrong")}):
            with self.assertRaises(ValueError):
                b.read("fake")
