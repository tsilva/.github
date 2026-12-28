import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import embeddingviz_delivery as ev


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        env = patch.dict(os.environ, {
            "GITHUB_RUN_ID": "50", "GITHUB_RUN_ATTEMPT": "1", "RUNNER_TEMP": folder.name,
            "STATIC_ID": "71", "GITHUB_ACTOR_ID": "26742", "GITHUB_TRIGGERING_ACTOR": "tsilva",
        })
        env.start()
        self.addCleanup(env.stop)
        self.sha = "a" * 40
        self.digest = "b" * 64

    def test_denies_replay_and_unknown_operations_before_login(self):
        with patch.object(ev, "token") as login:
            for op in ("import", "delete", "POST", "sync"):
                with self.assertRaises(SystemExit):
                    ev.main(op)
            os.environ["GITHUB_RUN_ATTEMPT"] = "2"
            for op in ("prepare", "stage", "promote"):
                with self.assertRaises(SystemExit):
                    ev.main(op)
            login.assert_not_called()

    def test_caller_content_and_pin(self):
        with patch.object(ev, "DIGEST", hashlib.sha256(b"use@PIN"*4).hexdigest()):
            caller = (b"use@" + self.sha.encode()) * 4
            ev.validate_caller(caller, self.sha)
            for changed in (caller + b" ", caller[:-44], caller + caller, b"use@other"):
                with self.assertRaises(ValueError):
                    ev.validate_caller(changed, self.sha)

    def test_origin_enrollment_is_limited_to_the_previous_main_parent(self):
        data = b"use@" + self.sha.encode()
        with patch.object(ev, "ORIGIN_DIGEST", hashlib.sha256(b"use@PIN").hexdigest()), \
                patch.dict(os.environ, GITHUB_EVENT_NAME="workflow_run", GITHUB_SHA=self.sha), \
                patch.object(ev, "github") as read:
            read.return_value = {"parents": [{"sha": "af157943dcdb3c4b78a3df3880bf502ce7b7dfbb"}]}
            self.assertEqual(ev.validate_caller(data, self.sha), "origin")
            read.return_value = {"parents": [{"sha": "a" * 40}]}
            with self.assertRaises(ValueError):
                ev.validate_caller(data, self.sha)

    def test_manual_intent_is_owner_only_and_explicit(self):
        with self.assertRaises(ValueError):
            ev.mode("workflow_dispatch", {"stage_prebuilt": "false", "cache_audit": "true"})
        self.assertEqual(ev.mode("workflow_run", None), "promote")
        self.assertEqual(ev.mode("workflow_dispatch", {"stage_prebuilt": "true", "cache_audit": "false"}), "stage")
        self.assertEqual(ev.mode("workflow_dispatch", {"stage_prebuilt": "false", "cache_audit": "false"}), "promote")
        for changed in ({}, {"stage_prebuilt": ""}, {"stage_prebuilt": "true", "target": "other"}):
            with self.assertRaises(ValueError):
                ev.mode("workflow_dispatch", changed)
        os.environ["GITHUB_ACTOR_ID"] = "999"
        with self.assertRaises(ValueError):
            ev.mode("workflow_dispatch", {"stage_prebuilt": "false", "cache_audit": "false"})

    def test_artifact_bound_to_run_commit_repository_and_content(self):
        path = self.root / "incoming/static-50-1.bin"
        path.parent.mkdir()
        path.write_bytes(b"fixture")
        run = dict(id=50, head_sha=self.sha, head_branch="main", repository_id=int(ev.broker.RID),
                   head_repository_id=int(ev.broker.RID))
        row = dict(id=71, workflow_run=run, name=path.name, expired=False, size_in_bytes=7,
                   digest="sha256:" + hashlib.sha256(b"fixture").hexdigest())
        with patch.object(ev, "github", return_value=row) as get:
            self.assertEqual(ev.artifact(self.sha)[0], path)
            for field in run:
                get.return_value = dict(row, workflow_run=dict(run, **{field: "different"}))
                with self.assertRaises(ValueError):
                    ev.artifact(self.sha)
            get.return_value = row
            path.write_bytes(b"changed")
            with self.assertRaises(ValueError):
                ev.artifact(self.sha)

    def test_only_exact_embedded_public_images_can_be_redirected(self):
        manifest = "1" * 64
        host = "https://assets-embeddingviz.tsilva.eu/site-assets/"
        html = (f'<html data-dpl-id="gha-50-1"><meta name="release-manifest" '
                f'content="{host}{manifest}/publication.json?v={manifest}">'
                f'<script src="{host}vite/entry.js"></script>')
        sources = {}
        for name in ev.PUBLIC_IMAGES:
            digest = hashlib.sha256(name.encode()).hexdigest()
            url = f"{host}{digest}/{Path(name).name}?v={digest}"
            sources["brand/web-seo/" + name] = (name, url)
            html += f'<link href="{url}">'
        sample = self.root / "sample"
        for mismatch in (True, False):
            with zipfile.ZipFile(self.root / "archive", "w") as archive:
                sample.write_text(html)
                archive.write(sample, "index.html")
                for source, (name, _) in sources.items():
                    sample.write_text(name + ("changed" if mismatch and name == ev.PUBLIC_IMAGES[-1] else ""))
                    archive.write(sample, source)
            root = self.root / str(mismatch)
            output = root / ".vercel/output"
            if mismatch:
                with self.assertRaises(ValueError):
                    ev.assemble(self.root / "archive", root, manifest)
                self.assertTrue(all((output / "static" / path).exists() for path in sources))
                continue
            ev.assemble(self.root / "archive", root, manifest)
            routes = json.loads((output / "config.json").read_text())["routes"]
            self.assertEqual(len(routes), 8)
            self.assertEqual(routes[-1], {"handle": "filesystem"})
            for rule, (source, (_, url)) in zip(routes[1:-1], sources.items()):
                self.assertFalse((output / "static" / source).exists())
                self.assertEqual(rule["src"], "^/" + source.replace(".", r"\.") + "$")
                self.assertEqual(rule["status"], 307)
                self.assertEqual(rule["headers"], {"Location": url, "Cache-Control": "no-cache"})

    def test_assemble_only_static_files(self):
        sample = self.root / "sample"
        sample.write_text('<html data-dpl-id="gha-50-1">')
        for n, extra in enumerate(["brand/icon.png", "../outside", ".npmrc", "vercel.json",
                                   "functions/run.func/index.js", "assets/app.js.map", "assets/../bad.js"]):
            with zipfile.ZipFile(self.root / "file", "w") as archive:
                for name in ("index.html", "assets/index-hash.js", extra):
                    archive.write(sample, name)
            root = self.root / str(n)
            if n:
                with self.assertRaises(ValueError):
                    ev.assemble(self.root / "file", root)
            else:
                ev.assemble(self.root / "file", root)
                config = json.loads((root / ".vercel/output/config.json").read_text())
                self.assertEqual(config["routes"][0]["headers"]["Cloudflare-CDN-Cache-Control"], "public, max-age=86400")
                self.assertNotIn("Link", config["routes"][0]["headers"])

    def test_no_credential_or_cli_option_from_build(self):
        with patch.dict(os.environ, {"VERCEL_TOKEN": "synthetic", "GH_TOKEN": "other",
                                     "ACTIONS_ID_TOKEN_REQUEST_TOKEN": "test"}), \
                patch.object(ev.subprocess, "run") as client:
            client.return_value.returncode = 0
            client.return_value.stdout = b'{"status":"ok","deployment":{"id":"dpl_1"}}'
            self.assertEqual(ev.stage(self.root, self.sha, self.digest, ((7, 5, 0, 0, 0, 0), (0, 0, 0))), "dpl_1")
            args = client.call_args.args[0]
            self.assertIn("prebuiltBytesV1=7-5-0-0-0-0", args)
            self.assertNotIn("synthetic", str(args))
            self.assertTrue({"--prebuilt", "--skip-domain", "--prod"}.issubset(args))
            self.assertEqual({k for k in client.call_args.kwargs["env"] if "TOKEN" in k}, {"VERCEL_TOKEN"})
            home = Path(client.call_args.kwargs["env"]["HOME"])
            cwd = client.call_args.kwargs["cwd"]
            self.assertEqual(cwd, self.root)
            self.assertFalse(home.resolve().is_relative_to(cwd.resolve()))
            self.assertFalse(home.exists())

    def test_fixed_labels_never_include_provider_text(self):
        for body, label in ((b"home directory", "prebuilt packaging"), (b"invalid_token", "client authentication"),
                            (b"ECONNRESET", "client transport"), (b"unknown", "client rejection"),
                            (b"invalid receipt", "client receipt")):
            with patch.dict(os.environ, {"VERCEL_TOKEN": "synthetic"}), \
                    patch.object(ev.subprocess, "run") as client:
                client.return_value.returncode = 0 if label == "client receipt" else 1
                client.return_value.stdout = b"private response " + body
                client.return_value.stderr = b"synthetic"
                with self.assertRaises(ev.ClientFailure) as failure:
                    ev.stage(self.root, self.sha, self.digest)
                self.assertEqual(str(failure.exception), label)

    def test_wrong_stage_never_promoted(self):
        metadata = dict(prebuiltCommit=self.sha, prebuiltRun="50", prebuiltAttempt="1", staticDigest=self.digest)
        row = dict(meta=metadata, id="dpl_1", projectId=ev.broker.PROJECT, prebuilt=True,
                   target="production", readyState="READY", alias=[])
        with patch.object(ev.api, "vercel_request", return_value=row) as read:
            ev.verify_stage({}, "dpl_1", self.sha, self.digest)
            for field in row:
                if field != "meta":
                    read.return_value = dict(row, **{field: "different"})
                    with self.assertRaises(ValueError):
                        ev.verify_stage({}, "dpl_1", self.sha, self.digest)
            for field in metadata:
                read.return_value = dict(row, meta=dict(metadata, **{field: "different"}))
                with self.assertRaises(ValueError):
                    ev.verify_stage({}, "dpl_1", self.sha, self.digest)

    def test_workflow_boundaries(self):
        source = (Path(__file__).parents[2] / "workflows" / ev.WORKFLOW).read_text()
        prepare, rest = source.split("\n  build:\n")
        build, stage = rest.split("\n  stage:\n")
        self.assertNotIn("secrets:", source)
        self.assertNotIn("VERCEL_TOKEN", source)
        self.assertNotIn("id-token", build)
        self.assertNotIn("environment:", build)
        self.assertNotIn("npm run build", prepare + stage)
        self.assertEqual(source.count("repository: tsilva/.github"), 3)
        self.assertIn("needs.upload.result == 'success'", stage)
        self.assertIn("needs.prepare.outputs.intent == 'promote'", stage)
