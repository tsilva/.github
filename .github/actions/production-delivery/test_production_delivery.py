"""Fail-closed delivery tests; all external requests are mocked."""

import importlib.util
import os
import unittest
from urllib.parse import parse_qs, urlsplit
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "delivery", Path(__file__).with_name("production_delivery.py")
)
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        oidc = patch.object(d, "validate_oidc")
        oidc.start()
        self.addCleanup(oidc.stop)
        self.config = {
            "repository": "tsilva/example",
            "secretNames": ["SENTRY_AUTH_TOKEN"],
            "configNames": [],
            "infisicalProjectId": "vault",
            "identityId": "reader",
            "vercelProjectId": "prj_example",
            "vercelTeamId": "team_example",
            "githubRepositoryId": 123,
            "workerName": "example",
            "cloudflareAccountId": "account",
        }
        self.sha = "a" * 40
        self.env = {
            "GITHUB_REPOSITORY": "tsilva/example",
            "GITHUB_REF": "refs/heads/main",
            "GITHUB_EVENT_NAME": "workflow_dispatch",
            "GITHUB_SHA": self.sha,
            "GITHUB_WORKFLOW_REF": "tsilva/example/.github/workflows/production-delivery.yml@refs/heads/main",
            "GH_TOKEN": "fake-github",
            "VERCEL_TOKEN": "fake-vercel",
            "CLOUDFLARE_API_TOKEN": "fake-cloudflare",
        }

    def test_riftburn_can_only_sync_its_own_public_monitoring_config(self):
        env = {
            "GITHUB_REPOSITORY": "tsilva/riftburn",
            "GITHUB_REPOSITORY_ID": "1499240245",
            "GITHUB_REPOSITORY_OWNER_ID": "26742",
            "SHARED_DELIVERY_REVISION": "a" * 40,
        }
        with patch.dict(os.environ, env, clear=True):
            config = d.configuration()
            self.assertTrue(config["syncOnly"])
            self.assertEqual(config["identityId"], "672c01c3-c025-40f9-b89b-5abcc03e8261")
            self.assertEqual(config["infisicalProjectId"], "b5012b75-518f-48a1-a517-c71d2f005294")
            self.assertEqual(config["vercelProjectId"], "prj_8whtWXvfV3jIGbxgntsMwIFUrqmK")
            self.assertEqual(config["vercelTeamId"], "team_eE2Iv7IMqPOx8ZVN2xNfR2f0")
            self.assertEqual(config["productionDomains"], ["riftburn.tsilva.eu"])
            self.assertEqual(config["secretNames"], ["VITE_GA_MEASUREMENT_ID", "VITE_SENTRY_DSN"])
            self.assertEqual(config["configNames"], config["secretNames"])
            self.assertNotIn("buildOnlySecretNames", config)
            for mode in ({"ga4_config_only": True}, {"tubescribe_providers_only": True}):
                with self.assertRaises(d.DeliveryError):
                    d.configuration(**mode)
        with patch.dict(os.environ, env | {"GITHUB_REPOSITORY": "tsilva/example"}, clear=True):
            with self.assertRaises(d.DeliveryError):
                d.configuration()

    def test_tubescribe_provider_sync_uses_only_two_pinned_production_secrets(self):
        env = {
            "GITHUB_REPOSITORY": "tsilva/tubescribe",
            "GITHUB_REPOSITORY_ID": "1411588422",
            "GITHUB_REPOSITORY_OWNER_ID": "26742",
            "SHARED_DELIVERY_REVISION": "a" * 40,
        }
        with patch.dict(os.environ, env, clear=True):
            regular = d.configuration()
            provider = d.configuration(tubescribe_providers_only=True)
            self.assertEqual(provider["identityId"], regular["identityId"])
            self.assertEqual(provider["vercelTeamId"], regular["vercelTeamId"])
            self.assertEqual(provider["productionDomains"], ["tubescribe.tsilva.eu"])
            self.assertEqual(provider["secretNames"], ["OPENROUTER_API_KEY", "APIFY_TOKEN"])
            self.assertEqual(provider["secretPaths"], {
                "OPENROUTER_API_KEY": "/openrouter", "APIFY_TOKEN": "/apify",
            })
            self.assertEqual(provider["configNames"], [])
            self.assertTrue(provider["syncOnly"])
            self.assertNotIn("OPENROUTER_API_KEY", regular["secretNames"])
        with patch.dict(os.environ, env | {
            "GITHUB_REPOSITORY_ID": "1325113680", "GITHUB_REPOSITORY": "tsilva/biginjapan",
        }, clear=True):
            with self.assertRaises(d.DeliveryError):
                d.configuration(tubescribe_providers_only=True)

    def test_fork_branch_event_and_workflow_fail_before_network(self):
        cases = {
            "GITHUB_REPOSITORY": "attacker/example",
            "GITHUB_REF": "refs/heads/feature",
            "GITHUB_EVENT_NAME": "pull_request",
            "GITHUB_WORKFLOW_REF": "tsilva/example/.github/workflows/other.yml@refs/heads/main",
        }
        for key, value in cases.items():
            with (
                self.subTest(key=key),
                patch.dict(os.environ, self.env | {key: value}, clear=True),
                patch.object(d, "request") as request,
            ):
                with self.assertRaises(d.DeliveryError):
                    d.context(self.config)
                request.assert_not_called()

    def test_old_commit_cannot_mutate(self):
        with (
            patch.dict(os.environ, self.env, clear=True),
            patch.object(d, "request", return_value={"object": {"sha": "b" * 40}}),
        ):
            with self.assertRaises(d.DeliveryError):
                d.context(self.config)

    def test_malformed_sha_cannot_mutate(self):
        with (
            patch.dict(os.environ, self.env | {"GITHUB_SHA": "main"}, clear=True),
            patch.object(d, "request") as request,
        ):
            with self.assertRaises(d.DeliveryError):
                d.context(self.config)
            request.assert_not_called()

    def test_duplicate_and_combined_targets_fail_closed(self):
        for items in [
            [{"key": "K", "target": ["production", "preview"]}],
            [{"key": "K", "target": ["production"]}] * 2,
            [{"key": "K", "target": ["production"], "gitBranch": "feature"}],
        ]:
            with self.subTest(items=items), self.assertRaises(d.DeliveryError):
                d.production_matches(items, "K")

    def test_preview_credentials_are_preserved(self):
        production = {"key": "K", "target": ["production"]}
        self.assertEqual(
            d.production_matches(
                [production, {"key": "K", "target": ["preview"]}], "K"
            ),
            [production],
        )

    def test_wrong_vercel_project_team_and_repo_fail_before_write(self):
        good = {
            "id": "prj_example",
            "accountId": "team_example",
            "link": {"repoId": "123"},
        }
        for bad in [
            good | {"id": "other"},
            good | {"accountId": "other"},
            good | {"link": {"repoId": "456"}},
        ]:
            with (
                self.subTest(bad=bad),
                patch.object(d, "vercel_request", return_value=bad) as request,
            ):
                with self.assertRaises(d.DeliveryError):
                    d.sync_vercel(self.config, {"SENTRY_AUTH_TOKEN": "fake-secret"})
                self.assertEqual(
                    [call.args[1] for call in request.call_args_list], ["GET"]
                )

    def test_missing_worker_binding_prevents_write(self):
        with patch.object(d, "cloudflare_request", return_value=[]) as request:
            with self.assertRaises(d.DeliveryError):
                d.sync_worker(self.config, "fake-secret")
            self.assertEqual([call.args[1] for call in request.call_args_list], ["GET"])

    def test_ready_build_without_domain_assignment_is_not_live(self):
        for assigned in [None, False, 0, "false", "true"]:
            with self.subTest(assigned=assigned):
                self.assertFalse(d.production_aliases_assigned(
                    {"readyState": "READY", "aliasAssigned": assigned}
                ))
        for assigned in [True, 1792788551754]:
            with self.subTest(assigned=assigned):
                self.assertTrue(d.production_aliases_assigned(
                    {"readyState": "READY", "aliasAssigned": assigned}
                ))

    def test_domain_assignment_error_holds_delivery(self):
        with self.assertRaises(d.DeliveryError):
            d.production_aliases_assigned({
                "readyState": "READY", "aliasAssigned": True,
                "aliasError": {"code": "check_failed", "message": "private provider detail"},
            })

    def test_deploy_waits_for_production_assignment_after_ready_build(self):
        import contextlib
        import io

        ready = {
            "projectId": "prj_example", "target": "production",
            "readyState": "READY", "meta": {"githubCommitSha": self.sha},
        }
        output = io.StringIO()
        with (
            patch.dict(os.environ, {"GITHUB_RUN_ID": "1"}),
            patch.object(d, "verify_ci"),
            patch.object(d, "context") as context,
            patch.object(d, "verify_vercel"),
            patch.object(d, "vercel_request", side_effect=[
                {"id": "dpl_example"}, ready | {"aliasAssigned": False},
                ready | {"aliasAssigned": True},
            ]) as request,
            patch.object(d.time, "sleep") as sleep,
            contextlib.redirect_stdout(output),
        ):
            d.deploy_vercel(self.config | {"vercelProjectName": "example"}, self.sha)
        sleep.assert_called_once_with(15)
        self.assertEqual(request.call_count, 3)
        self.assertEqual(context.call_count, 2)
        self.assertEqual(output.getvalue().count("Production READY:"), 1)

    def test_failed_ci_prevents_deployment(self):
        with (
            patch.object(d, "verify_ci", side_effect=d.DeliveryError("CI failed")),
            patch.object(d, "vercel_request") as request,
        ):
            with self.assertRaises(d.DeliveryError):
                d.deploy_vercel(self.config, self.sha)
            request.assert_not_called()

    def test_untrusted_oidc_endpoint_is_rejected(self):
        with (
            patch.dict(
                os.environ,
                {"ACTIONS_ID_TOKEN_REQUEST_URL": "https://attacker.example/token"},
                clear=True,
            ),
            patch.object(d, "request") as request,
        ):
            with self.assertRaises(d.DeliveryError):
                d.infisical_secrets(self.config)
            request.assert_not_called()

    def test_source_metadata_and_allowlist_are_enforced(self):
        env = {
            "ACTIONS_ID_TOKEN_REQUEST_URL": "https://example.actions.githubusercontent.com/token?api=1",
            "ACTIONS_ID_TOKEN_REQUEST_TOKEN": "fake",
        }
        secret = {
            "secretKey": "SENTRY_AUTH_TOKEN",
            "workspace": "vault",
            "environment": "prod",
            "type": "shared",
            "secretValue": "fake-secret",
            "version": 3,
        }
        for wrong in [
            secret | {"workspace": "other"},
            secret | {"environment": "dev"},
            secret | {"secretValue": ""},
            secret | {"secretKey": "OTHER"},
        ]:
            with (
                self.subTest(wrong=wrong),
                patch.dict(os.environ, env, clear=True),
                patch.object(d, "mask"),
                patch.object(
                    d,
                    "request",
                    side_effect=[
                        {"value": "fake-jwt"},
                        {"accessToken": "fake-access"},
                        {"secret": wrong},
                    ],
                ) as request,
            ):
                with self.assertRaises(d.DeliveryError):
                    d.infisical_secrets(self.config)
                self.assertIn(
                    "includeImports=false", request.call_args_list[-1].args[1]
                )
                self.assertIn(
                    "expandSecretReferences=false", request.call_args_list[-1].args[1]
                )

    def test_empty_source_needs_no_identity_or_network(self):
        with patch.object(d, "request") as req:
            self.assertEqual(d.infisical_secrets({"secretNames": []}), {})
            req.assert_not_called()

    def test_build_only_key_overlap_fails_before_network(self):
        config = self.config | {"buildOnlySecretNames": ["SENTRY_AUTH_TOKEN"]}
        with patch.object(d, "request") as request:
            with self.assertRaisesRegex(d.DeliveryError, "build-only key"):
                d.infisical_secrets(config)
            with self.assertRaisesRegex(d.DeliveryError, "build-only key"):
                d.sync_vercel(config, {"SENTRY_AUTH_TOKEN": "fixture-token"})
            request.assert_not_called()

    def test_invalid_source_paths_never_start_authentication(self):
        for paths in ([], {"OTHER": "/fixed"}, {"SENTRY_AUTH_TOKEN": "/../other"}):
            with (
                self.subTest(paths=paths),
                patch.object(d, "workflow_oidc") as oidc,
            ):
                with self.assertRaises(d.DeliveryError):
                    d.infisical_secrets(self.config | {"secretPaths": paths})
                oidc.assert_not_called()

    def test_missing_source_names_the_key_without_exposing_provider_details(self):
        env = {
            "ACTIONS_ID_TOKEN_REQUEST_URL": "https://example.actions.githubusercontent.com/token",
            "ACTIONS_ID_TOKEN_REQUEST_TOKEN": "fake-oidc-credential",
        }
        with (
            patch.dict(os.environ, env, clear=True),
            patch.object(d, "mask"),
            patch.object(
                d,
                "request",
                side_effect=[
                    {"value": "fake-jwt"},
                    {"accessToken": "fake-access-token"},
                    d.ProviderHTTPError(404),
                ],
            ),
        ):
            with self.assertRaisesRegex(
                d.DeliveryError, "SENTRY_AUTH_TOKEN.*HTTP 404"
            ) as error:
                d.infisical_secrets(self.config)
        for private_value in ("fake-jwt", "fake-access-token", "fake-oidc-credential"):
            self.assertNotIn(private_value, str(error.exception))

    def test_http_error_does_not_expose_the_response_body_or_url(self):
        from io import BytesIO
        from urllib.error import HTTPError

        error = HTTPError(
            "https://provider.invalid/private",
            404,
            "private reason",
            {},
            BytesIO(b"private response"),
        )
        with patch.object(d.urllib.request, "build_opener") as opener:
            opener.return_value.open.side_effect = error
            with self.assertRaises(d.ProviderHTTPError) as raised:
                d.request("GET", "https://provider.invalid/private", "private-token")
        self.assertEqual(raised.exception.status, 404)
        self.assertNotIn("private", str(raised.exception))

    def test_all_targets_are_checked_before_first_write(self):
        envs = [{"key": "SECOND", "target": ["production", "preview"]}]
        with (
            patch.object(d, "verify_vercel"),
            patch.object(d, "vercel_request", return_value={"envs": envs}) as req,
        ):
            with self.assertRaises(d.DeliveryError):
                d.sync_vercel(
                    self.config | {"secretNames": ["FIRST", "SECOND"]},
                    {"FIRST": "fake-a", "SECOND": "fake-b"},
                )
            self.assertEqual([call.args[1] for call in req.call_args_list], ["GET"])

    def test_multiple_keys_use_one_oidc_session(self):
        env = {
            "ACTIONS_ID_TOKEN_REQUEST_URL": "https://example.actions.githubusercontent.com/token",
            "ACTIONS_ID_TOKEN_REQUEST_TOKEN": "fake",
        }

        def secret(name):
            return {
                "secret": {
                    "secretKey": name,
                    "workspace": "vault",
                    "environment": "prod",
                    "type": "shared",
                    "secretValue": "fake-" + name,
                }
            }

        config = self.config | {"secretNames": ["FIRST", "SECOND"]}
        with (
            patch.dict(os.environ, env, clear=True),
            patch.object(d, "mask"),
            patch.object(
                d,
                "request",
                side_effect=[
                    {"value": "fake-jwt"},
                    {"accessToken": "fake-access"},
                    secret("FIRST"),
                    secret("SECOND"),
                ],
            ) as req,
        ):
            self.assertEqual(
                d.infisical_secrets(config),
                {"FIRST": "fake-FIRST", "SECOND": "fake-SECOND"},
            )
            self.assertEqual(
                sum(call.args[0] == "POST" for call in req.call_args_list), 1
            )

    def test_missing_source_stops_before_any_provider_write(self):
        with (
            patch.object(
                d, "configuration", return_value=self.config | {"destination": "vercel"}
            ),
            patch.object(d, "context", return_value=self.sha),
            patch.object(d, "verify_ci"),
            patch.object(
                d, "infisical_secrets", side_effect=d.DeliveryError("Missing key")
            ),
            patch.object(d, "sync_vercel") as sync,
            patch.object(d.sys, "argv", ["delivery", "sync"]),
        ):
            with self.assertRaises(d.DeliveryError):
                d.main()
            sync.assert_not_called()

    def test_secret_update_addresses_only_production_id(self):
        key = "SENTRY_AUTH_TOKEN"
        prod = {
            "key": key,
            "id": "prod-id",
            "target": ["production"],
            "type": "sensitive",
            "visibility": "secret",
        }
        preview = prod | {"id": "preview-id", "target": ["preview"]}
        with (
            patch.object(d, "verify_vercel"),
            patch.object(
                d,
                "vercel_request",
                side_effect=[
                    {"envs": [prod, preview]},
                    prod,
                    {"envs": [prod, preview]},
                ],
            ) as req,
        ):
            d.sync_vercel(self.config, {key: "fake-secret"})
            call = req.call_args_list[1]
            self.assertEqual(call.args[1], "PATCH")
            self.assertTrue(call.args[2].endswith("/prod-id"))
            self.assertNotIn("key", call.args[3])
            self.assertNotIn("target", call.args[3])
            self.assertEqual(call.args[3]["visibility"], "secret")

    def test_config_migration_preserves_preview(self):
        key = "SENTRY_DSN"
        config = self.config | {"secretNames": [key], "configNames": [key]}
        old = {
            "key": key,
            "id": "old-prod",
            "target": ["production"],
            "type": "sensitive",
        }
        preview = old | {"id": "preview-id", "target": ["preview"]}
        new = old | {"id": "new-prod", "type": "encrypted", "visibility": "config"}
        with (
            patch.object(d, "verify_vercel"),
            patch.object(
                d,
                "vercel_request",
                side_effect=[
                    {"envs": [old, preview]},
                    {},
                    {"created": new, "failed": []},
                    {"envs": [new, preview]},
                ],
            ) as req,
        ):
            d.sync_vercel(config, {key: "https://public.example"})
            self.assertEqual(
                [c.args[1] for c in req.call_args_list],
                ["GET", "DELETE", "POST", "GET"],
            )
            self.assertTrue(req.call_args_list[1].args[2].endswith("/old-prod"))
            self.assertEqual(req.call_args_list[2].args[3]["target"], ["production"])
            self.assertEqual(req.call_args_list[2].args[3]["visibility"], "config")

    def test_auth_token_cannot_be_classified_as_config(self):
        with patch.object(d, "vercel_request") as req:
            with self.assertRaises(d.DeliveryError):
                d.sync_vercel(
                    self.config | {"configNames": ["SENTRY_AUTH_TOKEN"]},
                    {"SENTRY_AUTH_TOKEN": "private"},
                )
            req.assert_not_called()

    def test_combined_target_migration_fails_before_delete(self):
        key = "SENTRY_DSN"
        config = self.config | {"secretNames": [key], "configNames": [key]}
        row = {
            "key": key,
            "id": "shared",
            "target": ["production", "preview"],
            "type": "sensitive",
        }
        with (
            patch.object(d, "verify_vercel"),
            patch.object(d, "vercel_request", return_value={"envs": [row]}) as req,
        ):
            with self.assertRaises(d.DeliveryError):
                d.sync_vercel(config, {key: "public"})
            self.assertEqual([c.args[1] for c in req.call_args_list], ["GET"])

    def test_provider_error_never_exposes_body_or_value(self):
        with self.assertRaises(d.DeliveryError) as error:
            d.confirmed_variable(
                {
                    "failed": [
                        {"error": {"message": "private-value", "code": "private-value"}}
                    ]
                },
                "SENTRY_AUTH_TOKEN",
            )
        self.assertIn("SENTRY_AUTH_TOKEN", str(error.exception))
        self.assertNotIn("private-value", str(error.exception))

    def test_create_accepts_object_or_single_element_list(self):
        row = {"key": "K", "id": "prod-id"}
        for created in (row, [row]):
            self.assertEqual(
                d.confirmed_variable({"created": created, "failed": []}, "K"), row
            )
        for created in ([], [row, row], {"key": "wrong"}):
            with self.assertRaises(d.DeliveryError):
                d.confirmed_variable({"created": created}, "K")

    def test_missing_source_prevents_writes(self):
        with patch.object(d, "vercel_request") as req:
            with self.assertRaises(d.DeliveryError):
                d.sync_vercel(self.config, {})
            req.assert_not_called()





class SharedBoundaryTests(unittest.TestCase):
    def setUp(self):
        import json
        self.apps = json.loads(Path(__file__).with_name("apps.json").read_text())
        self.ga4_apps = json.loads(Path(__file__).with_name("ga4-apps.json").read_text())
        self.config = self.apps["1253290016"]
        self.revision = "b" * 40
        self.env = {
            "GITHUB_REPOSITORY_ID": "1253290016",
            "GITHUB_REPOSITORY_OWNER_ID": "26742",
            "GITHUB_REPOSITORY": "tsilva/modelarchviz",
            "GITHUB_SHA": "a" * 40,
            "SHARED_DELIVERY_REVISION": self.revision,
            "GITHUB_EVENT_NAME": "workflow_dispatch",
        }

    def test_only_fixed_immutable_repository_ids_can_select_a_vault(self):
        for changes in [
            {"GITHUB_REPOSITORY_ID": "999"},
            {"GITHUB_REPOSITORY_OWNER_ID": "999"},
            {"GITHUB_REPOSITORY": "tsilva/shelfer"},
            {"SHARED_DELIVERY_REVISION": "main"},
        ]:
            with self.subTest(changes=changes), patch.dict(os.environ, self.env | changes, clear=True):
                with self.assertRaises(d.DeliveryError):
                    d.configuration()
        with patch.dict(os.environ, self.env, clear=True):
            self.assertEqual(d.configuration(), self.config)

    def test_ga4_config_does_not_read_or_sync_the_chatex_worker_key(self):
        app = self.apps["1399606887"]
        env = self.env | {"GITHUB_REPOSITORY_ID": "1399606887", "GITHUB_REPOSITORY": app["repository"]}
        with patch.dict(os.environ, env, clear=True):
            runtime = d.configuration()
            analytics = d.configuration(ga4_config_only=True)
        self.assertEqual(runtime["destination"], "cloudflare-worker")
        self.assertEqual(d.runtime_secret_names(runtime), ["OPENAI_API_KEY"])
        self.assertEqual(analytics["destination"], "vercel")
        self.assertEqual(d.runtime_secret_names(analytics), ["PUBLIC_GA_MEASUREMENT_ID"])
        self.assertEqual(d.config_names(analytics), {"PUBLIC_GA_MEASUREMENT_ID"})
        self.assertEqual(analytics["vercelProjectId"], runtime["vercelProjectId"])
        self.assertNotIn("workerName", analytics)

    def test_ga4_config_rejects_callers_without_a_separate_mapping(self):
        with patch.dict(os.environ, self.env, clear=True), self.assertRaises(d.DeliveryError):
            d.configuration(ga4_config_only=True)

    def test_scummbench_can_only_select_its_ga4_config_route(self):
        app = self.ga4_apps["1453828526"]
        env = self.env | {"GITHUB_REPOSITORY_ID": "1453828526", "GITHUB_REPOSITORY": app["repository"]}
        with patch.dict(os.environ, env, clear=True):
            with self.assertRaisesRegex(d.DeliveryError, "Unapproved caller repository"):
                d.configuration()
            analytics = d.configuration(ga4_config_only=True)
        self.assertEqual(analytics["infisicalProjectId"], app["infisicalProjectId"])
        self.assertEqual(d.runtime_secret_names(analytics), ["PUBLIC_GA_MEASUREMENT_ID"])
        self.assertTrue(analytics["syncOnly"])

    def test_ga4_config_delivers_only_a_valid_measurement_id_to_vercel(self):
        app = self.apps["1399606887"]
        env = self.env | {"GITHUB_REPOSITORY_ID": "1399606887", "GITHUB_REPOSITORY": app["repository"]}
        key = "PUBLIC_GA_MEASUREMENT_ID"
        with (
            patch.dict(os.environ, env, clear=True),
            patch.object(d.sys, "argv", ["delivery", "sync-ga4-config"]),
            patch.object(d, "context", return_value=env["GITHUB_SHA"]),
            patch.object(d, "verify_ci"),
            patch.object(d, "infisical_secrets", return_value={key: "unexpected-value"}) as read,
            patch.object(d, "sync_vercel") as vercel,
            patch.object(d, "sync_worker") as worker,
        ):
            with self.assertRaisesRegex(d.DeliveryError, "Invalid GA4 measurement ID"):
                d.main()
            vercel.assert_not_called()
            values = {key: "G-0TEST12345"}
            read.return_value = values
            d.main()
            vercel.assert_called_once_with(d.configuration(ga4_config_only=True), values)
            worker.assert_not_called()

    def claims(self):
        return {
            "iss": "https://token.actions.githubusercontent.com",
            "aud": d.INFISICAL,
            "repository": "tsilva/modelarchviz", "repository_id": "1253290016",
            "repository_owner_id": "26742", "ref": "refs/heads/main",
            "sha": "a" * 40, "environment": "Production",
            "workflow_ref": "tsilva/modelarchviz/.github/workflows/production-delivery.yml@refs/heads/main",
            "job_workflow_ref": "tsilva/.github/.github/workflows/production-delivery.yml@" + self.revision,
            "event_name": "workflow_dispatch", "iat": d.time.time(), "exp": d.time.time() + 300,
        }

    def jwt(self, claims):
        import json, base64
        return "header." + base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=") + ".signature"

    def test_oidc_requires_the_pinned_callee_and_exact_caller(self):
        claims = self.claims()
        wrong = {
            "job_workflow_ref": "tsilva/.github/.github/workflows/production-delivery.yml@refs/heads/main",
            "repository_id": "1420482088", "repository_owner_id": "123",
            "sha": "c" * 40, "environment": "Preview", "ref": "refs/heads/pull/1",
            "aud": "other", "event_name": "pull_request", "exp": d.time.time() - 1,
        }
        with patch.dict(os.environ, self.env, clear=True):
            d.validate_oidc(self.jwt(claims), self.config)
            for key, value in wrong.items():
                with self.subTest(key=key), self.assertRaises(d.DeliveryError):
                    d.validate_oidc(self.jwt(claims | {key: value}), self.config)
            for entry_point in ("production-runtime-sync", "production-sentry-prebuilt"):
                workflow = f"tsilva/.github/.github/workflows/{entry_point}.yml"
                for ref in ("refs/heads/main", self.revision):
                    with self.subTest(workflow=workflow, ref=ref), self.assertRaises(d.DeliveryError):
                        d.validate_oidc(
                            self.jwt(claims | {"job_workflow_ref": f"{workflow}@{ref}"}),
                            self.config,
                        )
            with self.assertRaises(d.DeliveryError):
                d.validate_oidc(self.jwt({k:v for k,v in claims.items() if k != "job_workflow_ref"}), self.config)

    def test_wrong_oidc_never_reaches_infisical_login(self):
        env = self.env | {
            "ACTIONS_ID_TOKEN_REQUEST_URL": "https://example.actions.githubusercontent.com/token",
            "ACTIONS_ID_TOKEN_REQUEST_TOKEN": "fake",
        }
        claims = self.claims() | {"job_workflow_ref": "untrusted"}
        with patch.dict(os.environ, env, clear=True), patch.object(d, "mask"), patch.object(d, "request", return_value={"value": self.jwt(claims)}) as request:
            with self.assertRaises(d.DeliveryError):
                d.infisical_secrets(self.config)
            self.assertEqual(request.call_count, 1)

    def test_oidc_binds_the_actual_completed_ci_event_type(self):
        claims = self.claims() | {"event_name": "workflow_run"}
        with patch.dict(os.environ, self.env | {"GITHUB_EVENT_NAME": "workflow_run"}, clear=True):
            d.validate_oidc(self.jwt(claims), self.config)
            for event in ("push", "workflow_dispatch", "pull_request"):
                with self.subTest(event=event), self.assertRaises(d.DeliveryError):
                    d.validate_oidc(self.jwt(claims | {"event_name": event}), self.config)

    def test_production_entry_points_delegate_only_to_immutable_workflows(self):
        workflows = Path(__file__).resolve().parents[2] / "workflows"
        targets = {
            "production-runtime-sync": "production-delivery",
            "production-ga4-runtime-sync": "production-delivery",
            "production-sentry-prebuilt": "vercel-prebuilt",
        }
        for entry_point, target in targets.items():
            with self.subTest(entry_point=entry_point):
                content = (workflows / f"{entry_point}.yml").read_text()
                calls = [
                    line.strip()
                    for line in content.splitlines()
                    if line.strip().startswith("uses:")
                ]
                self.assertEqual(len(calls), 1)
                expected = rf"^uses: tsilva/\.github/\.github/workflows/{target}\.yml@[0-9a-f]{{40}}$"
                self.assertRegex(calls[0], expected)

    def test_sentry_build_credentials_are_outside_runtime_sync(self):
        projects = {
            "aigrounds": "NEXT_PUBLIC_SENTRY_DSN",
            "aipit": "NEXT_PUBLIC_SENTRY_DSN",
            "curriculum-vitae": "NEXT_PUBLIC_SENTRY_DSN",
            "llame": "NEXT_PUBLIC_SENTRY_DSN",
            "minariviz": "NEXT_PUBLIC_SENTRY_DSN",
            "modelarchviz": "NEXT_PUBLIC_SENTRY_DSN",
            "modelviz": "VITE_SENTRY_DSN",
            "nesvibes": "PUBLIC_SENTRY_DSN",
            "reshoot": "NEXT_PUBLIC_SENTRY_DSN",
            "scummweb": "NEXT_PUBLIC_SENTRY_DSN",
            "waxon": "NEXT_PUBLIC_SENTRY_DSN",
        }
        apps = {
            app["repository"].removeprefix("tsilva/"): app
            for app in self.apps.values()
            if app.get("buildOnlySecretNames") == ["SENTRY_AUTH_TOKEN"]
        }
        self.assertEqual(set(apps), set(projects))
        for name, dsn in projects.items():
            with self.subTest(repository=name):
                app = apps[name]
                self.assertNotIn("SENTRY_AUTH_TOKEN", d.runtime_secret_names(app))
                self.assertNotIn("SENTRY_AUTH_TOKEN", d.config_names(app))
                self.assertIn(dsn, d.config_names(app))

    def test_reshoot_realtime_keeps_its_root_source_and_sealing_key_private(self):
        app = self.apps["1317499522"]
        self.assertEqual(app["repository"], "tsilva/reshoot")
        self.assertEqual(app["infisicalProjectId"], "05231e99-a5e4-4d81-bbae-ea17a054ae54")
        self.assertEqual(app["vercelProjectId"], "prj_L1D4dlxsUv8zZORHmxEmDZnE3lCV")
        self.assertTrue({"NEON_REALTIME_URL", "NEON_REALTIME_SECRET"} <= set(app["secretNames"]))
        self.assertIn("NEON_REALTIME_URL", d.config_names(app))
        self.assertNotIn("NEON_REALTIME_SECRET", d.config_names(app))
        self.assertNotIn("secretPaths", app)
        with self.assertRaises(d.DeliveryError):
            d.config_names(app | {"configNames": app["configNames"] + ["NEON_REALTIME_SECRET"]})
        for other in self.apps.values():
            if other["repository"] not in {"tsilva/reshoot", "tsilva/tubescribe"}:
                self.assertFalse({"NEON_REALTIME_URL", "NEON_REALTIME_SECRET"} & set(other["secretNames"]))

    def test_tubescribe_fetches_only_the_pinned_runtime_keys_and_paths(self):
        app = self.apps["1411588422"]
        paths = {
            "AWS_ACCESS_KEY_ID": "/",
            "AWS_SECRET_ACCESS_KEY": "/",
            "CRON_SECRET": "/",
            "TUBESCRIBE_DATABASE_URL": "/",
            "NEON_REALTIME_SECRET": "/neon-realtime",
            "NEON_REALTIME_URL": "/neon-realtime",
            "TUBESCRIBE_PUBLIC_ORIGIN": "/",
            "PUBLIC_GA_MEASUREMENT_ID": "/",
        }
        self.assertEqual(app["repository"], "tsilva/tubescribe")
        self.assertEqual(app["infisicalProjectId"], "1f9874ad-12bc-44a6-b0aa-59027a494b70")
        self.assertEqual(app["vercelProjectId"], "prj_2O9aw5ukOM9mfDR1wSRM90sewBih")
        self.assertEqual(
            d.config_names(app),
            {"NEON_REALTIME_URL", "TUBESCRIBE_PUBLIC_ORIGIN", "PUBLIC_GA_MEASUREMENT_ID"},
        )

        def respond(method, url, *args, **kwargs):
            if method == "POST":
                return {"accessToken": "synthetic-access"}
            parsed = urlsplit(url)
            name = parsed.path.rsplit("/", 1)[-1]
            query = parse_qs(parsed.query)
            self.assertEqual(query["secretPath"], [paths.pop(name)])
            self.assertEqual(query["projectId"], [app["infisicalProjectId"]])
            self.assertEqual(query["environment"], ["prod"])
            self.assertEqual(query["includeImports"], ["false"])
            self.assertEqual(query["expandSecretReferences"], ["false"])
            return {"secret": {
                "secretKey": name, "secretValue": "synthetic-value",
                "workspace": app["infisicalProjectId"], "environment": "prod", "type": "shared",
            }}

        with (
            patch.dict(os.environ, self.env, clear=True),
            patch.object(d, "workflow_oidc", return_value="synthetic-oidc"),
            patch.object(d, "mask"),
            patch.object(d, "request", side_effect=respond),
        ):
            self.assertEqual(set(d.infisical_secrets(app)), set(app["secretNames"]))
        self.assertEqual(paths, {})

    def test_paperclean_conversion_switch_is_private_and_project_scoped(self):
        key = "PAPERCLEAN_CONVERSION_ENABLED"
        app = self.apps["1334242277"]
        self.assertEqual(app["repository"], "tsilva/paperclean-web")
        self.assertEqual(app["infisicalProjectId"], "cdcb608b-f3c1-442b-82c6-c971af61bfad")
        self.assertEqual(app["vercelProjectId"], "prj_stGKNmevpjNfWlCMH8vS1Y3prnFM")
        self.assertEqual(app.get("secretPaths", {}).get(key, "/"), "/")
        self.assertIn(key, d.runtime_secret_names(app))
        self.assertNotIn(key, d.config_names(app))
        with self.assertRaises(d.DeliveryError):
            d.config_names(app | {"configNames": [*app["configNames"], key]})
        for other in self.apps.values():
            if other["repository"] != app["repository"]:
                self.assertNotIn(key, other["secretNames"])

    def test_tubescribe_runtime_credentials_are_private_and_exclude_native_bindings(self):
        app = self.apps["1411588422"]
        private = {"CRON_SECRET", "TUBESCRIBE_DATABASE_URL"}
        self.assertTrue(private <= set(d.runtime_secret_names(app)))
        for key in private:
            with self.assertRaises(d.DeliveryError):
                d.config_names(app | {"configNames": [*app["configNames"], key]})
        native = {"CLERK_SECRET_KEY", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
                  "DATABASE_URL", "DATABASE_URL_UNPOOLED", "POSTGRES_URL_NON_POOLING"}
        self.assertFalse(native.intersection(app["secretNames"]))

    def test_reshoot_native_clerk_keys_are_excluded_from_secret_sync(self):
        app = self.apps["1317499522"]
        for key in ("CLERK_SECRET_KEY", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY"):
            self.assertNotIn(key, app["secretNames"])
            self.assertNotIn(key, d.config_names(app))

    def test_reshoot_payment_mode_is_public_and_scoped_to_its_existing_vault(self):
        app = self.apps["1317499522"]
        self.assertIn("RESHOOT_PAYMENTS_MODE", app["secretNames"])
        self.assertIn("RESHOOT_PAYMENTS_MODE", d.config_names(app))
        for other in self.apps.values():
            if other["repository"] != "tsilva/reshoot":
                self.assertNotIn("RESHOOT_PAYMENTS_MODE", other["secretNames"])

    def test_reshoot_stripe_credentials_stay_private_and_object_ids_are_config(self):
        app = self.apps["1317499522"]
        private = {"STRIPE_TEST_SECRET_KEY", "STRIPE_TEST_WEBHOOK_SECRET"}
        public = {
            "STRIPE_TEST_STARTER_MONTHLY_PRICE_ID",
            "STRIPE_TEST_STUDIO_MONTHLY_PRICE_ID",
            "STRIPE_TEST_PRO_MONTHLY_PRICE_ID",
            "STRIPE_TEST_PORTAL_CONFIGURATION_ID",
        }
        self.assertTrue(private | public <= set(app["secretNames"]))
        self.assertTrue(public <= d.config_names(app))
        self.assertFalse(private & d.config_names(app))
        for key in private:
            with self.assertRaises(d.DeliveryError):
                d.config_names(app | {"configNames": app["configNames"] + [key]})
        for other in self.apps.values():
            if other["repository"] != "tsilva/reshoot":
                self.assertFalse((private | public) & set(other["secretNames"]))

    def test_waldofinder_uses_the_shared_reader_for_secret_sync_only(self):
        app = self.apps["1427252678"]
        self.assertEqual(app["repository"], "tsilva/waldofinder")
        self.assertEqual(app["identityId"], "672c01c3-c025-40f9-b89b-5abcc03e8261")
        self.assertEqual(app["infisicalProjectId"], "43228ca5-1edf-4c4c-bffe-e4c6194f4334")
        self.assertEqual(app["vercelProjectId"], "prj_9JcFTUe60qgFgxkAazfm01UcpXnA")
        self.assertEqual(app["secretNames"], ["OPENROUTER_API_KEY", "PUBLIC_GA_MEASUREMENT_ID"])
        self.assertEqual(d.config_names(app), {"PUBLIC_GA_MEASUREMENT_ID"})
        self.assertTrue(app["syncOnly"])

    def test_yomiru_configuration_cannot_expose_credentials(self):
        public = {
            "PUBLIC_R2_ORIGIN", "R2_BUCKET_NAME", "R2_ENDPOINT",
            "SOURCE_ARCHIVE_R2_BUCKET_NAME", "SOURCE_ARCHIVE_R2_ENDPOINT",
            "YOMIRU_OPENROUTER_CHAT_MODEL",
        }
        private = {
            "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY",
            "SOURCE_ARCHIVE_R2_ACCESS_KEY_ID", "SOURCE_ARCHIVE_R2_SECRET_ACCESS_KEY",
            "OPENROUTER_API_KEY",
        }
        yomiru = self.apps["1462854175"]
        self.assertEqual(yomiru["repository"], "tsilva/yomiru")
        self.assertEqual(yomiru["infisicalProjectId"], "e7b4ba2e-2663-4b69-9975-0b5b7df0e52f")
        self.assertEqual(yomiru["vercelProjectId"], "prj_XOoHoudrOS7bHy5wrqPSGJivsKXM")
        self.assertEqual(set(yomiru["secretNames"]), public | private)
        self.assertEqual(d.config_names(yomiru), public)
        for key in private:
            with self.assertRaises(d.DeliveryError):
                d.config_names(yomiru | {"configNames": sorted(public | {key})})
        for identity in ({"repository": "tsilva/other"}, {"githubRepositoryId": 123}):
            with self.assertRaises(d.DeliveryError):
                d.config_names(yomiru | identity | {"configNames": ["YOMIRU_OPENROUTER_CHAT_MODEL"]})

    def test_yomiru_shared_job_can_only_sync(self):
        with (
            patch.object(d.sys, "argv", ["delivery", "deploy"]),
            patch.object(d, "configuration", return_value=self.apps["1462854175"]),
            patch.object(d, "context") as context,
            self.assertRaisesRegex(d.DeliveryError, "sync only"),
        ):
            d.main()
        context.assert_not_called()

    def test_dontflinch_public_config_only(self):
        app = self.apps["1501986294"]
        self.assertTrue(app["syncOnly"])
        self.assertEqual(app["repository"], "tsilva/dontflinch")
        self.assertEqual(app["infisicalProjectId"], "586b672b-fe39-41ed-a274-ffe11b8fa422")
        self.assertEqual(app["productionDomains"], ["dontflinch.tsilva.eu"])
        self.assertEqual(app["secretNames"], ["PUBLIC_GA_MEASUREMENT_ID", "PUBLIC_SENTRY_DSN"])
        self.assertEqual(app["configNames"], app["secretNames"])
        self.assertNotIn("buildOnlySecretNames", app)
        values = {app["secretNames"][0]: "G-" + "X" * 10,
                  app["secretNames"][1]: "https://" + "a" * 32 + "@o1.ingest.us.sentry.io/123"}
        owner = {"GITHUB_EVENT_NAME": "workflow_dispatch", "GITHUB_ACTOR_ID": "26742",
                 "GITHUB_TRIGGERING_ACTOR": "tsilva"}
        with patch.dict(os.environ, owner), patch.object(d, "request") as network:
            self.assertTrue(d.allowed_event(app))
            for key, wrong in zip(owner, ["workflow_run", "1", "other"]):
                with patch.dict(os.environ, {key: wrong}), self.assertRaises(d.DeliveryError):
                    d.dontflinch_access(app, values)
            for key in ["infisicalProjectId", "vercelTeamId", "vercelProjectId", "configNames", "syncOnly"]:
                with self.assertRaises(d.DeliveryError):
                    d.dontflinch_access(app | {key: []}, values)
            for key in list(values) + ["PRIVATE_KEY"]:
                with self.assertRaises(d.DeliveryError):
                    d.dontflinch_access(app, values | {key: "invalid"})
            network.assert_not_called()

    def test_dontflinch_project_must_be_disconnected(self):
        app = self.apps["1501986294"]
        project = dict(id=app["vercelProjectId"], name="dontflinch", accountId=app["vercelTeamId"])
        with patch.object(d, "vercel_request", return_value=project):
            d.verify_vercel(app)
        for key in ["id", "accountId", "name", "link"]:
            with patch.object(d, "vercel_request", return_value=project | {key: "other"}):
                with self.assertRaises(d.DeliveryError):
                    d.verify_vercel(app)

    def test_onlyfans_sync_is_owner_only_and_cannot_access_artwork_writes(self):
        app = self.apps["1514899483"]
        self.assertIs(app["syncOnly"], True)
        self.assertEqual(d.config_names(app), {"TURNSTILE_HOSTNAME", "TURNSTILE_SITE_KEY",
                                              "PUBLIC_GA_MEASUREMENT_ID", "PUBLIC_SENTRY_DSN"})
        self.assertEqual(set(app["secretNames"]) - d.config_names(app),
                         {"DATABASE_URL", "R2_ACCOUNT_ID", "R2_PRIVATE_BUCKET", "R2_READ_ACCESS_KEY_ID",
                          "R2_READ_SECRET_ACCESS_KEY", "TURNSTILE_SECRET_KEY"})
        owner = dict(GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_ACTOR_ID="26742",
                     GITHUB_TRIGGERING_ACTOR="tsilva")
        with patch.dict(os.environ, owner):
            self.assertTrue(d.allowed_event(app))
            for k, v in zip(owner, ["workflow_run", "1", "other"]):
                with patch.dict(os.environ, {k: v}):
                    self.assertFalse(d.allowed_event(app))
        project = dict(id=app["vercelProjectId"], name="onlyfans", accountId=app["vercelTeamId"])
        with patch.object(d, "vercel_request", return_value=project):
            d.verify_vercel(app)
        for override in [dict(id="other"), dict(name="other"), dict(accountId="other"),
                         dict(link=dict(repoId=1514899483))]:
            with patch.object(d, "vercel_request", return_value=project | override), self.assertRaises(d.DeliveryError):
                d.verify_vercel(app)

    def test_mapping_has_separate_fixed_sources_and_destinations(self):
        self.assertEqual(len(self.apps), 21)
        self.assertEqual(len({v["infisicalProjectId"] for v in self.apps.values()}), 21)
        self.assertEqual(len({v["vercelProjectId"] for v in self.apps.values()}), 21)
        self.assertFalse({"GITHUB_PRODUCTION_DISPATCH_TOKEN", "INFISICAL_WEBHOOK_SIGNING_KEYS"} & set(self.config["secretNames"]))
        for key, app in self.apps.items():
            self.assertEqual(key, str(app["githubRepositoryId"]))
            self.assertTrue(set(app.get("configNames", [])) <= set(app["secretNames"]))

class CompletedCIGateTests(unittest.TestCase):
    """Synthetic GitHub events exercise the production authorization boundary."""

    def setUp(self):
        import json
        import tempfile

        self.json = json
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.event_path = Path(self.temp.name) / "event.json"
        self.sha = "a" * 40
        self.repo = {"id": 123, "full_name": "tsilva/example"}
        self.config = {"repository": "tsilva/example", "githubRepositoryId": 123}
        self.run = {
            "id": 51, "workflow_id": 12, "run_number": 3, "run_attempt": 1,
            "path": ".github/workflows/ci.yml", "event": "push",
            "head_branch": "main", "head_sha": self.sha,
            "status": "completed", "conclusion": "success",
            "repository": self.repo.copy(), "head_repository": self.repo.copy(),
        }
        self.env = {
            "GITHUB_REPOSITORY": "tsilva/example", "GITHUB_REF": "refs/heads/main",
            "GITHUB_EVENT_NAME": "workflow_run", "GITHUB_SHA": self.sha,
            "GITHUB_WORKFLOW_REF": "tsilva/example/.github/workflows/production-delivery.yml@refs/heads/main",
            "GITHUB_EVENT_PATH": str(self.event_path), "GH_TOKEN": "fake-github",
        }
        self.write_event(self.run)

    def write_event(self, run, **changes):
        event = {"action": "completed", "repository": self.repo, "workflow_run": run}
        self.event_path.write_text(self.json.dumps(event | changes))

    def test_completed_main_ci_authorizes_its_exact_commit_without_sleeping(self):
        with (
            patch.dict(os.environ, self.env, clear=True),
            patch.object(d, "request", side_effect=[
                {"object": {"sha": self.sha}}, {"workflow_runs": [self.run]},
            ]) as request,
            patch.object(d.time, "sleep") as sleep,
        ):
            self.assertEqual(d.context(self.config), self.sha)
            d.verify_ci(self.config, self.sha)
        self.assertEqual(request.call_count, 2)
        sleep.assert_not_called()
        self.assertTrue(all(call.args[0] == "GET" for call in request.call_args_list))

    def test_manual_dispatch_requires_already_successful_ci_without_event_file(self):
        self.event_path.unlink()
        with (
            patch.dict(os.environ, self.env | {"GITHUB_EVENT_NAME": "workflow_dispatch"}, clear=True),
            patch.object(d, "request", return_value={"workflow_runs": [self.run]}),
            patch.object(d.time, "sleep") as sleep,
        ):
            d.verify_ci(self.config, self.sha)
        sleep.assert_not_called()

    def test_push_and_untrusted_events_are_rejected_before_network(self):
        for event in ("push", "pull_request", "pull_request_target", "repository_dispatch"):
            with (
                self.subTest(event=event),
                patch.dict(os.environ, self.env | {"GITHUB_EVENT_NAME": event}, clear=True),
                patch.object(d, "request") as request,
            ):
                with self.assertRaises(d.DeliveryError):
                    d.context(self.config)
                request.assert_not_called()

    def test_untrusted_or_unsuccessful_trigger_is_rejected_before_network(self):
        bad = [
            {"head_sha": "b" * 40}, {"head_branch": "feature"},
            {"event": "pull_request"}, {"event": "workflow_dispatch"},
            {"path": ".github/workflows/impostor.yml"},
            {"conclusion": "failure"}, {"conclusion": "cancelled"},
            {"conclusion": "skipped"}, {"conclusion": "neutral"},
            {"status": "in_progress"}, {"id": 0}, {"run_attempt": True},
            {"head_repository": self.repo | {"id": 456}},
            {"repository": self.repo | {"id": 456}},
            {"head_repository": self.repo | {"full_name": "attacker/example"}},
        ]
        for change in bad:
            self.write_event(self.run | change)
            with (
                self.subTest(change=change), patch.dict(os.environ, self.env, clear=True),
                patch.object(d, "request") as request,
            ):
                with self.assertRaises(d.DeliveryError):
                    d.context(self.config)
                request.assert_not_called()

    def test_invalid_event_envelope_is_rejected_before_network(self):
        for changes in ({"action": "requested"}, {"repository": self.repo | {"id": 456}}):
            self.write_event(self.run, **changes)
            with (
                self.subTest(changes=changes), patch.dict(os.environ, self.env, clear=True),
                patch.object(d, "request") as request,
            ):
                with self.assertRaises(d.DeliveryError):
                    d.context(self.config)
                request.assert_not_called()
        self.event_path.write_text("not-json")
        with patch.dict(os.environ, self.env, clear=True), patch.object(d, "request") as request:
            with self.assertRaises(d.DeliveryError):
                d.context(self.config)
            request.assert_not_called()

    def test_authoritative_ci_metadata_must_still_match_the_completed_event(self):
        for change in (
            {"id": 52}, {"workflow_id": 13}, {"run_attempt": 2}, {"run_number": 4},
            {"status": "in_progress"}, {"conclusion": "failure"},
            {"head_repository": self.repo | {"id": 456}},
            {"path": ".github/workflows/impostor.yml"},
        ):
            with (
                self.subTest(change=change), patch.dict(os.environ, self.env, clear=True),
                patch.object(d, "request", return_value={"workflow_runs": [self.run | change]}) as request,
                patch.object(d.time, "sleep") as sleep,
            ):
                with self.assertRaises(d.DeliveryError):
                    d.verify_ci(self.config, self.sha)
                request.assert_called_once()
                sleep.assert_not_called()

    def test_latest_pending_or_failed_run_blocks_an_older_success(self):
        for status, conclusion in (("queued", None), ("in_progress", None), ("completed", "failure")):
            latest = self.run | {"id": 52, "run_number": 4, "status": status, "conclusion": conclusion}
            with (
                self.subTest(status=status),
                patch.dict(os.environ, self.env | {"GITHUB_EVENT_NAME": "workflow_dispatch"}, clear=True),
                patch.object(d, "request", return_value={"workflow_runs": [self.run, latest]}),
                patch.object(d.time, "sleep") as sleep,
            ):
                with self.assertRaises(d.DeliveryError):
                    d.verify_ci(self.config, self.sha)
                sleep.assert_not_called()

    def test_missing_ci_blocks_before_any_secret_access(self):
        with (
            patch.dict(os.environ, self.env, clear=True),
            patch.object(d, "configuration", return_value=self.config),
            patch.object(d.sys, "argv", ["production_delivery.py", "sync"]),
            patch.object(d, "request", side_effect=[
                {"object": {"sha": self.sha}}, {"workflow_runs": []},
            ]),
            patch.object(d, "infisical_secrets") as secrets,
            patch.object(d, "vercel_request") as vercel,
            patch.object(d.time, "sleep") as sleep,
        ):
            with self.assertRaises(d.DeliveryError):
                d.main()
        secrets.assert_not_called()
        vercel.assert_not_called()
        sleep.assert_not_called()

    def test_main_advancing_after_ci_completion_holds_delivery(self):
        with (
            patch.dict(os.environ, self.env, clear=True),
            patch.object(d, "request", return_value={"object": {"sha": "b" * 40}}),
        ):
            with self.assertRaises(d.DeliveryError):
                d.context(self.config)



if __name__ == "__main__":
    unittest.main()
