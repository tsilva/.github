import io
import json
import unittest
import zipfile
from unittest.mock import patch
from pathlib import Path

from audit import CATEGORIES, RECEIPT, compare, plan, previous, promoted


class Audit(unittest.TestCase):
    def setUp(self):
        self.run = dict(id=45, head_branch="main", event="workflow_run", run_attempt=2,
                        run_started_at="2026-12-15T17:16:43Z", head_sha="ab", status="completed", conclusion="success")
        self.job = dict(started_at="2026-12-15T17:20:08Z", name="publish / promote", run_id=45, run_attempt=2,
                        head_sha="ab", conclusion="success")
        self.get = lambda path: (dict(workflow_runs=[self.run]) if path.startswith("workflows/")
                                 else dict(total_count=1, jobs=[self.job]))

    def test_read_only_cache_audits_never_replace_a_promotion(self):
        for event in ("schedule", "workflow_dispatch"):
            check = dict(self.run, id=48, event=event, display_title="Audit public HTML cache", status="in_progress")
            def get(path):
                return dict(workflow_runs=[check, self.run]) if path.startswith("workflows/") else self.get(path)
            self.assertEqual(promoted(get), "gha-45-2")
        self.run["display_title"] = "Audit public HTML cache"
        self.assertEqual(promoted(self.get), "gha-45-2")

    @patch.dict("os.environ", GITHUB_REPOSITORY="tsilva/yomiru")
    def test_yomiru_already_live_retry_requires_an_original_promotion(self):
        self.run.update(display_title="Release Yomiru " + "a" * 40, event="workflow_dispatch",
                        head_sha="a" * 40)
        self.job.update(head_sha=self.run["head_sha"])

        def get(path):
            if path == "runs/45/attempts/1":
                return {"run_started_at": "2026-12-15T17:01:00Z"}
            if "attempts/2/" in path:
                return dict(total_count=2, jobs=[dict(self.job, name="inspect"),
                                                dict(self.job, name="publish", conclusion="skipped")])
            if "attempts/1/" in path:
                return dict(total_count=1, jobs=[dict(self.job, run_attempt=1)])
            return self.get(path)

        self.assertEqual(promoted(get), "gha-45-1")
        self.job["name"] = "unrelated"
        with self.assertRaises(ValueError):
            promoted(get)

    def test_sparse_installs_include_the_patch_tree_and_locked_inputs(self):
        actions = Path(__file__).resolve().parent
        for path in [actions / "verify/action.yml", actions.parents[1] / "workflows/daily-lighthouse.yml"]:
            patterns = path.read_text().split("sparse-checkout: |", 1)[1].split("\n\n")[0]
            paths = {line.strip() for line in patterns.splitlines()}
            self.assertTrue({"/package.json", "/pnpm-lock.yaml", "/pnpm-workspace.yaml",
                             "/.npmrc", "/patches/"}.issubset(paths), path)

    def test_exact_promotion_including_failure_after_traffic_moved(self):
        self.assertEqual(promoted(self.get), "gha-45-2")
        self.run["conclusion"] = "failure"
        self.assertEqual(promoted(self.get), "gha-45-2")

    def test_mismatched_release_or_early_publisher_fails_closed(self):
        for update in (dict(head_sha="cd"), dict(run_attempt=1), dict(run_id=1),
                       dict(name="publish / publish-assets / publish"), dict(conclusion="failure")):
            original = self.job.copy()
            self.job.update(update)
            with self.assertRaises(ValueError):
                promoted(self.get)
            self.job = original

    def test_retrying_only_the_page_probe_keeps_the_promoted_attempt(self):
        self.run["run_attempt"] = 3
        def get(path):
            if path == "runs/45/attempts/2":
                return self.run
            if "attempts/3/" in path:
                return dict(total_count=1, jobs=[dict(self.job, name="publish / verify-pages", run_attempt=3)])
            return self.get(path)
        self.assertEqual(promoted(get), "gha-45-2")

    def test_copied_jobs_with_the_new_attempt_number_keep_original_release(self):
        def get(path):
            if path.startswith("workflows/"):
                return dict(workflow_runs=[dict(self.run, run_attempt=3, run_started_at="2026-12-15T17:21:54Z")])
            if "attempts/3/" in path:
                return dict(total_count=1, jobs=[dict(self.job, run_attempt=3, id=112)])
            if path == "runs/45/attempts/2":
                return self.run
            return self.get(path)
        self.assertEqual(promoted(get), "gha-45-2")

    def test_explicit_skip_uses_last_promotion(self):
        skip = dict(self.job, run_id=46, name="Check for documentation or test changes",
                    steps=[dict(name="Record intentional delivery skip", conclusion="success")])
        def get(path):
            if path.startswith("workflows/"):
                return dict(workflow_runs=[dict(self.run, id=46), self.run])
            return dict(total_count=1, jobs=[skip if path.startswith("runs/46/") else self.job])
        self.assertEqual(promoted(get), "gha-45-2")
        skip["name"] = "eligibility / Check for documentation or test changes"
        self.assertEqual(promoted(get), "gha-45-2")
        skip["steps"][0]["conclusion"] = "skipped"
        with self.assertRaises(ValueError):
            promoted(get)

    def test_only_successful_same_page_receipts_skip_a_scheduled_audit(self):
        url = "https://example.org/"
        record = dict(url=url, deployment="gha-45-2", run=70, attempt=1)
        run = dict(self.run, id=70, path=".github/workflows/lighthouse-ci.yml", event="schedule", run_attempt=1)
        artifact = dict(name=RECEIPT, workflow_run=dict(id=70), id=123, size_in_bytes=512,
                        created_at="2026-01-01", expired=False)
        def get(path, binary=False):
            if binary:
                content = io.BytesIO()
                with zipfile.ZipFile(content, "w") as archive:
                    archive.writestr("baseline.json", json.dumps(record))
                return content.getvalue()
            return run if path.startswith("runs/") else dict(artifacts=[artifact])
        prior = previous(url, get)
        self.assertFalse(plan("schedule", "gha-45-2", prior))
        self.assertTrue(plan("schedule", "gha-45-3", prior))
        self.assertTrue(plan("workflow_dispatch", "gha-45-2", prior))
        self.assertIsNone(previous(url + "different", get))
        run["conclusion"] = "failure"
        self.assertTrue(plan("schedule", "gha-45-2", previous(url, get)))

    def test_comparison_requires_three_samples_for_the_expected_release(self):
        sample = dict(representative=False, scores=dict.fromkeys(CATEGORIES, 0.96))
        report = dict(deployment="gha-45-2", samples=[sample, dict(sample, representative=True), sample])
        scores, summary = compare(report, "gha-45-2", dict(scores=dict.fromkeys(CATEGORIES, 95)))
        self.assertEqual(scores["performance"], 96)
        self.assertIn("+1", summary)
        with self.assertRaises(ValueError):
            compare(report, "gha-45-3", None)
        with self.assertRaises(ValueError):
            compare(dict(report, samples=[sample]), "gha-45-2", None)
