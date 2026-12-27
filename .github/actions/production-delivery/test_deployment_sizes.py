import io
import json
import os
from contextlib import redirect_stdout
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import deployment_sizes as sizes
import embeddingviz_delivery as ev
import fleet_delivery as fleet


def prior(raw):
    return {"prebuilt": True, "meta": {sizes.KEY: raw}}


class Sizes(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "output"
        self.root.mkdir()
        self.summary = self.root.parent / "summary"
        env = patch.dict(os.environ, GITHUB_STEP_SUMMARY=str(self.summary))
        env.start()
        self.addCleanup(env.stop)

    def put(self, name, data):
        file = self.root / name
        file.parent.mkdir(exist_ok=True, parents=True)
        file.write_bytes(data)
        return len(data)

    def test_static_and_aliased_bundles(self):
        self.put("config.json", b"{}")
        self.put("static/path.func/index.html", b"hello")
        self.put("functions/shared", b"123")
        amounts = []
        for i, runtime in enumerate(["nodejs24.x", "python3.12", "edge", "nodejs22.x"]):
            folder = f"functions/api/{i}.func/"
            config = json.dumps({"runtime": runtime}).encode()
            amounts.append(self.put(folder + ".vc-config.json", config) +
                           self.put(folder + "inner.func/file", b"x" * (10 - i)))
        (self.root / "functions/alias.func").symlink_to("api/0.func")
        (self.root / "static/loop").symlink_to("..")
        functions = sum(amounts) + 3
        self.assertEqual(sizes.measure(self.root), ((functions + 7, 5, functions, *amounts[:3]), (2, 1, 1)))

    def test_untrusted_config_and_symlink_are_never_reported_as_node(self):
        self.put("functions/a.func/.vc-config.json", b"private-data")
        self.put("functions/b.func/file", b"1")
        outside = self.root.parent / "outside"
        outside.write_text('{"runtime":"nodejs24.x"}')
        (self.root / "functions/b.func/.vc-config.json").symlink_to(outside)
        self.assertEqual(sizes.measure(self.root), ((13, 0, 13, 0, 0, 12), (0, 0, 2)))
        self.assertIsNone(sizes.collect(self.root / "absent"))

    def test_previous_zero_growth_and_removal(self):
        current = (60, 10, 48, 48, 0, 0)
        with redirect_stdout(io.StringIO()):
            args = sizes.arguments((current, (1, 0, 0)), prior("80-20-54-0-54-0"))
        self.assertEqual(args, ["--meta", "prebuiltBytesV1=60-10-48-48-0-0"])
        self.assertEqual(sizes.baseline(prior(args[1].split("=")[1])), current)
        report = self.summary.read_text()
        for delta in ("-20 B (-25.0%)", "+48 B (new)", "-54 B (-100.0%)"):
            self.assertIn(delta, report)

    def test_invalid_prior_never_reaches_the_summary(self):
        for raw in (None, {}, "0-0-0-0-0-0", "1-1-2-0-0-0", "2-1-1-1-1-0",
                    "12-1-1-0-0-0\n::error::private-data", "9" * 1000):
            self.assertIsNone(sizes.baseline(prior(raw)))
        self.assertIsNone(sizes.baseline(dict(prior("9-0-0-0-0-0"), prebuilt=False)))
        with redirect_stdout(io.StringIO()):
            sizes.arguments(((9, 0, 0, 0, 0, 0), (0, 0, 0)), prior("private-data"))
        self.assertIn("baseline unavailable", self.summary.read_text())
        self.assertNotIn("private-data", self.summary.read_text())

    def test_material_growth_below_budget_requires_both_thresholds(self):
        for old, change, warn in ((0, 999999, False), (0, 1000000, True),
                                  (10000000, 1000000, True), (10000001, 1000000, False),
                                  (10000000, -2000000, False)):
            # An empty total is invalid. Use a valid total with a zero static baseline.
            record = prior(f"20000000-{old}-0-0-0-0")
            values = (20000000, old + change, 0, 0, 0, 0)
            with redirect_stdout(io.StringIO()) as log:
                args = sizes.arguments((values, (0, 0, 0)), record)
            self.assertEqual("::warning::Static grew" in log.getvalue(), warn)
            self.assertEqual(args[0], "--meta")

    def test_budgets_are_strict_and_advisory(self):
        for extra in (0, 1):
            values = tuple(n * 10**6 + extra for n in (100, 25, 50, 5, 30, 0))
            with redirect_stdout(io.StringIO()) as log:
                args = sizes.arguments((values, (1, 1, 1)), None)
            self.assertEqual(log.getvalue().count("::warning::"), 4 * extra)
            self.assertEqual(args[0], "--meta")
        with patch.dict(os.environ, GITHUB_STEP_SUMMARY=str(self.root)), redirect_stdout(io.StringIO()):
            self.assertEqual(sizes.arguments((values, (1, 1, 1)), None), args)
        self.assertEqual(sizes.arguments(None, None), [])

    def test_live_record_requires_exact_project_alias_and_ready_state(self):
        config = dict(vercelProjectId="prj_1", productionDomains=["example.org"])
        alias = dict(projectId="prj_1", alias="example.org", deploymentId="dpl_ok")
        row = dict(id="dpl_ok", projectId="prj_1", target="production", readyState="READY",
                   aliasAssigned=True, **prior("42-20-20-12-0-0"))
        with patch.object(fleet.api, "verify_vercel"), patch.object(fleet.api, "vercel_request") as get:
            get.side_effect = [alias, row, alias, row]
            self.assertEqual(fleet.fleet.live_deployment(config), row)
            self.assertEqual(fleet.fleet.destination(config), "dpl_ok")
            for bad in (dict(id="dpl_staged"), dict(projectId="prj_other"), dict(target="preview"),
                        dict(readyState="ERROR"), dict(aliasAssigned=False)):
                get.side_effect = [alias, dict(row, **bad)]
                with self.assertRaises(ValueError):
                    fleet.fleet.live_deployment(config)
        with patch.object(ev.broker, "PROJECT", "prj_1"), patch.object(ev.api, "vercel_request") as get:
            get.side_effect = [row, dict(row, id="dpl_other"), TimeoutError()]
            self.assertEqual(ev.live_sizes(config, "dpl_ok"), row)
            self.assertIsNone(ev.live_sizes(config, "dpl_ok"))
            self.assertIsNone(ev.live_sizes(config, "dpl_ok"))
