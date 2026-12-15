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
        self.assertIn("(polls=1)", output.getvalue())
        self.assertEqual(request.call_args_list[2].kwargs, {"read_json": False})
        self.assertEqual(request.call_args_list[-1].args[1:], ("GET", f"/v4/aliases/{domain}"))
        self.assertIn(f"is serving {deployment} for commit {sha}", output.getvalue())


    def test_verifies_every_production_alias_before_and_after_one_promotion(self):
        sha = "a" * 40
        deployment = "dpl_verified"
        config = sentry_project.PROJECTS["751968666"]
        project = config["vercelProjectId"]
        domains = config["productionDomains"]
        self.assertGreater(len(domains), 1)
        staged = {
            "id": deployment,
            "projectId": project,
            "readyState": "READY",
            "target": "production",
            "prebuilt": True,
            "alias": [],
            "meta": {"prebuiltCommit": sha, "prebuiltRun": "100", "prebuiltAttempt": "1"},
        }
        current = [{"alias": domain, "projectId": project, "deploymentId": "dpl_current"}
                   for domain in domains]
        verified = [alias | {"deploymentId": deployment} for alias in current]
        partially_propagated = [*verified[:-1], current[-1]]
        with (
            patch.dict(os.environ, {
                "GITHUB_REPOSITORY_OWNER_ID": "26742",
                "GITHUB_REPOSITORY_ID": "751968666",
                "GITHUB_REPOSITORY": "tsilva/curriculum-vitae",
                "GITHUB_RUN_ID": "100",
                "GITHUB_RUN_ATTEMPT": "1",
                "SENTRY_STAGED_DEPLOYMENT": deployment,
            }, clear=True),
            patch.object(delivery, "context", return_value=sha),
            patch.object(delivery, "verify_ci"),
            patch.object(delivery, "verify_vercel"),
            patch.object(sentry_promote.time, "sleep") as sleep,
            patch.object(
                delivery, "vercel_request",
                side_effect=[staged, *current, {}, *partially_propagated, *verified],
            ) as request,
            contextlib.redirect_stdout(io.StringIO()) as output,
        ):
            sentry_promote.promote()
        aliases = [("GET", f"/v4/aliases/{domain}") for domain in domains]
        self.assertEqual([call.args[1:] for call in request.call_args_list], [
            ("GET", f"/v13/deployments/{deployment}"),
            *aliases,
            ("POST", f"/v10/projects/{project}/promote/{deployment}"),
            *aliases,
            *aliases,
        ])
        sleep.assert_called_once_with(1)
        self.assertIn("(polls=2)", output.getvalue())
        for domain in domains:
            self.assertIn(f"{domain} is serving {deployment} for commit {sha}", output.getvalue())

    def test_unpropagated_alias_times_out_without_repeating_promotion(self):
        config = sentry_project.PROJECTS["1228841811"]
        project = config["vercelProjectId"]
        domain, = config["productionDomains"]
        sha, deployment = "b" * 40, "dpl_verified"
        staged = {
            "id": deployment, "projectId": project, "readyState": "READY",
            "target": "production", "prebuilt": True, "alias": [],
            "meta": {"prebuiltCommit": sha, "prebuiltRun": "100", "prebuiltAttempt": "1"},
        }
        stale = {"alias": domain, "projectId": project, "deploymentId": "dpl_old"}
        with (
            patch.dict(os.environ, {"GITHUB_RUN_ID": "100", "GITHUB_RUN_ATTEMPT": "1",
                                    "SENTRY_STAGED_DEPLOYMENT": deployment}, clear=True),
            patch.object(sentry_project, "configuration", return_value=config),
            patch.object(delivery, "context", return_value=sha),
            patch.object(delivery, "verify_ci"),
            patch.object(delivery, "verify_vercel"),
            patch.object(sentry_promote.time, "sleep") as sleep,
            patch.object(delivery, "vercel_request", side_effect=[staged, stale, {}, *([stale] * 24)]) as request,
            contextlib.redirect_stdout(io.StringIO()) as output,
            self.assertRaisesRegex(delivery.DeliveryError, "Timed out"),
        ):
            sentry_promote.promote()
        self.assertEqual(sum(call.args[1] == "POST" for call in request.call_args_list), 1)
        self.assertEqual(request.call_count, 27)
        waits = [call.args[0] for call in sleep.call_args_list]
        self.assertEqual(waits[:2], [1, 2])
        self.assertEqual(sum(waits), 115)
        self.assertIn("(polls=24)", output.getvalue())
