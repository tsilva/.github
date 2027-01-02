import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, Mock

import worker_release as w

PREV = "12345678-0000-0000-0000-000000000001"
NEXT = "12345678-0000-0000-0000-000000000002"
NAME = "turbotoot-site-asset-publisher"
MODULE = b"export default {}"
SHA = "a"*40
PIN = "b"*40


class Delivery(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.cfg = dict(w.WORKERS[NAME], name=NAME, pin=PIN, sha=SHA, sha256=w.digest(MODULE))
        self.grant = dict(previous=PREV, key=w.secret_key(NAME), subject="repo:tsilva/turbotoot",
                          bucket="fixture", date="2026-01-01", flags=[])
        env = dict(GITHUB_REPOSITORY=self.cfg["repository"], GITHUB_REPOSITORY_ID=str(self.cfg["githubRepositoryId"]),
                   GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_RUN_ATTEMPT="1", GITHUB_RUN_ID="123",
                   GITHUB_REF="refs/heads/main", GITHUB_TRIGGERING_ACTOR="tsilva", GITHUB_ACTOR_ID="26742",
                   GITHUB_REPOSITORY_OWNER_ID="26742", GITHUB_SHA=SHA, RUNNER_TEMP=str(self.root),
                   GITHUB_WORKFLOW_REF="tsilva/turbotoot/.github/workflows/release-"+NAME+".yml@refs/heads/main",
                   GITHUB_STEP_SUMMARY=str(self.root/"summary"), SHARED_DELIVERY_REVISION=PIN,
                   BUILD_REVISION=PIN, PACKAGE_ID="42", GH_TOKEN="fixture")
        changes = patch.dict(os.environ, env, clear=True)
        changes.start()
        self.addCleanup(changes.stop)

    def test_owner_revision_ci_and_caller(self):
        import base64
        data = w.caller(NAME, PIN).encode()
        with patch.object(w.api,"request") as fetch, patch.object(w.api,"verify_ci") as ci:
            def responses(body):
                return [{"object":{"sha":SHA}},dict(type="file",encoding="base64",
                                                     content=base64.b64encode(body).decode())]
            fetch.side_effect = responses(data)
            self.assertEqual(w.authorize(NAME)["pin"], PIN)
            ci.assert_called_once()
            fetch.side_effect = responses(data+b"# changed")
            with self.assertRaises(ValueError):
                w.authorize(NAME)
            for key, value in [("GITHUB_RUN_ATTEMPT","2"),("GITHUB_REF","refs/heads/dev"),
                               ("GITHUB_ACTOR_ID","9"),("BUILD_REVISION","a"*40),
                               ("GITHUB_REPOSITORY_ID","5"),("GITHUB_EVENT_NAME","push")]:
                with patch.dict(os.environ,{key:value}), self.assertRaises(ValueError):
                    w.authorize(NAME)
            with self.assertRaises(ValueError):
                w.authorize("yomiru-site-asset-publisher")

    def test_missing_or_shared_grant(self):
        with patch.object(w, "GRANTS", {}), self.assertRaises(KeyError):
            w.enrollment(self.cfg)
        with patch.object(w,"GRANTS",{NAME:self.grant}):
            self.assertEqual(w.enrollment(self.cfg),dict(self.grant,**w.ACCESS))
            w.GRANTS["other"] = self.grant
            with self.assertRaises(ValueError):
                w.enrollment(self.cfg)

    def test_cross_project_grants_rejected(self):
        for bad in [dict(subject="repo:tsilva/other"),dict(identity=NEXT),dict(vault=NEXT),dict(account="f"*32)]:
            with patch.object(w,"GRANTS",{NAME:dict(self.grant,**bad)}), self.assertRaises(ValueError):
                w.enrollment(self.cfg)
        for key, value in [("identity", w.fleet.IDENTITY),
                           ("vault", next(iter(w.fleet.REGISTRY.values()))["vault"])]:
            with patch.object(w, "GRANTS", {NAME:self.grant}), patch.dict(w.ACCESS,{key:value}), self.assertRaises(ValueError):
                w.enrollment(self.cfg)

    @patch.object(w, "health")
    def test_download_preflight_never_reads_deploy_credentials(self, health):
        with patch.object(w, "authorize", return_value=self.cfg), patch.object(w, "GRANTS", {NAME:self.grant}), \
                patch.object(w, "artifact") as metadata, patch.object(w, "credential") as credentials, \
                patch.dict(os.environ, {"WORKER_NAME": NAME}), patch.object(w.sys, "argv", ["-c"]):
            w.main("check")
            metadata.assert_called_once_with(self.cfg)
            health.assert_called_once_with(self.cfg)
            health.side_effect = ValueError()
            with self.assertRaises(ValueError):
                w.main("check")
            credentials.assert_not_called()
            metadata.side_effect = ValueError()
            with self.assertRaises(ValueError):
                w.main()
            credentials.assert_not_called()

    def test_public_probes_identify_delivery_and_reject_challenges(self):
        with patch.object(w.urllib.request, "build_opener") as build:
            request = build.return_value.open
            for status, headers, valid in [
                (401, {"Cache-Control": "no-store"}, True),
                (401, {"Cache-Control": "no-store", "cf-mitigated": "challenge"}, False),
                (401, {}, False), (403, {"Cache-Control": "no-store"}, False),
            ]:
                request.side_effect = w.urllib.error.HTTPError("https://example.test", status, "", headers, None)
                if valid:
                    w.health(self.cfg)
                else:
                    with self.assertRaises(ValueError):
                        w.health(self.cfg)
                self.assertEqual(request.call_args.args[0].header_items(), [("User-agent", "production-delivery")])
            request.side_effect = None
            response = request.return_value.__enter__.return_value
            response.status = 200
            response.headers = {"X-ScummBench-Page": "public-results-v1", "X-ScummBench-Cache": "HIT"}
            with self.assertRaises(ValueError):
                w.health(dict(self.cfg, adapter="homepage"))
            self.assertEqual(request.call_args.args[0].full_url, "https://scummbench.tsilva.eu/replays.html")
            self.assertEqual(request.call_args.args[0].get_header("User-agent"), "production-delivery")

    def test_reviewed_grants_and_adapters(self):
        for name in w.GRANTS:
            w.enrollment(dict(w.WORKERS[name], name=name))
        for name, row in w.WORKERS.items():
            self.assertIn(row["adapter"], {"next","protected","special","direct","demolab","nesvibes",
                                           "monitor","observer","homepage"})
            self.assertRegex(row["sha256"], "^[a-f0-9]{64}$")
        with self.assertRaises(KeyError):
            w.caller("unregistered-application", PIN)

    def test_shared_login_reads_only_the_registered_key(self):
        other = "riftburn-site-asset-publisher"
        grants = {NAME:self.grant, other:dict(self.grant, bucket="other", key=w.secret_key(other),
                                               subject="repo:tsilva/riftburn")}
        env = dict(ACTIONS_ID_TOKEN_REQUEST_URL="https://test.actions.githubusercontent.com/token?x=1",
                   ACTIONS_ID_TOKEN_REQUEST_TOKEN="fixture")
        cfg = dict(self.cfg, caller=".github/workflows/release-"+NAME+".yml")
        with patch.dict(os.environ,env), patch.object(w,"GRANTS",grants), patch.object(w.fleet,"claims"), \
                patch.object(w.api,"request") as fetch:
            grant = w.enrollment(cfg)
            second = w.enrollment(dict(w.WORKERS[other], name=other))
            self.assertEqual(second["identity"],grant["identity"])
            self.assertNotEqual(second["key"],grant["key"])
            with self.assertRaises(ValueError):
                w.credential(cfg, second)
            with self.assertRaises(ValueError):
                w.enrollment(dict(cfg, name=other))
            with patch.dict(self.grant, key=second["key"]), self.assertRaises(ValueError):
                w.enrollment(cfg)
            fetch.assert_not_called()
            item = dict(workspace=grant["vault"], environment="prod", secretPath="/", type="shared",
                        secretKey=grant["key"], secretValue="fixture")
            for change in [{},{"secretKey":second["key"]},{"secretPath":"/other"},{"workspace":PREV},
                           {"environment":"dev"},{"type":"personal"}]:
                fetch.reset_mock()
                fetch.side_effect=[dict(value="jwt"),dict(accessToken="session"),dict(secret=dict(item,**change))]
                if change:
                    with self.assertRaises(ValueError):
                        w.credential(cfg, grant)
                else:
                    self.assertEqual(w.credential(cfg, grant),"fixture")
                self.assertEqual(fetch.call_count,3)
                url=fetch.call_args.args[1]
                self.assertTrue(url.startswith(w.SECRETS + "/" + grant["key"] + "?"))
                self.assertIn("includeImports=false",url)
                self.assertIn("expandSecretReferences=false",url)

    def test_read_only_dispatch_never_stages_or_promotes(self):
        with patch.object(w, "authorize", return_value=self.cfg), patch.object(w,"GRANTS",{NAME:self.grant}), \
                patch.object(w,"read_module",return_value=MODULE), patch.object(w,"credential",return_value="test"), \
                patch.object(w,"Versions") as versions, patch.object(w,"health"), patch.object(w.sys,"argv",["-c"]), \
                patch.dict(os.environ,WORKER_NAME=NAME,PROMOTE="false"):
            cf=versions.return_value
            cf.active.return_value=PREV
            w.main()
            cf.verify.assert_called_once_with(PREV)
            cf.active.return_value=NEXT
            with self.assertRaises(ValueError):
                w.main()
            cf.stage.assert_not_called()
            cf.promote.assert_not_called()

    def test_artifact_provenance(self):
        rid = self.cfg["githubRepositoryId"]
        row = dict(id=42, name=NAME+".mjs", expired=False, size_in_bytes=len(MODULE),
                   digest="sha256:"+w.digest(MODULE), workflow_run=dict(id=123,head_branch="main",
                   head_sha=SHA,repository_id=rid,head_repository_id=rid))
        file = self.root/"worker-transfer"/row["name"]
        file.parent.mkdir()
        file.write_bytes(MODULE)
        with patch.object(w.api,"request",return_value=row):
            self.assertEqual(w.read_module(self.cfg),MODULE)
            for obj,key,value in [(row,"expired",True),(row,"name","wrong"),(row,"digest","other"),
                                  (row["workflow_run"],"id",122),(row["workflow_run"],"head_repository_id",0)]:
                with patch.dict(obj,{key:value}), self.assertRaises(ValueError):
                    w.read_module(self.cfg)
            file.write_bytes(b"x"*len(MODULE))
            with self.assertRaises(ValueError):
                w.read_module(self.cfg)

    def test_binding_and_runtime_drift(self):
        client = w.Versions(self.cfg,dict(self.grant,**w.ACCESS),"fake")
        runtime = dict(compatibility_date=self.grant["date"],compatibility_flags=[])
        binding = dict(name="SITE_ASSETS",type="r2_bucket",bucket_name="fixture")
        row = dict(id=PREV,resources=dict(script_runtime=runtime,bindings=[binding]))
        with patch.object(client,"request",return_value=row):
            client.verify(PREV)
            for obj,key,value in [(binding,"bucket_name","other"),(runtime,"compatibility_flags",["nodejs_compat"]),
                                  (row["resources"],"bindings",[binding,binding]),(row,"id",NEXT)]:
                with patch.dict(obj,{key:value}), self.assertRaises(ValueError):
                    client.verify(PREV)

    def test_only_newly_staged_version_visibility_is_retried(self):
        missing = w.api.ProviderHTTPError(404)
        with patch.object(w, "authorize", return_value=self.cfg), patch.object(w, "health"), \
                patch.object(w.time, "sleep"), patch("builtins.print"):
            for failure, calls in [(missing, 4), (w.api.ProviderHTTPError(403), 1), (ValueError(), 1)]:
                client = Mock()
                client.active.return_value = PREV
                client.stage.return_value = NEXT
                client.verify.side_effect = [None] + [failure] * calls
                with self.assertRaises(type(failure)):
                    w.publish(self.cfg, self.grant, MODULE, client)
                self.assertEqual(client.verify.call_count, calls + 1)
                client.stage.assert_called_once()
                client.promote.assert_not_called()
            client = Mock()
            client.active.side_effect = [PREV, PREV, NEXT, NEXT]
            client.stage.return_value = NEXT
            client.verify.side_effect = [None, missing, None, None, None]
            w.publish(self.cfg, self.grant, MODULE, client)
            self.assertEqual([x.args[0] for x in client.verify.call_args_list],
                             [PREV, NEXT, NEXT, PREV, NEXT])
            client.stage.assert_called_once()
            client.promote.assert_called_once_with(NEXT)

    def test_rollout_blocks_drift_and_no_false_success(self):
        with patch.object(w,"authorize",return_value=self.cfg), patch.object(w,"health") as health, patch("builtins.print"):
            for versions in [[NEXT], [PREV,NEXT]]:
                client=Mock()
                client.active.side_effect=versions
                client.stage.return_value=NEXT
                with self.assertRaises(ValueError):
                    w.publish(self.cfg,self.grant,MODULE,client)
                client.promote.assert_not_called()
            for failed in [True,False]:
                client=Mock()
                client.stage.return_value=NEXT
                client.active.side_effect=[PREV,PREV,NEXT,NEXT]
                health.side_effect=ValueError if failed else None
                if failed:
                    with self.assertRaises(ValueError):
                        w.publish(self.cfg,self.grant,MODULE,client)
                    self.assertFalse((self.root/"summary").exists())
                else:
                    w.publish(self.cfg,self.grant,MODULE,client)
                    result=(self.root/"summary").read_text()
                    for value in (PREV,NEXT,SHA,PIN,w.digest(MODULE)):
                        self.assertIn(value,result)
                client.promote.assert_called_once_with(NEXT)

    def test_workflow_boundaries(self):
        path=w.ROOT.parents[1]/"workflows"/w.WORKFLOW
        build,release=path.read_text().split("\n  release:\n")
        self.assertNotIn("id-token: write",build)
        self.assertNotIn("secrets.",build+release)
        self.assertLess(release.index("worker_release.main('check')"),release.index("actions/download-artifact@"))
        self.assertIn("skip-decompress: true",release)
        self.assertIn("sparse-checkout: .github/actions/production-delivery",release)
        self.assertNotIn("inputs.revision }}\n          path:",release)
        self.assertNotIn("run: node",release)
        self.assertNotIn("tubescribe-site-asset-publisher",w.WORKERS)
        for name,row in w.WORKERS.items():
            if "sha256" in row:
                self.assertIn("worker-release.yml@"+PIN, w.caller(name,PIN))
            else:
                with self.assertRaises(ValueError):
                    w.caller(name,PIN)
