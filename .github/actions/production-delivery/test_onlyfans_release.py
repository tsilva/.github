import os
import unittest
from unittest.mock import patch

import fleet_delivery as d


class InitialRelease(unittest.TestCase):
    def setUp(self):
        self.cfg = dict(d.fleet.REGISTRY["1514899483"], githubRepositoryId=1514899483)
        self.domain = dict(name="onlyfans.tsilva.eu", verified=True, projectId=self.cfg["vercelProjectId"])
        self.project = dict(id=self.domain["projectId"], targets={})
        self.alias = dict(alias=self.domain["name"], projectId=self.domain["projectId"], deploymentId=None)

    def test_only_verified_empty_project_can_start(self):
        for domain, alias in (
            (dict(self.domain, verified=False), self.alias),
            (dict(self.domain, gitBranch="other"), self.alias),
            (dict(self.domain, redirect="example.org"), self.alias),
            (dict(self.domain, projectId="wrong"), self.alias),
            (self.domain, d.api.ProviderHTTPError(403)),
            (self.domain, dict(self.alias, projectId="wrong")),
            (self.domain, d.api.ProviderHTTPError(500)),
        ):
            with self.subTest(domain=domain, alias=alias), patch.object(d.api, "verify_vercel", return_value=self.project), \
                    patch.object(d.api, "vercel_request", side_effect=[domain, alias]), \
                    self.assertRaises((ValueError, d.api.ProviderHTTPError)):
                d.fleet.release_base(self.cfg)
        with patch.object(d.api, "verify_vercel", return_value=self.project), \
                patch.object(d.api, "vercel_request", side_effect=[self.domain, self.alias]):
            self.assertIsNone(d.fleet.release_base(self.cfg))

    def test_first_release_cannot_replace_live_deployment(self):
        for targets, alias in (({"production": {"id": "dpl_live"}}, self.alias),
                               ({}, dict(self.alias, deploymentId="dpl_live"))):
            with patch.object(d.api, "verify_vercel", return_value=dict(self.project, targets=targets)), \
                    patch.object(d.api, "vercel_request", side_effect=[self.domain, alias]), \
                    patch.object(d.fleet, "live_deployment", return_value={"id": "dpl_live"}) as live:
                self.assertEqual(d.fleet.release_base(self.cfg)["id"], "dpl_live")
                live.assert_called_once_with(self.cfg)

    def test_no_other_registration_can_bootstrap(self):
        with self.assertRaises(ValueError):
            d.fleet.before_first_release(dict(self.cfg, githubRepositoryId=1))

    def test_failed_stage_verification_cannot_promote(self):
        with patch.dict(os.environ, OPERATION="promote", PREVIOUS="initial", SENTRY_STAGED_DEPLOYMENT="dpl_test",
                        PACKAGE_DIGEST="a"*64, PUBLIC_MANIFEST="b"*64), \
                patch.object(d, "authorize", return_value=(self.cfg, d.RELEASES["1514899483"], "1"*40, "2"*40)), \
                patch.object(d.fleet, "login", return_value="fixture"), \
                patch.object(d.fleet, "read", return_value="fixture"), \
                patch.object(d.fleet, "release_base", return_value=None), \
                patch.object(d, "verify_stage", side_effect=ValueError()), \
                patch.object(d.sentry_promote, "promote") as promote:
            with self.assertRaises(SystemExit):
                d.main()
            promote.assert_not_called()
