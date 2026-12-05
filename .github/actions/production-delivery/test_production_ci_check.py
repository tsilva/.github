"""Exercise the shared credential-free Production gate with synthetic CI metadata."""

import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

import production_ci_check as checker


class ProductionCICheckTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.config_path = Path(scratch.name) / "production-delivery.json"
        self.config = {"repository": "tsilva/example", "githubRepositoryId": 123}
        self.config_path.write_text(json.dumps(self.config))
        self.sha = "a" * 40
        repo = {"full_name": "tsilva/example", "id": 123}
        self.run = {
            "id": 1,
            "workflow_id": 2,
            "run_number": 3,
            "run_attempt": 1,
            "path": ".github/workflows/ci.yml",
            "event": "push",
            "head_branch": "main",
            "head_sha": self.sha,
            "status": "completed",
            "conclusion": "success",
            "repository": repo,
            "head_repository": repo,
        }
        self.env = {
            "GITHUB_REPOSITORY": "tsilva/example",
            "GITHUB_REPOSITORY_ID": "123",
            "GITHUB_REF": "refs/heads/main",
            "GITHUB_EVENT_NAME": "workflow_dispatch",
            "GITHUB_SHA": self.sha,
            "GITHUB_WORKFLOW_REF": "tsilva/example/.github/workflows/production-delivery.yml@refs/heads/main",
            "GH_TOKEN": "fake-github",
        }
        self.enterContext(patch.object(checker, "CALLER_CONFIG", self.config_path))
        self.enterContext(patch.dict(os.environ, self.env, clear=True))

    def test_exact_commit_requires_only_github_reads(self):
        ref = {"object": {"sha": self.sha}}
        with (
            patch.object(checker.delivery, "request", side_effect=[
                ref, {"workflow_runs": [self.run]}, ref,
            ]) as request,
            redirect_stdout(io.StringIO()) as output,
        ):
            checker.main()
        self.assertIn(self.sha, output.getvalue())
        self.assertEqual(request.call_count, 3)
        self.assertTrue(all(call.args[0] == "GET" for call in request.call_args_list))
        self.assertTrue(all(
            call.args[1].startswith("https://api.github.com/repos/tsilva/example/")
            for call in request.call_args_list
        ))

    def test_config_cannot_name_another_repository(self):
        for changes in ({"repository": "tsilva/other"}, {"githubRepositoryId": 456}):
            with self.subTest(changes=changes), patch.object(checker.delivery, "request") as request:
                self.config_path.write_text(json.dumps(self.config | changes))
                with self.assertRaises(checker.delivery.DeliveryError):
                    checker.main()
                request.assert_not_called()

    def test_new_main_commit_blocks_delivery_even_after_successful_ci(self):
        with (
            patch.object(checker.delivery, "request", side_effect=[
                {"object": {"sha": self.sha}},
                {"workflow_runs": [self.run]},
                {"object": {"sha": "b" * 40}},
            ]),
            self.assertRaisesRegex(checker.delivery.DeliveryError, "superseded"),
        ):
            checker.main()


    def test_shared_boundaries_check_ci_without_a_repository_checkout(self):
        self.config_path.unlink()
        ref = {"object": {"sha": self.sha}}
        with (
            patch.dict(os.environ, {"VERIFY_CALLER_BOUNDARIES": "false"}),
            patch.object(checker.delivery, "request", side_effect=[
                ref, {"workflow_runs": [self.run]}, ref,
            ]) as request,
            redirect_stdout(io.StringIO()) as output,
        ):
            checker.main()
        self.assertIn(self.sha, output.getvalue())
        self.assertEqual(request.call_count, 3)
        self.assertTrue(all(call.args[0] == "GET" for call in request.call_args_list))
