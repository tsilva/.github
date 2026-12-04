import json
import os
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import prepare_next_sentry as prepare
import sentry_bundle as bundle
import sentry_upload as upload

RECEIPT = {
    "GITHUB_REPOSITORY_ID": "1228841811",
    "GITHUB_SHA": "a" * 40,
    "GITHUB_RUN_ID": "735",
    "GITHUB_RUN_ATTEMPT": "1",
}
DEBUG_ID = "549bb1af-73ed-5b62-87b7-8404d849a508"


class BundleTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.static = self.root / "output" / "static"
        self.static.mkdir(parents=True)
        env = patch.dict(os.environ, RECEIPT, clear=True)
        env.start()
        self.addCleanup(env.stop)

    def pair(self):
        script = self.static / "asset.js"
        script.write_text(f"export const app = true;\n//# debugId={DEBUG_ID}\n")
        source_map = self.static / "asset.js.map"
        source_map.write_text(json.dumps({"version": 3, "debug_id": DEBUG_ID}))
        return script, source_map

    def test_build_only_removes_maps_after_successful_encryption(self):
        script, source_map = self.pair()
        with patch.object(bundle, "transform_age", side_effect=bundle.BundleError("test")):
            with self.assertRaises(bundle.BundleError):
                bundle.pack(self.static, self.static.parent, self.root)
        self.assertTrue(source_map.is_file())
        with patch.object(bundle, "transform_age") as encrypt:
            bundle.pack(self.static, self.static.parent, self.root)
        self.assertTrue(script.is_file())
        self.assertFalse(source_map.exists())
        self.assertEqual(encrypt.call_args.args[-1].name, "sentry-maps-735-1.age")

    def test_maps_outside_the_static_site_block_staging(self):
        self.pair()
        (self.static.parent / "function.js.map").touch()
        with patch.object(bundle, "transform_age") as encrypt, self.assertRaises(bundle.BundleError):
            bundle.pack(self.static, self.static.parent, self.root)
        encrypt.assert_not_called()

    def test_prepared_maps_are_sealed_outside_the_deployment(self):
        _, source_map = self.pair()
        deployment = self.static.parent
        prepared = self.root / "sentry-browser-assets"
        self.static.rename(prepared)
        self.static.mkdir()
        with patch.object(bundle, "transform_age") as encrypt:
            bundle.pack(prepared, deployment, self.root, prepared=True)
        self.assertFalse((prepared / source_map.name).exists())
        self.assertTrue((prepared / "asset.js").is_file())
        self.assertEqual(encrypt.call_args.args[-1].name, "sentry-maps-735-1.age")

    def test_prepared_handoff_rejects_maps_left_in_the_deployment(self):
        self.pair()
        prepared = self.root / "sentry-browser-assets"
        prepared.mkdir()
        for path in self.static.iterdir():
            (prepared / path.name).write_bytes(path.read_bytes())
        with patch.object(bundle, "transform_age") as encrypt, self.assertRaises(bundle.BundleError):
            bundle.pack(prepared, self.static.parent, self.root, prepared=True)
        encrypt.assert_not_called()

    def test_framework_maps_follow_the_script_reference_and_strip_all_maps(self):
        script = self.static / "app-code.js"
        source_map = self.static / "map-hash.js.map"
        script.write_text(
            f"//# sourceMappingURL={source_map.name}\n//# debugId={DEBUG_ID}\n"
        )
        source_map.write_text(json.dumps({"version": 3, "debug_id": DEBUG_ID}))
        (self.static / "discarded.js.map").write_text("{}")
        (self.static / "app-style.css.map").write_text("{}")

        def copy_archive(_command, source, destination, _identity=None):
            destination.write_bytes(source.read_bytes())

        with patch.object(bundle, "transform_age", copy_archive):
            bundle.pack(self.static, self.static.parent, self.root, framework=True)
            self.assertFalse(list(self.static.rglob("*.map")))
            assets = self.root / "assets"
            self.assertEqual(bundle.unpack(self.root, assets, "synthetic identity"), 1)
            self.assertEqual({p.name for p in assets.iterdir()}, {script.name, source_map.name})

    def test_next_bundle_keeps_browser_and_server_maps_and_strips_function_copies(self):
        self.pair()
        server = self.root / ".next" / "server"
        route = server / "app" / "[gameSlug]"
        route.mkdir(parents=True)
        script = route / "[id].js"
        script.write_text(f"exports.handler = () => true;\n//# sourceMappingURL=%5Bid%5D.js.map\n//# debugId={DEBUG_ID}\n")
        source_map = route / "[id].js.map"
        source_map.write_text(json.dumps({"version": 3, "debugId": DEBUG_ID}))
        function = self.static.parent / "functions" / "game.func"
        function.mkdir(parents=True)
        deployed_map = function / source_map.name
        deployed_map.write_bytes(source_map.read_bytes())

        prepared = self.root / "sentry-next-server"
        prepare.copy_pairs(server.resolve(), prepared)

        def copy_archive(_command, source, destination, _identity=None):
            destination.write_bytes(source.read_bytes())

        with patch.object(bundle, "transform_age", copy_archive):
            bundle.pack(self.static, self.static.parent, self.root, next_server=prepared)
            assets = self.root / "assets"
            self.assertEqual(bundle.unpack(self.root, assets, "synthetic identity"), 2)
        self.assertTrue((assets / "asset.js.map").is_file())
        server_assets = assets / "__next_server__"
        [uploaded_script] = server_assets.rglob("*.js")
        [uploaded_map] = server_assets.rglob("*.js.map")
        self.assertEqual(uploaded_script.read_bytes(), script.read_bytes())
        self.assertEqual(uploaded_map.read_bytes(), source_map.read_bytes())
        self.assertFalse(list(self.static.parent.rglob("*.map")))

    def test_skips_only_empty_maps_for_known_workflow_sdk_route_wrappers(self):
        server = self.root / ".next" / "server"
        empty_map = {"version": 3, "sources": [], "sections": []}
        flow = server / "app/.well-known/workflow/v1/flow/route.js"
        webhook = server / "app/.well-known/workflow/v1/webhook/[token]/route.js"
        ordinary = server / "app/custom/route.js"
        for script, source_map in (
            (flow, empty_map),
            (webhook, empty_map | {"mappings": "AAAA", "sources": ["webhook.ts"]}),
            (ordinary, empty_map),
        ):
            script.parent.mkdir(parents=True)
            script.write_text(str(script.relative_to(server)))
            script.with_suffix(".js.map").write_text(json.dumps(source_map))

        prepared = self.root / "sentry-server"
        prepare.copy_pairs(server.resolve(), prepared)
        self.assertEqual(
            {path.read_text() for path in prepared.rglob("*.js")},
            {str(path.relative_to(server)) for path in (webhook, ordinary)},
        )
        pairs = bundle.framework_pairs(prepared.resolve(), set(prepared.resolve().rglob("*.map")))
        for script, source_map in pairs:
            with self.subTest(script=script), self.assertRaises(bundle.BundleError):
                bundle.verify_pair(script, source_map)

    def test_map_requires_matching_debug_id(self):
        script, source_map = self.pair()
        source_map.write_text(json.dumps({"version": 3, "debug_id": "wrong"}))
        with self.assertRaises(bundle.BundleError):
            bundle.verify_pair(script, source_map)

    def test_consumer_rejects_other_run_attempts_and_paths(self):
        encrypted = self.root / bundle.artifact_name()
        encrypted.write_bytes(b"synthetic ciphertext")
        assets = self.root / "assets"
        for manifest, name in (
            (RECEIPT | {"GITHUB_RUN_ATTEMPT": "2"}, "asset.js"),
            (RECEIPT, "../asset.js"),
        ):
            def decrypt(_command, _source, destination, _identity):
                with zipfile.ZipFile(destination, "w") as archive:
                    archive.writestr(bundle.MANIFEST, json.dumps(manifest))
                    archive.writestr(name, "script")
                    archive.writestr(name + ".map", "map")

            with self.subTest(name=name), patch.object(bundle, "transform_age", decrypt):
                with self.assertRaises(bundle.BundleError):
                    bundle.unpack(self.root, assets, "synthetic identity")
                self.assertFalse(assets.exists())

    def test_wrong_artifact_is_rejected_by_metadata(self):
        artifact = {
            "id": 123,
            "name": bundle.artifact_name(),
            "expired": False,
            "digest": "sha256:" + "d" * 64,
            "size_in_bytes": 100,
            "workflow_run": {
                "id": 734,
                "repository_id": 1228841811,
                "head_repository_id": 1228841811,
                "head_branch": "main",
                "head_sha": RECEIPT["GITHUB_SHA"],
            },
        }
        config = {"githubRepositoryId": 1228841811, "repository": "tsilva/embeddingviz"}
        with (
            patch.dict(os.environ, {"GH_TOKEN": "synthetic", "SENTRY_ARTIFACT_ID": "123"}),
            patch.object(upload.delivery, "request", return_value=artifact),
            self.assertRaises(upload.delivery.DeliveryError),
        ):
            upload.verify_artifact(config, RECEIPT["GITHUB_SHA"])
