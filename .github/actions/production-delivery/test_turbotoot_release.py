import os
import unittest
from unittest.mock import patch

import vercel_fleet as fleet


class TurboToot(unittest.TestCase):
    def setUp(self):
        self.cfg = dict(fleet.REGISTRY["1520966559"], githubRepositoryId=1520966559, vercelTeamId=fleet.TEAM)
        self.project = dict(id=self.cfg["vercelProjectId"], name="turbotoot", accountId=fleet.TEAM, targets={})
        self.domain = dict(name="turbotoot.tsilva.eu", verified=True, projectId=self.project["id"])

    def test_require_exact_identity_and_no_git_link(self):
        for key in ("repository", "githubRepositoryId", "vercelProjectId", "vercelTeamId", "productionDomains"):
            self.assertFalse(fleet.initial_candidate(dict(self.cfg, **{key: "wrong"})))
        for change in (dict(link=dict(repoId=1520966559)), dict(id="other"), dict(name="other"), dict(accountId="other")):
            with patch.object(fleet.api, "vercel_request", return_value=dict(self.project, **change)):
                with self.assertRaises(fleet.api.DeliveryError):
                    fleet.api.verify_vercel(self.cfg)

    def test_require_empty_verified_domain(self):
        missing = fleet.api.ProviderHTTPError(404)
        with patch.object(fleet.api, "vercel_request", side_effect=[self.project, self.domain, missing]):
            self.assertIsNone(fleet.release_base(self.cfg))
        for change in (dict(verified=False), dict(projectId="wrong"), dict(gitBranch="dev"), dict(redirect="other")):
            with patch.object(fleet.api, "vercel_request", side_effect=[self.project, dict(self.domain, **change)]):
                with self.assertRaises(ValueError):
                    fleet.release_base(self.cfg)
        with patch.object(fleet.api, "vercel_request", side_effect=[self.project, self.domain, fleet.api.ProviderHTTPError(403)]):
            with self.assertRaises(fleet.api.ProviderHTTPError):
                fleet.release_base(self.cfg)
        current = dict(self.project, targets={"production": {"id": "dpl_live"}})
        with patch.object(fleet.api, "vercel_request", side_effect=[current, self.domain]):
            self.assertFalse(fleet.before_first_release(self.cfg))

    def test_owner_only_no_reruns(self):
        with patch.dict(os.environ, GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_ACTOR_ID="26742",
                        GITHUB_TRIGGERING_ACTOR="tsilva", GITHUB_RUN_ATTEMPT="1"):
            self.assertTrue(fleet.api.allowed_event(self.cfg))
            for change in (dict(GITHUB_EVENT_NAME="workflow_run"), dict(GITHUB_ACTOR_ID="0"),
                           dict(GITHUB_TRIGGERING_ACTOR="other"), dict(GITHUB_RUN_ATTEMPT="2")):
                with patch.dict(os.environ, change):
                    self.assertFalse(fleet.api.allowed_event(self.cfg))

    def test_registration_matches_owner_and_public_settings(self):
        import fleet_delivery
        import sentry_project

        policy = fleet_delivery.RELEASES["1520966559"]
        self.assertTrue(policy["assets"] and policy["manualOnly"])
        self.assertEqual(policy["operations"], ["sync", "settings", "stage", "promote"])
        self.assertEqual(set(policy["workflows"]), {"prebuilt-delivery.yml"})
        self.assertEqual(policy["sync"], ["runtime"])
        self.assertEqual(policy["public"], ["PUBLIC_GA_MEASUREMENT_ID", "PUBLIC_SENTRY_DSN"])
        with patch.dict(os.environ, GITHUB_REPOSITORY_ID="1520966559", GITHUB_REPOSITORY_OWNER_ID="26742",
                        GITHUB_REPOSITORY="tsilva/turbotoot", SHARED_DELIVERY_REVISION="a" * 40):
            app = fleet.api.configuration()
            maps = sentry_project.configuration()
            for binding in (app, maps, fleet.registered()):
                self.assertTrue(fleet.api.turbotoot(binding))
            self.assertEqual(maps["sentryProject"], "turbotoot")
            self.assertTrue(app["syncOnly"])
            self.assertEqual(app["configNames"], policy["public"])
            self.assertEqual(app["secretNames"], policy["public"])
            self.assertNotEqual(app["infisicalProjectId"], self.cfg["vault"])
