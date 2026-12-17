import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import fleet_delivery as d


class FleetDelivery(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        env = patch.dict(os.environ, {"GITHUB_RUN_ID": "12", "PUBLIC_MANIFEST": "", "PACKAGE_ID": "123"})
        env.start()
        self.addCleanup(env.stop)
        self.sha = "a" * 40
        self.digest = "d" * 64
        self.cfg = dict(repository="tsilva/demosim", githubRepositoryId=1126848827, vercelProjectId="prj_1")
        self.policy = {"assets": False}

    def test_scoped_releases(self):
        for rid, policy in d.RELEASES.items():
            self.assertIn(rid, d.fleet.REGISTRY)
            self.assertRegex(policy["digest"], "^[a-f0-9]{64}$")
            self.assertNotIn("VERCEL_TOKEN", policy["public"])
            self.assertNotIn("import", policy["operations"])
            self.assertTrue(set(policy["sync"]) <= {"runtime", "ga4", "providers"})

    def test_no_stage_only_promotion(self):
        event = self.root / "event"
        event.write_text(json.dumps({"inputs": {"stage_prebuilt": "true"}}))
        with patch.object(d.fleet, "registered", return_value=self.cfg), \
                patch.object(d.fleet, "revision", return_value=(self.sha, self.sha)), \
                patch.object(d.api, "context", return_value=self.sha), \
                patch.dict(os.environ, GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_EVENT_PATH=str(event)):
            d.authorize("stage")
            for operation in ("promote", "import", "delete"):
                with self.assertRaises(ValueError):
                    d.authorize(operation)

    def test_artifact_origin(self):
        run = dict(repository_id=1126848827, head_repository_id=1126848827, head_branch="main", id=12, head_sha=self.sha)
        row = dict(id=123, workflow_run=run, name="prebuilt-12-1.tgz", digest="sha256:" + self.digest,
                   expired=False, size_in_bytes=10)
        with patch.dict(os.environ, GH_TOKEN="test"), patch.object(d.api, "request", return_value=row) as request:
            d.metadata(self.cfg, self.sha)
            for key in run:
                request.return_value = dict(row, workflow_run=dict(run, **{key: "changed"}))
                with self.assertRaises(ValueError):
                    d.metadata(self.cfg, self.sha)

    def test_untrusted_files(self):
        archive = self.root / "archive"
        for index, (name, link) in enumerate([("static/chunk", "index.html"), ("static/link", "../../file"),
                                               ("../file", ""), ("/abs", ""), ("config.json", "")]):
            with tarfile.open(archive, "w:gz") as tar:
                start = tarfile.TarInfo(".")
                start.type = tarfile.DIRTYPE
                tar.addfile(start)
                for key, data in [("config.json", b'{"version":3}'), ("static/index.html", b"html"), (name, b"")]:
                    item = tarfile.TarInfo(key)
                    item.size = len(data)
                    if key == name and link:
                        item.type, item.linkname = tarfile.SYMTYPE, link
                    tar.addfile(item, io.BytesIO(data))
            out = self.root / str(index)
            if index:
                with self.assertRaises((ValueError, FileNotFoundError)):
                    d.unpack(archive, out)
            else:
                d.unpack(archive, out)
                self.assertEqual((out / name).read_bytes(), b"html")

    def test_wrong_project_and_replay(self):
        tags = d.receipt(self.sha, self.digest, self.policy)
        row = dict(id="dpl_1", projectId="prj_1", prebuilt=True, alias=[], readyState="READY",
                   target="production", meta=tags)
        with patch.object(d.api, "vercel_request", return_value=row) as get:
            d.verify_stage(self.cfg, self.policy, "dpl_1", self.sha, self.digest)
            for invalid in [dict(row, projectId="other"), dict(row, alias=["live"])] + [
                    dict(row, meta=dict(tags, **{k: "changed"})) for k in tags]:
                get.return_value = invalid
                with self.assertRaises(ValueError):
                    d.verify_stage(self.cfg, self.policy, "dpl_1", self.sha, self.digest)

    def test_isolated_jobs(self):
        folder = Path(__file__).parents[2] / "workflows"
        broker = (folder / "vercel-fleet.yml").read_text()
        self.assertIn("repository: tsilva/.github", broker)
        self.assertNotIn("secrets.VERCEL_TOKEN", broker)
        self.assertNotIn("npm run", broker)
        build = (folder / "broker-prebuilt.yml").read_text().split("\n  deliver:\n")[1].split("\n  stage:\n")[0]
        for denied in ("id-token:", "secrets.", "environment: Production", "VERCEL_TOKEN"):
            self.assertNotIn(denied, build)
