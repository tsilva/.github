import base64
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

    def test_reshoot_build_receives_only_verified_clerk_status(self):
        meta = dict(name="reshoot", nodeVersion="24.x")
        cfg = dict(self.cfg, repository="tsilva/reshoot", vercelProjectName="reshoot", githubRepositoryId=1317499522)
        binding = dict(key="CLERK_SECRET_KEY", type="sensitive", target=["production"], value="private-fixture")
        policy = dict(node="24", root=".", public=[])

        def settings(rows, config=cfg):
            with patch.object(d.api, "vercel_request", side_effect=[meta, {"envs": rows}]):
                return json.loads(base64.b64decode(d.public_settings(config, policy)))

        result = settings([binding])
        self.assertIs(result["clerkRuntimeVerified"], True)
        self.assertEqual(result["public"], {})
        self.assertNotIn("private-fixture", json.dumps(result))
        self.assertNotIn("clerkRuntimeVerified", settings([], dict(cfg, repository="tsilva/other")))
        for invalid in ([], [binding, binding], [dict(binding, target=["preview"])],
                        [dict(binding, type="plain")], [dict(binding, gitBranch="feature")],
                        [dict(binding, target=["production", "preview"])],
                        [dict(binding, customEnvironmentIds=["other"])]):
            with self.assertRaises(ValueError):
                settings(invalid)

    def test_hint_requires_the_same_successful_owner_stage(self):
        cfg = dict(repository="tsilva/yomiru", githubRepositoryId=1462854175)
        repo = {"id": 1462854175}
        owner = {"id": 26742}
        event = self.root / "event"
        pin = "f" * 40
        stage = dict(path="tsilva/.github/.github/workflows/broker-r2.yml@" + pin, sha=pin)
        run = dict(repository=repo, head_repository=repo, head_branch="main", head_sha=self.sha,
                   actor=owner, triggering_actor=owner, id=12, run_attempt=1, path=d.CALLER,
                   event="workflow_dispatch", conclusion="success", referenced_workflows=[stage])
        with patch.dict(os.environ, GITHUB_EVENT_PATH=str(event), SHARED_DELIVERY_REVISION=pin,
                        PUBLIC_MANIFEST=self.digest, GH_TOKEN="synthetic"), patch.object(d.api, "request") as get:
            tags = d.receipt(self.sha, self.digest, dict(layout="yomiru", assets=True))
            row = dict(prebuilt=True, meta=tags)
            event.write_text(json.dumps({"inputs": {"full_handoff": "false"}}))
            get.return_value = run
            self.assertEqual(d.verified_hint(cfg, row), self.sha)
            for change in (dict(head_sha=pin), dict(actor={"id": 1}), dict(run_attempt=2), dict(path="other"),
                           dict(conclusion="failure"), dict(event="push"), dict(referenced_workflows=[]),
                           dict(referenced_workflows=[dict(stage, sha=self.sha)])):
                get.return_value = dict(run, **change)
                self.assertIsNone(d.verified_hint(cfg, row))
            get.return_value = run
            self.assertIsNone(d.verified_hint(cfg, dict(row, meta=dict(tags, prebuiltCommit=pin))))
            get.side_effect = TimeoutError
            self.assertIsNone(d.verified_hint(cfg, row))
            get.reset_mock()
            event.write_text(json.dumps({"inputs": {"full_handoff": "true"}}))
            self.assertIsNone(d.verified_hint(cfg, row))
            get.assert_not_called()

    def test_scan_requires_the_exact_owner_caller_before_login(self):
        cfg = dict(repository="tsilva/scummweb", githubRepositoryId=1194484994)
        with patch.dict(os.environ, GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_ACTOR_ID="26742",
                        GITHUB_TRIGGERING_ACTOR="tsilva"), patch.object(d.fleet, "revision") as revision:
            d.authorize_scan(cfg)
            revision.assert_called_once_with(cfg, ".github/workflows/runtime-cleanup.yml", d.SCAN_DIGEST)
            for key, value in (("GITHUB_ACTOR_ID", "1"), ("GITHUB_TRIGGERING_ACTOR", "other"),
                               ("GITHUB_EVENT_NAME", "workflow_run")):
                with patch.dict(os.environ, {key: value}), self.assertRaises(Exception):
                    d.authorize_scan(cfg)
            with self.assertRaises(Exception):
                d.authorize_scan(self.cfg)
            with patch.object(d.fleet, "registered", return_value=cfg), patch.object(d.fleet, "login") as login:
                revision.side_effect = ValueError("unexpected caller")
                with self.assertRaises(ValueError):
                    d.scan_retained()
                login.assert_not_called()

    def test_retention_inventory_returns_only_validated_references(self):
        cfg = dict(repository="tsilva/scummweb", githubRepositoryId=1194484994, vercelProjectId="prj_1")
        legacy = {"dpl_old": dict(sha=self.sha, bundledRuntime=True)}
        row = dict(uid="dpl_new", name="scummweb", meta=dict(scummwebRuntimeManifest=self.digest, private="omit"))
        old = dict(uid="dpl_old", name="scummweb", meta=dict(githubCommitSha=self.sha))

        def page(entry, cursor=None):
            return dict(deployments=[entry], pagination=dict(count=1, next=cursor))

        with patch.object(d.api, "vercel_request", side_effect=[page(row, 123), page(old)]) as get:
            result = json.loads(d.retention_inventory(cfg, legacy))
            self.assertEqual(result, {"dpl_old": "bundled", "dpl_new": self.digest})
            for call, suffix in zip(get.call_args_list, ("", "&until=123"), strict=True):
                self.assertEqual(call.args, (cfg, "GET", "/v7/deployments?projectId=prj_1&limit=100" + suffix))
        for pages in ([page(row, 123), page(row)], [page(row, 123), page(old, 124)],
                      [page(dict(row, projectId="other"))], [page(dict(row, name="other"))],
                      [page(dict(row, meta={}))], [page(dict(old, meta=dict(githubCommitSha="bad")))],
                      [dict(deployments=[row], pagination=dict(count=2, next=None))],
                      [dict(deployments=[row], pagination=dict(count=1))]):
            with patch.object(d.api, "vercel_request", side_effect=pages), self.assertRaises(Exception):
                d.retention_inventory(cfg, legacy)

    def test_yomiru_allows_absent_analytics_but_checks_present_public_settings(self):
        policy = d.RELEASES["1462854175"]
        self.assertEqual(policy["optional"], ["VITE_GA_MEASUREMENT_ID"])
        cfg = dict(repository="tsilva/yomiru", vercelProjectName="yomiru", vercelProjectId="prj_1")

        def read(values, node="26.x"):
            def request(target, method, path):
                self.assertEqual((target, method), (cfg, "GET"))
                if path == "/v9/projects/prj_1":
                    return dict(name="yomiru", framework="vite", nodeVersion=node, rootDirectory=None)
                if path == "/v10/projects/prj_1/env":
                    return dict(envs=[dict(id=k, key=k, type="encrypted", target=["production"],
                                           visibility="config") for k in values])
                key = path.removeprefix("/v1/projects/prj_1/env/")
                return dict(key=key, value=values[key])

            with patch.object(d.api, "vercel_request", side_effect=request):
                return json.loads(base64.b64decode(d.public_settings(cfg, policy)))["public"]

        sentry = dict(VITE_SENTRY_DSN="https://a0@example.invalid/1")
        both = dict(sentry, VITE_GA_MEASUREMENT_ID="G-ABC123")
        self.assertEqual(read(sentry), sentry)
        self.assertEqual(read(both), both)
        for node in ("24.x", "unknown", None):
            with self.assertRaises(ValueError):
                read(sentry, node)
        for settings in ({}, dict(sentry, VITE_GA_MEASUREMENT_ID="bad"), dict(both, VITE_SENTRY_DSN="bad")):
            with self.assertRaises((ValueError, RuntimeError)):
                read(settings)

    def test_scummweb_submission_rechecks_project_run_revision_and_readiness(self):
        cfg = dict(repository="tsilva/scummweb", githubRepositoryId=1194484994, vercelProjectId="prj_1")
        policy = d.RELEASES["1194484994"]
        host = "scummweb-test-tsilvas-projects.vercel.app"
        result = dict(status="ok", deployment=dict(id="dpl_1", url="https://" + host))
        with patch.dict(os.environ, RUNNER_TEMP="/runner", PUBLIC_MANIFEST=self.digest,
                        RUNTIME_MANIFEST=self.digest, VERCEL_TOKEN="synthetic"):
            tags = d.receipt(self.sha, self.digest, policy)
            row = dict(id="dpl_1", url=host, projectId="prj_1", target="production", meta=tags, readyState="READY")
            with patch.object(d.subprocess, "run") as client, patch.object(d.time, "sleep"), \
                    patch.object(d.api, "vercel_request", side_effect=[dict(row, readyState="BUILDING"), row]):
                client.return_value = d.subprocess.CompletedProcess([], 0, json.dumps(result).encode(), b"")
                self.assertEqual(d.stage(cfg, policy, self.root, self.sha, self.digest, ((7, 5, 0, 0, 0, 0), (0, 0, 0))), "dpl_1")
                args = client.call_args.args[0]
                self.assertIn("prebuiltBytesV1=7-5-0-0-0-0", args)
                self.assertIn("/verified-vercel-cli/", args[0])
                for flag in ("--no-wait", "--prebuilt", "--skip-domain", "--prod", "--archive=tgz"):
                    self.assertIn(flag, args)
                self.assertNotIn("synthetic", str(args))
            for bad in (dict(projectId="prj_other"), dict(id="dpl_other"), dict(url="other"),
                        dict(readyState="ERROR"), dict(meta=dict(tags, prebuiltCommit="b" * 40)),
                        dict(meta=dict(tags, prebuiltRun="99")), dict(meta=dict(tags, packageDigest="bad"))):
                with patch.object(d.api, "vercel_request", return_value=dict(row, **bad)), self.assertRaises(ValueError):
                    d.confirm_submission(cfg, result, tags)

    def test_upload_categories_never_return_client_text(self):
        for message, label in ((b"rate_limit", "deployment quota"), (b"ENOENT", "upload file"),
                               (b"invalid_config", "project configuration"), (b"unknown", "client rejection")):
            result = d.subprocess.CompletedProcess([], 1, b"", message + b" private-provider-text")
            self.assertEqual(d.upload_failure(result), label)

    def test_onlyfans_first_sync_requires_project_verification_before_writes(self):
        policy = d.RELEASES["1514899483"]
        self.assertEqual(policy["operations"], ["sync", "settings", "stage", "promote"])
        self.assertTrue(policy["manualOnly"])
        self.assertEqual(policy["sync"], ["runtime"])
        cfg = dict(d.fleet.REGISTRY["1514899483"], githubRepositoryId=1514899483)
        with patch.dict(os.environ, OPERATION="sync"), \
                patch.object(d, "authorize", return_value=(cfg, policy, self.sha, self.sha)), \
                patch.object(d.fleet, "login", return_value="fixture"), \
                patch.object(d.fleet, "read", return_value="fixture"), \
                patch.object(d.api, "verify_vercel") as verify, patch.object(d, "synchronize") as sync, \
                patch.object(d.fleet, "live_deployment") as live:
            verify.side_effect = ValueError()
            with self.assertRaises(SystemExit):
                d.main()
            sync.assert_not_called()
            verify.side_effect = None
            verify.return_value = {"id": cfg["vercelProjectId"], "targets": {}}
            domain = {"name": cfg["productionDomains"][0], "verified": True, "projectId": cfg["vercelProjectId"]}
            with patch.object(d.api, "vercel_request", side_effect=[domain, d.api.ProviderHTTPError(404)]):
                d.main()
            sync.assert_called_once_with(cfg, policy)
            live.assert_not_called()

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

    def test_scummbench_requires_anonymous_denial_on_exact_deployment(self):
        host = "scummbench-abc-tsilvas-projects.vercel.app"
        location = "https://vercel.com/sso-api?url=https://" + host + "/"
        with patch.object(d, "HTTPSConnection") as connect:
            with self.assertRaises(ValueError):
                d.check_scummbench_preview(host + ".example.org")
            connect.assert_not_called()
            connection = connect.return_value
            response = connection.getresponse.return_value
            headers = {"Location": location, "Cache-Control": "private, no-store"}
            response.getheader.side_effect = headers.get
            response.status = 302
            d.check_scummbench_preview(host)
            connection.request.assert_called_once_with("GET", "/")
            connection.close.assert_called_once()
            for status, target, cache in [(200, location, "no-store"), (302, location, "public"),
                                          (302, location + "other", "no-store"),
                                          (302, location.replace("vercel.com", "example.org"), "no-store")]:
                response.status = status
                headers.update({"Location": target, "Cache-Control": cache})
                with self.assertRaises(ValueError):
                    d.check_scummbench_preview(host)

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

    def test_asset_receipts_and_build_permissions(self):
        for name in ("yomiru", "riftburn", "scummweb"):
            with self.subTest(name=name), patch.dict(os.environ, PUBLIC_MANIFEST=self.digest, RUNTIME_MANIFEST=self.digest):
                tags = d.receipt(self.sha, self.digest, dict(assets=True, layout=name))
                self.assertEqual(tags[name + "PublicManifest"], self.digest)
                self.assertEqual(tags[name + "BuildCommit"], self.sha)
                self.assertEqual(tags[name + "BuildRun"], "12")
                self.assertEqual(tags["prebuiltRunAttempt"], "1")
                if name == "scummweb":
                    self.assertEqual(tags["scummwebRuntimeManifest"], self.digest)
                if name == "yomiru":
                    self.assertEqual(tags["yomiruReleaseVersion"], self.sha[:12])
        workflow = (Path(__file__).parents[2] / "workflows/broker-r2.yml").read_text()
        build = workflow.split("\n  build:\n")[1].split("\n  stage:\n")[0]
        self.assertIn("needs: settings", build)
        self.assertNotIn("id-token", build)
        self.assertNotIn("VERCEL_TOKEN", workflow)
        self.assertNotIn("secrets.", workflow)

    def test_custom_dispatch_refuses_nested_substitution_and_skipped_promotion(self):
        cfg = dict(repository="tsilva/yomiru", githubRepositoryId=1462854175)
        event = self.root / "event"
        with patch.object(d.fleet, "registered", return_value=cfg), \
                patch.object(d.fleet, "revision", return_value=(self.sha, self.sha)), \
                patch.object(d.api, "context", return_value=self.sha), \
                patch.object(d.api, "request", return_value={"content": "dGFtcGVyZWQ="}) as get, \
                patch.dict(os.environ, GITHUB_EVENT_NAME="workflow_dispatch", GH_TOKEN="test",
                           GITHUB_EVENT_PATH=str(event)):
            for inputs in [{"release_sha": "b" * 40}, {"release_sha": self.sha, "stage_prebuilt": "true"},
                           {"release_sha": self.sha, "cache_audit": "true"}]:
                event.write_text(json.dumps({"inputs": inputs}))
                with self.assertRaises(ValueError):
                    d.authorize("promote")
            get.assert_not_called()
            event.write_text(json.dumps({"inputs": {"release_sha": self.sha}}))
            with self.assertRaises(ValueError):
                d.authorize("promote")
            self.assertIn("prebuilt-delivery.yml?ref=" + self.sha, get.call_args.args[1])
            with patch.dict(os.environ, GITHUB_EVENT_NAME="workflow_run"):
                with self.assertRaises(ValueError):
                    d.authorize("stage")

    def test_yomiru_already_live_requires_matching_provenance(self):
        cfg = dict(repository="tsilva/yomiru", vercelProjectId="prj_1")
        with patch.dict(os.environ, PUBLIC_MANIFEST=self.digest):
            tags = d.receipt(self.sha, self.digest, dict(layout="yomiru", assets=True))
        row = dict(id="dpl_1", projectId="prj_1", prebuilt=True, target="production", readyState="READY", meta=tags)
        with patch.object(d.api, "vercel_request", return_value=row) as get, patch.object(d, "output") as send:
            d.inspect_live(cfg, "dpl_1", self.sha)
            send.assert_called_with("already", "true")
            for key in ("prebuiltRun", "prebuiltRunAttempt", "yomiruPublicManifest", "prebuiltCommit", "yomiruReleaseVersion"):
                get.return_value = dict(row, meta=dict(tags, **{key: "x"}))
                with self.assertRaises(ValueError):
                    d.inspect_live(cfg, "dpl_1", self.sha)

    def test_nested_release_requires_actual_broker_and_exact_adapter(self):
        for rid in ("1497743468", "1194484994"):
            self.assertEqual(set(d.RELEASES[rid]["workflows"]), {"prebuilt-delivery.yml"})
        data = b"    uses: tsilva/.github/.github/workflows/vercel-fleet.yml@PIN\n"
        digest = d.hashlib.sha256(data).hexdigest()

        def row(raw):
            return {"content": d.base64.b64encode(raw).decode()}

        ok = data.replace(b"PIN", self.sha.encode())
        d.validate_adapter(row(ok), self.sha, digest)
        for bad in (b"", data, ok + b"extra", ok.replace(b"vercel-fleet", b"other"),
                    ok.replace(self.sha.encode(), b"1" * 40)):
            with self.assertRaises(ValueError):
                d.validate_adapter(row(bad), self.sha, digest)

    def test_isolated_jobs(self):
        folder = Path(__file__).parents[2] / "workflows"
        broker = (folder / "vercel-fleet.yml").read_text()
        self.assertIn("repository: tsilva/.github", broker)
        self.assertNotIn("secrets.VERCEL_TOKEN", broker)
        self.assertNotIn("npm run", broker)
        build = (folder / "broker-prebuilt.yml").read_text().split("\n  deliver:\n")[1].split("\n  stage:\n")[0]
        for denied in ("id-token:", "secrets.", "environment: Production", "VERCEL_TOKEN"):
            self.assertNotIn(denied, build)
