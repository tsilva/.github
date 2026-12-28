import base64
import hashlib
import json
import os
from pathlib import Path
import time
import unittest
from unittest.mock import patch

import vercel_fleet as f


class Fleet(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, dict(GITHUB_REPOSITORY_OWNER_ID="26742", GITHUB_RUN_ATTEMPT="1",
                                         GITHUB_TRIGGERING_ACTOR="tsilva", GITHUB_RUN_ID="11",
                                         GITHUB_EVENT_NAME="workflow_dispatch", VERCEL_TOKEN="synthetic"))
        env.start()
        self.addCleanup(env.stop)
        self.sha, self.pin = "a" * 40, "b" * 40

    def config(self, rid):
        os.environ.update(GITHUB_REPOSITORY_ID=rid, GITHUB_REPOSITORY=f.REGISTRY[rid]["repository"])
        return f.registered()

    def test_isolation(self):
        self.assertEqual(len(f.REGISTRY), 25)
        for rid in f.REGISTRY:
            config = self.config(rid)
            self.assertEqual(f.scope(config), dict(projectId=config["vault"], environment="prod", secretPath="/"))
            os.environ["GITHUB_REPOSITORY"] = "tsilva/other"
            with self.assertRaises(ValueError):
                f.registered()

    def test_owner_dispatch_and_replay(self):
        for rid in f.REGISTRY:
            cfg = self.config(rid)
            job = f.PREFIX + f.IMPORT + "@" + self.pin
            sub = cfg["subject"] + ":environment:Production"
            if rid == "1428799442":
                sub += ":job_workflow_ref:" + job
            claims = dict(iss="https://token.actions.githubusercontent.com", aud=f.api.INFISICAL,
                          repository=cfg["repository"], repository_id=rid, repository_owner_id="26742",
                          actor_id="26742", event_name="workflow_dispatch", job_workflow_ref=job,
                          workflow_ref=cfg["repository"] + "/" + f.IMPORT_CALLER + "@refs/heads/main",
                          environment="Production", ref="refs/heads/main", runner_environment="github-hosted",
                          run_id="11", run_attempt="1", iat=time.time(), exp=time.time()+180,
                          sha=self.sha, workflow_sha=self.sha, job_workflow_sha=self.pin, sub=sub)

            def validate(data):
                token = "." + base64.urlsafe_b64encode(json.dumps(data).encode()).decode() + "."
                f.claims(cfg, token, self.sha, self.pin, f.IMPORT, f.IMPORT_CALLER)

            validate(claims)
            for field in claims:
                with self.assertRaises((KeyError, ValueError)):
                    validate({k: v for k, v in claims.items() if k != field})
            for k, v in dict(run_attempt="2", actor_id="9", job_workflow_sha=self.sha, exp=0).items():
                with self.assertRaises(ValueError):
                    validate(dict(claims, **{k: v}))

    def test_import_only_into_empty_project(self):
        cfg = self.config(next(iter(f.REGISTRY)))
        with patch.object(f, "revision") as revision, patch.object(f.api, "request") as http:
            http.return_value = {"secrets": [{}]}
            with self.assertRaises(ValueError):
                f.create(cfg, "fake")
            revision.assert_not_called()
            self.assertEqual(http.call_count, 1)
            for field, value in [(None, None), ("workspace", "other"), ("secretKey", "other"),
                                 ("secretValue", "changed"), ("environment", "dev")]:
                row = dict(workspace=cfg["vault"], secretKey=f.NAME, type="shared", secretValue="synthetic",
                           environment="prod")
                if field:
                    row[field] = value
                http.side_effect = [{"secrets": []}, {}, {"secret": row}]
                if field:
                    with self.assertRaises(ValueError):
                        f.create(cfg, "fake")
                else:
                    f.create(cfg, "fake")
                self.assertEqual(http.call_args_list[-2].args[:2], ("POST", f.SECRETS + "/batch"))
                self.assertEqual(http.call_args_list[-2].args[3]["projectId"], cfg["vault"])

    def test_revision(self):
        cfg = self.config(next(iter(f.REGISTRY)))
        os.environ.update(GITHUB_WORKFLOW_REF=cfg["repository"] + "/" + f.IMPORT_CALLER + "@refs/heads/main",
                          GITHUB_REF="refs/heads/main", GITHUB_SHA=self.sha, SHARED_DELIVERY_REVISION=self.pin,
                          GH_TOKEN="fake")
        with patch.object(f.api, "verify_ci") as ci, patch.object(f.api, "request") as http:
            for suffix in (b"", b"changed"):
                http.side_effect = [{"object": {"sha": self.sha}}, dict(type="file", encoding="base64",
                                    content=base64.b64encode(self.pin.encode() + suffix))]
                args = (cfg, f.IMPORT_CALLER, hashlib.sha256(b"PIN").hexdigest())
                if suffix:
                    with self.assertRaises(ValueError):
                        f.revision(*args)
                else:
                    f.revision(*args)
            ci.assert_called_once_with(cfg, self.sha)

    def test_registered_cache_and_delivery_pins_must_match_the_release(self):
        root = Path(__file__).resolve().parent
        releases = json.loads((root / "fleet-releases.json").read_text())
        caller = ".github/workflows/production-delivery.yml"
        for rid in ("1194484994", "1252573192", "1499240245"):
            cfg = self.config(rid)
            repo = cfg["repository"]
            path = root.parents[1] / "fixtures" / repo.split("/")[1] / "production-delivery.yml.txt"
            fixture = path.read_bytes()
            # Riftburn keeps the hostname purge in its separately verified adapter.
            paired = b"vercel-fleet.yml@PIN" if rid == "1499240245" else b"refresh-public-pages.yml@PIN"
            jobs = (b"cache-contract.yml@PIN", paired)
            for job in jobs:
                self.assertEqual(fixture.count(job), 1)
            os.environ.update(GITHUB_WORKFLOW_REF=repo + "/" + caller + "@refs/heads/main",
                              GITHUB_REF="refs/heads/main", GITHUB_SHA=self.sha,
                              SHARED_DELIVERY_REVISION=self.pin, GH_TOKEN="fake")
            with patch.object(f.api, "verify_ci") as ci, patch.object(f.api, "request") as http:
                for mismatch in (None, *jobs):
                    candidate = fixture
                    if mismatch:
                        candidate = candidate.replace(mismatch, mismatch.replace(b"PIN", b"c" * 40))
                    data = candidate.replace(b"PIN", self.pin.encode())
                    http.side_effect = [{"object": {"sha": self.sha}}, dict(
                        type="file", encoding="base64", content=base64.b64encode(data))]
                    args = cfg, caller, releases[rid]["digest"]
                    if mismatch:
                        with self.assertRaises(ValueError):
                            f.revision(*args)
                    else:
                        self.assertEqual(f.revision(*args), (self.sha, self.pin))
                ci.assert_called_once_with(cfg, self.sha)
