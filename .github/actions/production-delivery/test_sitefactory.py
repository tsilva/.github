from email.message import Message
import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import sitefactory as sf


class SiteFactory(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, GITHUB_RUN_ID="123", GITHUB_RUN_ATTEMPT="1", GITHUB_SHA="a"*40)
        env.start()
        self.addCleanup(env.stop)
        self.old = {h: "dpl_before" + k for h, k in sf.HOSTS.items()}
        self.new = {"proposal": "dpl_offer", "launch": "dpl_demo"}

    def test_edge_markup_and_release(self):
        page = b"<body>app</body><!-- gha-123-1 -->"
        expected = sf.digest(page)
        self.assertEqual(sf.body_match(page, expected), "exact")
        tag = (b'<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js/v123" '
               b'integrity="sha512-' + b'a'*86 +
               b"""==" data-cf-beacon='{"version":"1"}' crossorigin="anonymous"></script>""")

        def inject(markup):
            return page.replace(b"</body>", markup + b"\n</body>")

        self.assertEqual(sf.body_match(inject(tag), expected), "Cloudflare Web Analytics")
        self.assertEqual(sf.body_match(b"redirect" + tag + b"\n", sf.digest(b"redirect")),
                         "Cloudflare Web Analytics")
        self.assertIsNone(sf.body_match(page + tag + b"\n", expected))
        for changed in (tag + tag, tag.replace(b"type", b'onload="alert()"'),
                        tag.replace(b".com/", b".com.example/"), tag.replace(b"></", b">code</"),
                        tag.replace(b"type", b'src="other"'), b"<script></script>"):
            self.assertIsNone(sf.body_match(inject(changed), expected))
        for changed in (inject(tag).replace(b"app", b"changed"), inject(tag).replace(b"123-1", b"123-2")):
            self.assertIsNone(sf.body_match(changed, expected))

    def test_live_requires_marker_and_preconnect(self):
        headers = Message()
        headers["Link"] = f"<{sf.CDN}>; rel=preload, <{sf.CDN}.example>; rel=preconnect"
        self.assertFalse(sf.preconnect(headers))
        headers["Link"] = f'<https://example.com>; rel=preload, <{sf.CDN}>; rel="preconnect"'
        self.assertTrue(sf.preconnect(headers))
        headers["Cache-Control"] = "private, no-store"
        headers["X-Robots-Tag"] = "noindex"
        headers["CF-Cache-Status"] = "DYNAMIC"
        headers["Content-Type"] = "text/html"
        self.assertTrue(sf.page_policy(headers))
        with patch.object(sf, "get") as get, self.assertRaises(ValueError):
            sf.live({"launch/index.html": b"<body>app</body>"})
        get.assert_not_called()
        headers.replace_header("CF-Cache-Status", "HIT")
        self.assertFalse(sf.page_policy(headers))

    def test_graph(self):
        image = b"picture"
        name = sf.digest(image) + ".webp"
        css = f"url('/assets/{name}')".encode()
        sheet = sf.digest(css) + ".css"
        document = '"revision":"' + "a"*64 + '" /assets/' + sheet
        pages = {"launch/index.html": document, "proposal/checkout.html": document}
        with patch.object(sf, "inputs", return_value=(pages, {name:image, sheet:css})):
            html, items, manifest = sf.build(None)
        self.assertIn(b"gha-123-1", html["launch/index.html"])
        self.assertNotIn(b"/assets/", html["proposal/checkout.html"])
        self.assertIn(sf.CDN.encode(), html["launch/index.html"])
        self.assertEqual(sf.digest(items[-1][1]), manifest)
        self.assertEqual(len(items), 4)
        self.assertTrue(any(sf.CDN.encode() in data for row, data in items if row["contentType"] == "text/css"))
        for row, data in items:
            self.assertEqual(sf.digest(data), row["sha256"])
            self.assertTrue(row["url"].endswith("?v=" + row["sha256"]))

    def test_private_or_changed_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "launch").mkdir()
            (root / "launch/index.html").write_text("wrong")
            with self.assertRaises(ValueError):
                sf.inputs(root)
            (root / "portal.js").write_text("private")
            with self.assertRaises(ValueError):
                sf.inputs(root)

    def test_cdn_failure_never_seals(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(sf, "identity"), \
                patch.object(sf, "build", return_value=({}, [1], "b"*64)), patch.object(sf,"upload"), \
                patch.object(sf, "verify_asset", side_effect=ValueError), patch.object(sf, "seal") as seal:
            with self.assertRaises(ValueError):
                sf.publish(None, Path(tmp))
            seal.assert_not_called()

    def test_missing_or_changed_receipt_blocks_stage(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(sf, "identity", return_value=("sha", "pin")), \
                patch.object(sf.fleet, "login") as login, patch.object(sf, "stage") as stage:
            root = Path(tmp)
            (root / "launch").mkdir()
            (root / "launch/index.html").write_bytes(b"preview")
            for receipt in ("", "b"*64, sf.seal({"launch/index.html": b"preview"}, "c"*64)):
                with patch.dict(os.environ, VERIFIED_RECEIPT=receipt, PUBLIC_MANIFEST="d"*64):
                    with self.assertRaises((ValueError, sf.api.DeliveryError)):
                        sf.deploy(root)
            login.assert_not_called()
            stage.assert_not_called()

    def test_rollback_on_stale_page(self):
        serving = self.old.copy()
        with patch.object(sf, "current", side_effect=serving.copy), \
                patch.object(sf, "assign", side_effect=serving.__setitem__), \
                patch.object(sf, "live", side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):
                sf.switch(self.old, self.new, {})
        self.assertEqual(serving, self.old)

    def test_domains_and_no_store(self):
        serving = self.old.copy()
        with patch.object(sf, "current", side_effect=serving.copy), \
                patch.object(sf, "assign", side_effect=serving.__setitem__), patch.object(sf, "live"):
            sf.switch(self.old, self.new, {})
        for h, kind in sf.HOSTS.items():
            self.assertEqual(serving[h], self.new[kind])
            rules = sf.routes(kind)["routes"]
            self.assertEqual(rules[-3]["headers"]["Cache-Control"], "private, no-store")
            self.assertIn("noindex", rules[-3]["headers"]["X-Robots-Tag"])
            self.assertEqual(rules[-1]["status"], 404)
        self.assertIn("sandbox", sf.routes("proposal")["routes"][3]["headers"]["Content-Security-Policy"])
        self.assertNotIn("checkout", str(sf.routes("launch")))

    def test_workflow_gate(self):
        workflow = (Path(__file__).parents[2] / "workflows/sitefactory.yml").read_text()
        self.assertIn("previews:\n    needs: publish", workflow)
        self.assertIn("VERIFIED_RECEIPT: ${{ needs.publish.outputs.receipt }}", workflow)
        self.assertIn("PUBLIC_MANIFEST: ${{ needs.publish.outputs.manifest }}", workflow)
        self.assertNotIn("--prod", workflow)

    def test_create_only_upload_transport(self):
        import urllib.error
        from unittest.mock import MagicMock
        data = b"fixture"
        item = sf.entry(data, "mp4")
        with patch.object(sf.urllib.request, "build_opener") as build, patch.object(sf.time, "sleep"):
            client = build.return_value
            reply = MagicMock()
            reply.__enter__.return_value.status = 204
            client.open.side_effect = [urllib.error.HTTPError("url", 503, "suppressed", {}, io.BytesIO()),
                                       TimeoutError(), reply]
            sf.put_asset(item, data, "fixture")
            self.assertIsInstance(build.call_args.args[0], sf.api.NoRedirect)
            self.assertEqual(client.open.call_count, 3)
            for call in client.open.call_args_list:
                request = call.args[0]
                self.assertEqual(request.method, "PUT")
                self.assertEqual(request.full_url, sf.PUBLISHER + "/" + item["key"])
                self.assertEqual(request.get_header("User-agent"), "production-delivery")
                self.assertEqual(request.get_header("Authorization"), "Bearer fixture")
                self.assertEqual(request.get_header("Content-type"), "video/mp4")
                self.assertEqual(request.get_header("X-asset-sha256"), sf.digest(data))
                self.assertEqual(request.data, data)

    def test_upload_errors_are_bounded_and_redacted(self):
        for status, attempts in ((401, 1), (403, 1), (409, 1), (422, 1), (503, 3)):
            with self.subTest(status=status), patch.object(sf.urllib.request, "build_opener") as build, \
                    patch.object(sf.time, "sleep"):
                client = build.return_value
                client.open.side_effect = sf.urllib.error.HTTPError("url", status, "sensitive", {}, io.BytesIO())
                with self.assertRaises(sf.api.ProviderHTTPError) as failed:
                    sf.put_asset(sf.entry(b"fixture", "css"), b"fixture", "fixture")
                self.assertEqual(client.open.call_count, attempts)
                self.assertEqual(failed.exception.status, status)
                self.assertNotIn("sensitive", str(failed.exception))

    def test_prebuilt_preview_arguments_and_staging(self):
        html = {"proposal/index.html": b"proposal", "launch/index.html": b"launch"}

        def run(args, cwd, env, **kwargs):
            self.assertEqual(args[1:8], ["deploy", "--prebuilt", "--environment", "preview",
                                         "--archive=tgz", "--yes", "--non-interactive"])
            self.assertTrue(any(x.startswith("prebuiltBytesV1=") for x in args))
            self.assertNotIn("--prod", args)
            self.assertNotIn("--skip-domain", args)
            self.assertEqual(env["VERCEL_PROJECT_ID"], sf.CFG["vercelProjectId"])
            self.assertEqual(env["VERCEL_ORG_ID"], sf.CFG["vercelTeamId"])
            self.assertEqual((Path(cwd) / ".vercel/output/static/index.html").read_bytes(), kind.encode())
            return sf.subprocess.CompletedProcess(args, 0, stdout=sf.encode(
                {"status": "ok", "deployment": {"id": self.new[kind]}}))

        for kind in ("launch", "proposal"):
            row = {"prebuilt": True, "alias": [], "meta": {"sitefactoryPreview": kind}}
            with self.subTest(kind=kind), patch.dict(os.environ, RUNNER_TEMP="/tmp", VERCEL_TOKEN="fixture"), \
                    patch.object(sf.subprocess, "run", side_effect=run), patch.object(sf, "preview", return_value=row), \
                    patch.object(sf, "assign") as assign:
                self.assertEqual(sf.stage(kind, html, {}), self.new[kind])
                for change in ({"alias": [next(iter(sf.HOSTS))]}, {"prebuilt": False},
                               {"meta": {}}, {"checksConclusion": "failed"}):
                    with patch.dict(row, change), self.assertRaises(ValueError):
                        sf.stage(kind, html, {})
                assign.assert_not_called()
