import base64
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, Mock

import application_worker as w

SHA, PIN = "a"*40, "b"*40


class Applications(unittest.TestCase):
    def setUp(self):
        env = dict(GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_RUN_ATTEMPT="1", GITHUB_RUN_ID="123",
                   GITHUB_REF="refs/heads/main", GITHUB_TRIGGERING_ACTOR="tsilva", GITHUB_ACTOR_ID="26742",
                   GITHUB_REPOSITORY_OWNER_ID="26742", GITHUB_SHA=SHA, SHARED_DELIVERY_REVISION=PIN,
                   BUILD_REVISION=PIN, PACKAGE_ID="42", GH_TOKEN="fixture")
        changes = patch.dict(os.environ, env, clear=True)
        changes.start()
        self.addCleanup(changes.stop)

    def test_registered_callers(self):
        self.assertEqual(len(w.APPS), 8)
        for name, row in w.APPS.items():
            repo, rid = row["repository"], str(row["githubRepositoryId"])
            os.environ.update(GITHUB_REPOSITORY=repo, GITHUB_REPOSITORY_ID=rid,
                              GITHUB_WORKFLOW_REF=repo+"/"+row["caller"]+"@refs/heads/main")
            def responses(body):
                return [{"object":{"sha":SHA}},dict(type="file", encoding="base64",
                                                     content=base64.b64encode(body).decode())]
            with self.subTest(name), patch.object(w.api,"request") as fetch, patch.object(w.api,"verify_ci") as ci:
                data = w.caller(name, PIN).encode()
                fetch.side_effect = responses(data)
                self.assertEqual(w.authorize(name)["sha"], SHA)
                ci.assert_called_once_with(row, SHA)
                fetch.side_effect = responses(data+b"# changed")
                with self.assertRaises(ValueError):
                    w.authorize(name)
                for field, value in (("GITHUB_REPOSITORY_ID","1"), ("GITHUB_RUN_ATTEMPT","2"),
                                     ("GITHUB_ACTOR_ID","1"), ("BUILD_REVISION",SHA)):
                    with patch.dict(os.environ,{field:value}), self.assertRaises(ValueError):
                        w.authorize(name)
                with patch.dict(row, key=w.shared.secret_key(next(iter(w.shared.WORKERS)))), self.assertRaises(ValueError):
                    w.authorize(name)
                with self.assertRaises(ValueError):
                    w.shared.secret_key(name)

    def test_new_version_read_is_bounded(self):
        not_found = w.api.ProviderHTTPError(404)
        with patch.object(w.time, "sleep") as sleep:
            read = Mock(side_effect=[not_found, {}])
            w.verify_upload(read, "new", {}, {})
            sleep.assert_called_once_with(1)
            for effect, attempts in ((not_found, 4), (w.api.ProviderHTTPError(403), 1),
                                     (w.api.ProviderHTTPError(500), 1), (ValueError(), 1)):
                read = Mock(side_effect=effect)
                with self.assertRaises((ValueError, w.api.ProviderHTTPError)):
                    w.verify_upload(read, "new", {}, {})
                self.assertEqual(read.call_count, attempts)
            read = Mock(return_value={"ROOM": "other"})
            with self.assertRaises(ValueError):
                w.verify_upload(read, "new", {}, {})
            read.assert_called_once()

    def test_pending_version_blocks_upload(self):
        cf = Mock()
        cf.request.return_value = {"items": [{"id": "unreviewed"}]}
        with self.assertRaises(ValueError):
            w.stage(cf, w.APPS["riftburn-arena"], {}, {})
        cf.upload.assert_not_called()
        cf.promote.assert_not_called()

    def test_listing_retries_only_the_known_predecessor(self):
        cf = Mock()
        def page(uid):
            return {"items": [{"id": uid}]}
        with patch.object(w.time, "sleep") as sleep:
            cf.request.side_effect = [page("old"), page("new")]
            w.verify_latest(cf, "old", "new")
            sleep.assert_called_once_with(1)
            for effect, attempts in (([page("other")], 1), ([page("old")] * 4, 4),
                                     (w.api.ProviderHTTPError(404), 1)):
                cf.request.reset_mock()
                cf.request.side_effect = effect
                with self.assertRaises((ValueError, w.api.ProviderHTTPError)):
                    w.verify_latest(cf, "old", "new")
                self.assertEqual(cf.request.call_count, attempts)
        cf.upload.assert_not_called()
        cf.promote.assert_not_called()

    def test_only_exact_registered_candidates_can_be_resumed(self):
        for name in ("chatex-rooms", "dontflinch-companion"):
            with self.subTest(worker=name):
                self.check_recovery(name)

    def check_recovery(self, name):
        row = w.RECOVERY[name]
        cfg = dict(w.APPS[name], name=name)
        uid = row["version"]
        package = row["digest"]
        spaces = {"ROOMS": "a", "USERS": "b"}
        record = {"id": uid}
        listing = {"items": [record]}
        cf = Mock()
        with patch.object(w, "inspect", return_value=spaces) as inspect:
            cf.request.side_effect = [listing, record]
            annotations = {"workers/tag": row["source"][:12], "workers/message": row["source"] + " " + package}
            self.assertEqual(w.recovery(cf, cfg, package, spaces), (uid, annotations))
            inspect.assert_called_once_with(cfg, record, uid, annotations)
            self.assertIsNone(w.recovery(cf, dict(cfg, name="riftburn-arena"), package, spaces))
            for modified, digest, latest, ns in (
                    (cfg, package + "0", uid, spaces), (dict(cfg, previous=uid), package, uid, spaces),
                    (cfg, package, cfg["previous"], spaces), (cfg, package, uid, {})):
                cf.request.side_effect = [{"items": [{"id": latest}]}, record]
                with self.assertRaises(ValueError):
                    w.recovery(cf, modified, digest, ns)
        cf.upload.assert_not_called()
        cf.promote.assert_not_called()

    def test_resume_checks_and_promotes_without_reupload(self):
        r = w.RECOVERY["chatex-rooms"]
        name, uid, previous = "chatex-rooms", r["version"], r["previous"]
        cfg = dict(w.APPS[name], name=name, sha=SHA, pin=PIN)
        annotations = {"workers/tag": r["source"][:12], "workers/message": r["source"] + " " + r["digest"]}
        items = w.bindings(name)
        for binding in items:
            if binding["type"] == "durable_object_namespace":
                binding["namespace_id"] = binding["name"].lower()
        runtime = dict(compatibility_date=cfg["date"], compatibility_flags=["nodejs_compat"], migration_tag="v1")
        resources = dict(bindings=items, script_runtime=runtime)
        results = {
            "/versions/" + previous: dict(id=previous, resources=resources),
            "/versions/" + uid: dict(id=uid, resources=resources, annotations=annotations),
            "/versions?per_page=1": {"items": [{"id": uid}]},
        }
        cf = Mock()
        cf.active.return_value = previous
        cf.request.side_effect = results.__getitem__
        cf.promote.side_effect = lambda value: setattr(cf.active, "return_value", value)
        with patch.object(w, "authorize", return_value=cfg), patch.object(w, "health"), \
                patch.object(w.rooms, "check_secret"), patch.object(w.shared, "_read_key", return_value="fixture"), \
                patch.object(w.shared, "Versions", return_value=cf), patch("builtins.print"):
            args = cfg, dict(digest=r["digest"], id=42), {"index.js": b"export default {}"}
            w.deliver(*args, False)
            for change in ({"workers/message": "other"}, {"workers/tag": "other"}):
                with patch.dict(annotations, change), self.assertRaises(ValueError):
                    w.deliver(*args, True)
            cf.promote.assert_not_called()
            w.deliver(*args, True)
            cf.promote.assert_called_once_with(uid)
            cf.upload.assert_not_called()

    def test_package(self):
        for row in w.APPS.values():
            modules = {k:b"export default {}" for k in row["modules"]}
            data = w.encode(modules)
            self.assertEqual(w.unpack(row, data), modules)
            for bad in (b"{}", data+b" ", w.encode({"../other.js":b"bad"}), w.encode({k:b"" for k in modules})):
                with self.assertRaises(ValueError):
                    w.unpack(row, bad)

    def test_binding_drift(self):
        for name, row in w.APPS.items():
            cfg = dict(row, name=name)
            items = w.bindings(name)
            for b in items:
                if b["type"] == "durable_object_namespace":
                    b["namespace_id"] = b["name"].lower()
            runtime = dict(compatibility_date=cfg["date"], migration_tag="v1" if any(
                b["type"] == "durable_object_namespace" for b in items) else "",
                compatibility_flags=["nodejs_compat"] if name=="chatex-rooms" else [])
            record = dict(id=cfg["previous"], resources=dict(bindings=items, script_runtime=runtime))
            w.inspect(cfg, record, record["id"])
            items.append(dict(name="extra",type="secret_text"))
            with self.assertRaises(ValueError):
                w.inspect(cfg, record, record["id"])
            items.pop()
            if items:
                items[0]["type"]="unexpected"
                with self.assertRaises(ValueError):
                    w.inspect(cfg, record, record["id"])

    def test_no_write_on_check_and_unreviewed_promotion(self):
        name = "scummweb-privacy-prompt"
        cfg = dict(w.APPS[name],name=name,sha=SHA,pin=PIN)
        cf = Mock()
        cf.active.return_value = cfg["previous"]
        body = w.encode({"privacy-prompt.mjs":b"export default {}"})
        item = dict(digest="sha256:"+w.digest(body),id=42,name="module.json",size_in_bytes=len(body))
        with tempfile.TemporaryDirectory() as tmp, patch.object(w,"authorize",return_value=cfg), \
                patch.object(w,"artifact",return_value=item), patch.object(w,"inspect",return_value={}), \
                patch.object(w,"health"), patch.object(w.shared,"_read_key",return_value="fixture") as key, \
                patch.object(w.shared,"Versions",return_value=cf), patch("builtins.print"):
            root = Path(tmp).resolve()
            (root/"worker-transfer").mkdir()
            (root/"worker-transfer"/item["name"]).write_bytes(body)
            os.environ.update(RUNNER_TEMP=str(root),WORKER_NAME=name,PROMOTE="true",REVIEWED_SHA256="0"*64)
            with self.assertRaises(ValueError):
                w.main()
            key.assert_not_called()
            os.environ["PROMOTE"]="false"
            w.main()
            key.assert_called_once_with(cfg,dict(cfg,**w.shared.ACCESS),w.WORKFLOW)
            cf.upload.assert_not_called()
            cf.promote.assert_not_called()

    def test_nesvibes_requires_current_binding_on_every_version(self):
        name = "nesvibes-site-asset-publisher"
        cfg = dict(w.shared.WORKERS[name],name=name)
        grant = dict(w.shared.GRANTS[name],**w.shared.ACCESS)
        obj = w.shared.Versions(cfg,grant,"fixture")
        resources = dict(script_runtime=dict(compatibility_date=grant["date"]),bindings=w.shared.bindings(cfg,grant))
        record = dict(id=grant["previous"],resources=resources)
        obj.request = Mock(return_value=record)
        revision = resources["bindings"][1]
        self.assertEqual(revision["text"], "5f2a5338a36d1bbe3b7f60af10b939336aa99f0d")
        for uid in (grant["previous"], "fabe6554-624d-4a61-b486-48cd07750797",
                    "11223344-0000-0000-0000-000000000001"):
            with self.subTest(version=uid):
                record["id"] = uid
                revision["text"] = cfg["revision"]
                obj.verify(uid)
                revision["text"] = "49a12c42579682db8ed2978388d6a6cb8c3405f5"
                with self.assertRaises(ValueError):
                    obj.verify(uid)
