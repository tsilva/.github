import os
import unittest
from unittest.mock import patch

import production_delivery as delivery
import sentry_project
import verify_vercel_project


class VercelProjectCheckTests(unittest.TestCase):
    def test_each_registered_caller_only_reads_its_own_destination_after_ci(self):
        sha = "a" * 40
        for repo_id in ("1172540229", "1126848827", "1228841811"):
            registered = sentry_project.PROJECTS[repo_id]
            with (
                self.subTest(repo=registered["repository"]),
                patch.dict(os.environ, {
                    "GITHUB_REPOSITORY_OWNER_ID": "26742",
                    "GITHUB_REPOSITORY_ID": repo_id,
                    "GITHUB_REPOSITORY": registered["repository"],
                }, clear=True),
                patch.object(delivery, "context", return_value=sha),
                patch.object(delivery, "verify_ci") as verify_ci,
                patch.object(delivery, "infisical_secrets") as source,
                patch.object(delivery, "vercel_request") as request,
            ):
                def respond(config, method, path):
                    verify_ci.assert_called_once_with(config, sha)
                    self.assertEqual(method, "GET")
                    self.assertEqual(path, f"/v9/projects/{registered['vercelProjectId']}")
                    return {
                        "id": registered["vercelProjectId"],
                        "accountId": config["vercelTeamId"],
                        "link": {"repoId": repo_id},
                    }

                request.side_effect = respond
                verify_vercel_project.verify()
                request.assert_called_once()
                source.assert_not_called()

    def test_failed_ci_blocks_vercel_project_lookup(self):
        with (
            patch.object(sentry_project, "configuration", return_value={}),
            patch.object(delivery, "context", return_value="a" * 40),
            patch.object(delivery, "verify_ci", side_effect=delivery.DeliveryError("Failed CI")),
            patch.object(delivery, "vercel_request") as request,
        ):
            with self.assertRaisesRegex(delivery.DeliveryError, "Failed CI"):
                verify_vercel_project.verify()
            request.assert_not_called()
