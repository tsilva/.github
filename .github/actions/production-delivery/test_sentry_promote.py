import contextlib
import io
import os
import unittest
import urllib.error
from unittest.mock import patch

import production_delivery as delivery
import sentry_promote
import sentry_project


class SentryPromotionTests(unittest.TestCase):
    def test_promotion_accepts_empty_success_responses(self):
        for status in (201, 202):
            with self.subTest(status=status), patch("urllib.request.build_opener") as build_opener:
                body = io.BytesIO()
                body.status = status
                build_opener.return_value.open.return_value = contextlib.nullcontext(body)
                self.assertEqual(delivery.request("POST", "https://example.invalid", read_json=False), {})

    def test_promotion_still_rejects_an_http_failure(self):
        with patch("urllib.request.build_opener") as build_opener:
            build_opener.return_value.open.side_effect = urllib.error.HTTPError(
                "https://example.invalid", 403, "synthetic forbidden response", {}, None,
            )
            with self.assertRaises(delivery.ProviderHTTPError) as error:
                delivery.request("POST", "https://example.invalid", read_json=False)
            self.assertEqual(error.exception.status, 403)

    def test_follows_promotion_with_exact_production_alias_verification(self):
        sha = "a" * 40
        current = "dpl_current"
        deployment = "dpl_verified"
        config = sentry_project.PROJECTS["1228841811"]
        project = config["vercelProjectId"]
        domain, = config["productionDomains"]
        staged = {
            "id": deployment,
            "projectId": project,
            "readyState": "READY",
            "target": "production",
            "prebuilt": True,
            "alias": [],
            "meta": {"prebuiltCommit": sha, "prebuiltRun": "100", "prebuiltAttempt": "1"},
        }
        alias = {"alias": domain, "projectId": project, "deploymentId": current}
        verified = alias | {"deploymentId": deployment}
        with (
            patch.dict(os.environ, {
                "GITHUB_REPOSITORY_OWNER_ID": "26742",
                "GITHUB_REPOSITORY_ID": "1228841811",
                "GITHUB_REPOSITORY": "tsilva/embeddingviz",
                "GITHUB_RUN_ID": "100",
                "GITHUB_RUN_ATTEMPT": "1",
                "SENTRY_STAGED_DEPLOYMENT": deployment,
            }, clear=True),
            patch.object(delivery, "context", return_value=sha),
            patch.object(delivery, "verify_ci"),
            patch.object(delivery, "verify_vercel"),
            patch.object(delivery, "vercel_request", side_effect=[staged, alias, {}, verified])
            as request,
            contextlib.redirect_stdout(io.StringIO()) as output,
        ):
            sentry_promote.promote()
        self.assertEqual(request.call_args_list[2].kwargs, {"read_json": False})
        self.assertEqual(request.call_args_list[-1].args[1:], ("GET", f"/v4/aliases/{domain}"))
        self.assertIn(f"is serving {deployment} for commit {sha}", output.getvalue())
