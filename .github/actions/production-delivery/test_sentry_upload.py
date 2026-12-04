import base64
import json
import os
import re
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import sentry_upload as upload


class SentryUploadTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        event = Path(scratch.name) / "event.json"
        event.write_text(json.dumps({"inputs": {"sentry_upload_canary": "true"}}))
        self.env = {
            "GITHUB_EVENT_NAME": "workflow_dispatch",
            "GITHUB_EVENT_PATH": str(event),
            "GITHUB_SHA": "a" * 40,
            "SHARED_DELIVERY_REVISION": "b" * 40,
        }
        self.config = {
            "githubRepositoryId": 1238743750,
            "repository": "tsilva/modelviz",
            "identityId": "existing-reader",
            "infisicalProjectId": "app-vault",
            "secretNames": ["APP_KEY"],
        }

    def test_other_callers_and_automatic_dispatches_do_not_log_in(self):
        for config, env in (
            (self.config | {"githubRepositoryId": 123}, self.env),
            (self.config, self.env | {"GITHUB_EVENT_NAME": "workflow_run"}),
        ):
            with (
                self.subTest(config=config, env=env),
                patch.dict(os.environ, env, clear=True),
                patch.object(upload.delivery, "configuration", return_value=config),
                patch.object(upload.delivery, "infisical_secrets") as secrets,
            ):
                with self.assertRaises(upload.delivery.DeliveryError):
                    upload.canary()
                secrets.assert_not_called()

    def test_canary_fetches_only_the_ci_key_with_the_existing_reader(self):
        with (
            patch.dict(os.environ, self.env, clear=True),
            patch.object(upload.delivery, "configuration", return_value=self.config),
            patch.object(upload.delivery, "context", return_value=self.env["GITHUB_SHA"]),
            patch.object(upload.delivery, "verify_ci"),
            patch.object(upload, "prepare_fixture", return_value="test-debug-id"),
            patch.object(upload.delivery, "infisical_secrets", return_value={upload.KEY: "fake"})
            as secrets,
            patch.object(upload, "run_sentry") as sentry,
        ):
            upload.canary()
        secrets.assert_called_once_with(
            {
                "repository": "tsilva/modelviz",
                "githubRepositoryId": 1238743750,
                "identityId": "existing-reader",
                "infisicalProjectId": upload.VAULT,
                "secretNames": ["SENTRY_AUTH_TOKEN"],
            },
            workflow=upload.WORKFLOW,
        )
        _, args, token = sentry.call_args.args
        self.assertIn("modelviz", args)
        self.assertIn("--wait", args)
        self.assertEqual(token, "fake")

    def test_workflow_allows_every_registered_production_project(self):
        workflow = Path(__file__).parents[2] / "workflows" / upload.WORKFLOW
        match = re.search(
            r"contains\(fromJSON\('(\[[^\n]*\])'\), github\.repository_id\)",
            workflow.read_text(),
        )
        self.assertIsNotNone(match)
        self.assertEqual(sorted(json.loads(match[1])), sorted(upload.sentry_project.PROJECTS))

    def test_production_projects_bind_repository_names_to_immutable_ids(self):
        base = {
            "GITHUB_REPOSITORY_ID": "1334242277",
            "GITHUB_REPOSITORY_OWNER_ID": "26742",
            "GITHUB_REPOSITORY": "tsilva/paperclean-web",
        }
        with (
            patch.dict(os.environ, base, clear=True),
            patch.object(upload.delivery, "context", return_value=self.env["GITHUB_SHA"]),
            patch.object(upload.delivery, "verify_ci"),
        ):
            config, project, _ = upload.production_context()
        self.assertEqual(project, "paperclean")
        self.assertEqual(config["productionDomains"], ["paperclean.tsilva.eu"])
        for overrides in (
            {"GITHUB_REPOSITORY_ID": "0"},
            {"GITHUB_REPOSITORY_OWNER_ID": "0"},
            {"GITHUB_REPOSITORY": "tsilva/modelviz"},
        ):
            with (
                self.subTest(overrides=overrides),
                patch.dict(os.environ, base | overrides, clear=True),
                patch.object(upload.delivery, "context") as context,
                self.assertRaises(upload.delivery.DeliveryError),
            ):
                upload.production_context()
            context.assert_not_called()

    def test_jwt_requires_the_pinned_upload_workflow(self):
        now = int(time.time())
        claims = {
            "iss": "https://token.actions.githubusercontent.com",
            "aud": upload.delivery.INFISICAL,
            "repository": "tsilva/modelviz",
            "repository_id": "1238743750",
            "repository_owner_id": "26742",
            "ref": "refs/heads/main",
            "sha": self.env["GITHUB_SHA"],
            "environment": "Production",
            "workflow_ref": "tsilva/modelviz/.github/workflows/production-delivery.yml@refs/heads/main",
            "event_name": "workflow_dispatch",
            "exp": now + 300,
            "iat": now,
        }
        for ref, accepted in (
            (upload.WORKFLOW + "@" + self.env["SHARED_DELIVERY_REVISION"], True),
            (upload.WORKFLOW + "@refs/heads/main", False),
            ("production-delivery.yml@" + self.env["SHARED_DELIVERY_REVISION"], False),
        ):
            claims["job_workflow_ref"] = "tsilva/.github/.github/workflows/" + ref
            payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
            jwt = "header." + payload + ".signature"
            with self.subTest(ref=ref), patch.dict(os.environ, self.env, clear=True):
                if accepted:
                    upload.delivery.validate_oidc(jwt, self.config, workflow=upload.WORKFLOW)
                else:
                    with self.assertRaises(upload.delivery.DeliveryError):
                        upload.delivery.validate_oidc(jwt, self.config, workflow=upload.WORKFLOW)

    def test_sentry_cli_receives_no_github_or_infisical_credentials(self):
        env = self.env | {
            "RUNNER_TEMP": "/runner",
            "ACTIONS_ID_TOKEN_REQUEST_TOKEN": "fake-oidc",
            "GH_TOKEN": "fake-github",
            "SENTRY_ALLOW_FAILURE": "1",
        }
        with patch.dict(os.environ, env, clear=True), patch.object(upload.subprocess, "run") as run:
            upload.run_sentry(Path("/fixtures/assets"), ["sourcemaps", "upload", "."], "fake-sentry")
        self.assertEqual(
            run.call_args.kwargs["env"],
            {
                "HOME": "/fixtures",
                "SENTRY_URL": "https://sentry.io",
                "SENTRY_AUTH_TOKEN": "fake-sentry",
            },
        )
