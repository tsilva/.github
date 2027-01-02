"""Synthetic credential and Worker fixtures only."""

import base64
import hashlib
import json
import os
from pathlib import Path
from contextlib import nullcontext
import tempfile
import unittest
from unittest.mock import patch, Mock

import chatex_worker as w


class Chatex(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.event = self.root / "event"
        self.event.write_text(json.dumps({"inputs": {"stage_prebuilt": "false"}}))
        self.module = b"export default {}"
        self.ident = "1" * 8 + "-1111-1111-1111-" + "1" * 12
        self.second = self.ident.replace("1", "2")
        self.sha, self.pin = "a" * 40, "b" * 40
        env = patch.dict(os.environ, dict(
            GITHUB_SHA=self.sha, SHARED_DELIVERY_REVISION=self.pin, GITHUB_REPOSITORY=w.REPO,
            GITHUB_REPOSITORY_ID=str(w.RID), GITHUB_REPOSITORY_OWNER_ID="26742",
            GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_ACTOR_ID="26742", GITHUB_TRIGGERING_ACTOR="tsilva",
            GITHUB_EVENT_PATH=str(self.event), GH_TOKEN="fixture", GITHUB_RUN_ID="777",
            RUNNER_TEMP=str(self.root), PACKAGE_ID="8", PACKAGE_DIGEST=hashlib.sha256(self.module).hexdigest(),
            GITHUB_RUN_ATTEMPT="1", GITHUB_REF="refs/heads/main",
            GITHUB_WORKFLOW_REF=w.REPO + "/" + w.CALLER + "@refs/heads/main"), clear=True)
        env.start()
        self.addCleanup(env.stop)
        self.cfg = w.fleet.registered()
        self.app = w.api.configuration()

    def test_retired_uploader_rejects_the_website_caller(self):
        import fleet_delivery

        self.assertEqual(w.CALLER, fleet_delivery.CALLER)
        self.assertNotEqual(w.RELEASE_HASH, fleet_delivery.RELEASES[str(w.RID)]["digest"])
        self.assertNotEqual(w.TRANSFER_HASH, w.RELEASE_HASH)

    def test_identity_stage_and_attempt(self):
        with patch.object(w.api, "request") as http:
            for field, value in (("GITHUB_REPOSITORY", "tsilva/other"), ("GITHUB_REPOSITORY_ID", "1"),
                                 ("GITHUB_RUN_ATTEMPT", "2"), ("GITHUB_TRIGGERING_ACTOR", "other"),
                                 ("GITHUB_WORKFLOW_REF", "other"), ("GITHUB_REF", "refs/heads/other")):
                with self.subTest(field), patch.dict(os.environ, {field: value}), self.assertRaises(ValueError):
                    w.authorize("deploy")
            with patch.dict(os.environ, GITHUB_EVENT_NAME="workflow_run"), self.assertRaises(ValueError):
                w.authorize("import")
            self.event.write_text(json.dumps({"inputs": {"stage_prebuilt": "true"}}))
            for mode in ("check", "deploy", "sync"):
                with self.assertRaises(ValueError):
                    w.authorize(mode)
            http.assert_not_called()

    def test_caller_config_and_digest(self):
        with patch.object(w.api, "request", side_effect=[
                {"object": {"sha": self.sha}},
                {"type": "file", "encoding": "base64", "content": base64.b64encode(self.pin.encode())}]):
            with self.assertRaises(ValueError):
                w.authorize("deploy")
        with patch.object(w.fleet, "revision", return_value=(self.sha, self.pin)), \
                patch.object(w.api, "context", return_value=self.sha), patch.object(w.api, "request") as http:
            for config in [w.WORKER, dict(w.WORKER, name="other")]:
                http.return_value = dict(type="file", encoding="base64",
                                         content=base64.b64encode(json.dumps(config).encode()))
                if config == w.WORKER:
                    self.assertEqual(w.authorize("deploy")[2:], (self.sha, self.pin))
                else:
                    with self.assertRaises(ValueError):
                        w.authorize("deploy")

    def test_transfer_requires_empty_destination_and_equal_readback(self):
        with patch.object(w.fleet, "login", return_value="access"), patch.object(w.api, "request") as http, \
                patch.object(w.fleet, "revision", return_value=(self.sha, self.pin)), patch.object(w, "read") as read:
            http.return_value = {"secrets": [{}]}
            with self.assertRaises(ValueError):
                w.transfer(self.cfg, self.sha, self.pin, "sentinel")
            self.assertEqual(http.call_count, 1)
            http.return_value = {"secrets": []}
            read.return_value = "wrong"
            with self.assertRaises(ValueError):
                w.transfer(self.cfg, self.sha, self.pin, "sentinel")
            read.return_value = "sentinel"
            w.transfer(self.cfg, self.sha, self.pin, "sentinel")
            self.assertEqual(http.call_args.args[3]["projectId"], w.VAULT)
            self.assertEqual(http.call_args.args[3]["secrets"][0]["secretKey"], w.TOKEN)

    def test_exact_key_and_source(self):
        with patch.object(w.api, "request") as http:
            for name, project in [(w.TOKEN, w.VAULT), (w.RUNTIME, w.SOURCE)]:
                row = dict(workspace=project, environment="prod", type="shared", secretKey=name, secretValue="sentinel")
                http.return_value = dict(secret=row)
                self.assertEqual(w.read("access", name), "sentinel")
                self.assertIn("projectId=" + project, http.call_args.args[1])
                for change in (dict(workspace="other"), dict(environment="dev"), dict(secretKey="other")):
                    http.return_value = dict(secret=dict(row, **change))
                    with self.assertRaises(ValueError):
                        w.read("access", name)
            with self.assertRaises(ValueError):
                w.read("access", "VERCEL_TOKEN")

    def test_handoff_cannot_be_substituted(self):
        run = dict(repository_id=w.RID, head_repository_id=w.RID, head_sha=self.sha, head_branch="main", id=777)
        row = dict(id=8, name="chatex-777-1.js", expired=False, size_in_bytes=len(self.module), workflow_run=run,
                   digest="sha256:" + os.environ["PACKAGE_DIGEST"])
        folder = self.root / "worker-transfer"
        folder.mkdir()
        target = folder / row["name"]
        target.write_bytes(self.module)
        with patch.object(w.api, "request") as http:
            for change in (dict(id=9), dict(name="chatex-777-2.js"), dict(expired=True), dict(digest="wrong"),
                           dict(workflow_run=dict(run, id=1)), dict(workflow_run=dict(run, head_repository_id=1)),
                           dict(workflow_run=dict(run, head_sha="different"))):
                http.return_value = dict(row, **change)
                with self.assertRaises(ValueError):
                    w.artifact(self.sha)
            http.return_value = row
            self.assertEqual(w.artifact(self.sha), self.module)
            target.write_bytes(b"X" + self.module[1:])
            with self.assertRaises(ValueError):
                w.artifact(self.sha)
            target.unlink()
            target.symlink_to(self.event)
            with self.assertRaises(ValueError):
                w.artifact(self.sha)

    def test_fixed_upload_and_state(self):
        opener = Mock()
        response = Mock()
        response.read.return_value = b'{"success":true}'
        opener.open.return_value = nullcontext(response)
        with patch.object(w.urllib.request, "build_opener", return_value=opener):
            w.upload("fixture", self.module)
        req = opener.open.call_args.args[0]
        self.assertEqual(req.full_url, w.URL)
        self.assertEqual(req.method, "PUT")
        self.assertIn(self.module, req.data)
        self.assertIn(b'"keep_bindings"', req.data)
        self.assertIn(b'"secret_text"', req.data)
        self.assertNotIn(b'"migrations"', req.data)
        self.assertNotIn(b'fixture', req.data)

    def test_rollback_guard_and_fixed_runtime_write(self):
        with patch.object(w, "active", return_value=self.second), \
                patch.object(w, "version", side_effect=[["a", "b"], ["other", "b"]]) as version, \
                patch.object(w, "cloud") as cloud, patch.object(w, "read", return_value="bound") as read, \
                patch.object(w.api, "context", return_value=self.sha), patch.object(w.api, "verify_worker_health"), \
                patch.dict(os.environ, DEPLOYED=self.second, ROLLBACK=self.ident):
            with self.assertRaises(ValueError):
                w.synchronize("reader", "fixture", self.app, self.sha)
            cloud.assert_not_called()
            read.assert_not_called()
            version.side_effect = None
            version.return_value = ["a", "b"]
            cloud.return_value = [dict(name=w.RUNTIME, type="secret_text")]
            w.synchronize("reader", "fixture", self.app, self.sha)
            read.assert_called_once_with("reader", w.RUNTIME)
            writes = [c.args for c in cloud.call_args_list if len(c.args) == 3]
            self.assertEqual(writes, [("fixture", "/secrets", dict(name=w.RUNTIME, type="secret_text", text="bound"))])

    def test_migration_or_unexpected_binding_blocks_release(self):
        bindings = w.bindings()
        for b in bindings:
            if b["type"] == "durable_object_namespace":
                b["namespace_id"] = b["name"].lower()
        bindings.extend(dict(name=k, type="plain_text", text=v) for k, v in w.WORKER["vars"].items())
        bindings.append(dict(name=w.RUNTIME, type="secret_text"))
        runtime = dict(migration_tag="v1", compatibility_date=w.WORKER["compatibility_date"],
                       compatibility_flags=w.WORKER["compatibility_flags"])
        info = dict(id=self.ident, resources=dict(script_runtime=runtime, bindings=bindings))
        with patch.object(w, "cloud", return_value=info):
            self.assertEqual(w.version("fixture", self.ident), ["rooms", "usage"])
            runtime["migration_tag"] = "v2"
            with self.assertRaises(ValueError):
                w.version("fixture", self.ident)
            runtime["migration_tag"] = "v1"
            bindings.append(dict(name="unexpected", type="secret_text"))
            with self.assertRaises(ValueError):
                w.version("fixture", self.ident)

    def test_publication_requires_unchanged_target_and_retained_version(self):
        path = self.root / "output"
        with patch.dict(os.environ, GITHUB_OUTPUT=str(path)), patch.object(w.api, "context", return_value=self.sha), \
                patch.object(w, "active", side_effect=[self.ident, self.second]) as active, \
                patch.object(w, "version", return_value=["a", "b"]) as version, \
                patch.object(w, "check_secret"), patch.object(w, "upload") as send, \
                patch.object(w.api, "verify_worker_health"):
            with self.assertRaises(ValueError):
                w.publish("fixture", self.app, self.module, self.sha)
            send.assert_not_called()
            active.side_effect = [self.ident, self.ident, self.second]
            w.publish("fixture", self.app, self.module, self.sha)
            send.assert_called_once_with("fixture", self.module)
            self.assertEqual(version.call_args.args[1], self.ident)
            self.assertEqual(path.read_text(), f"deployed={self.second}\nrollback={self.ident}\n")
