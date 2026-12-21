"""Run the workflow's file selection and exceptions with a failing scanner stub."""

import json
import os
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path


WORKFLOW = Path(__file__).resolve().parents[1] / "workflows/locked-dependency-review.yml"


class LockedReviewTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.repo = self.root / "repo"
        subprocess.run(["git", "init", "-q", self.repo], check=True)
        self.scanner = self.root / "osv-scanner"
        self.scanner.write_text("#!/bin/sh\nprintf '%s\\n' \"$@\"\nexit 17\n")
        self.scanner.chmod(0o700)
        script = WORKFLOW.read_text().split('chmod u+x "$scanner"\n', 1)[1]
        self.script = 'set -euo pipefail\nscanner="$RUNNER_TEMP/osv-scanner"\n' + textwrap.dedent(script)

    def track(self, name, content):
        path = self.repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        subprocess.run(["git", "add", "--", name], cwd=self.repo, check=True)

    def review(self, expected, allow=None):
        env = dict(os.environ, RUNNER_TEMP=str(self.root),
                   ALLOW_EMPTY_NPM_LOCKFILE=str(allow == "npm").lower(),
                   ALLOW_EMPTY_PNPM_LOCKFILE=str(allow == "pnpm").lower())
        result = subprocess.run(["bash", "-c", self.script], cwd=self.repo,
                                env=env, capture_output=True, text=True)
        self.assertEqual(result.returncode, expected, result.stderr + result.stdout)
        return result.stdout.splitlines()

    def test_scans_every_tracked_file_and_propagates_failure(self):
        names = ["uv.lock", "rust code/Cargo.lock", "go/a/go.mod", "go/b/go.mod",
                 "bun.lock", "app/yarn.lock", "pnpm-lock.yaml", "package-lock.json"]
        for name in names:
            self.track(name, "fixture")
        (self.repo / "go.mod").write_text("untracked")
        args = self.review(17, "npm")
        self.assertCountEqual([arg for arg in args if arg.startswith("--lockfile=")],
                              ["--lockfile=" + name for name in names])

    def test_missing_empty_and_symlink_fail_before_scanning(self):
        self.review(1)
        self.track("Cargo.lock", "")
        self.review(1)
        path = self.repo / "Cargo.lock"
        path.unlink()
        (self.repo / "target").write_text("fixture")
        path.symlink_to("target")
        self.review(1)

    def test_empty_npm_requires_opt_in_and_matching_root(self):
        self.track("package.json", '{"name":"example"}')
        lock = {"name": "example", "lockfileVersion": 3, "requires": True,
                "packages": {"": {"name": "example"}}}
        self.track("package-lock.json", json.dumps(lock))
        self.review(17)
        self.review(17, "pnpm")
        self.review(0, "npm")
        self.track("package.json", '{"name":"example","workspaces":["app"]}')
        self.review(17, "npm")
        self.track("package.json", '{"name":"other"}')
        self.review(17, "npm")
        self.track("package.json", '{"name":"example","devDependencies":{"a":"1"}}')
        self.review(17, "npm")
        self.track("package.json", '{"name":"example"}')
        lock["packages"]["node_modules/a"] = {"version": "1.0.0"}
        self.track("package-lock.json", json.dumps(lock))
        self.review(17, "npm")

    def test_empty_pnpm_cannot_hide_other_projects(self):
        self.track("package.json", "{}")
        self.track("pnpm-lock.yaml", "lockfileVersion: '9.0'\nimporters:\n  .: {}\n")
        self.review(17, "npm")
        self.review(0, "pnpm")
        self.track("sub/package.json", "{}")
        self.review(17, "pnpm")
        self.track("sub/go.mod", "module fixture")
        self.assertIn("--lockfile=sub/go.mod", self.review(17, "pnpm"))


if __name__ == "__main__":
    unittest.main()
