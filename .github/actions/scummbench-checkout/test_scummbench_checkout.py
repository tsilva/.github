"""Offline checks for the proposed ScummBench checkout."""

import importlib.util
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

spec = importlib.util.spec_from_file_location(
    "scummbench_checkout", Path(__file__).with_name("scummbench-checkout.py")
)
checkout = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checkout)


class CheckoutTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.sha = "a" * 40
        self.env = {
            "GITHUB_REPOSITORY": checkout.AGENTSCUMM,
            "GITHUB_ACTOR_ID": str(checkout.OWNER_ID),
            "GITHUB_EVENT_NAME": "push",
            "GITHUB_REF": "refs/heads/main",
            "GITHUB_SHA": self.sha,
            "GITHUB_WORKSPACE": str(self.root),
            "RUNNER_TEMP": str(self.root),
            "SCUMMBENCH_CI_APP_ID": "42",
            "SCUMMBENCH_CI_INSTALLATION_ID": "43",
            "SCUMMBENCH_CI_APP_FINGERPRINT": "a" * 64,
        }
        self.event = {"repository": {"id": checkout.AGENTSCUMM_ID, "owner": {"id": checkout.OWNER_ID}}}
        self.mint = {
            "token": "fake-installation-token",
            "repositories": [{"id": checkout.SCUMMBENCH_ID, "full_name": checkout.SCUMMBENCH}],
            "permissions": {"contents": "read", "metadata": "read"},
        }
        self.calls = []
        self.fetch_error = None

    def fake_http(self, method, url, bearer, payload=None):
        target = urlsplit(url)
        self.calls.append((method, target.netloc, target.path))
        if target.path == "/app/installations/43/access_tokens":
            self.assertEqual((method, bearer), ("POST", "fake-app-jwt"))
            self.assertEqual(payload, {
                "repository_ids": [checkout.SCUMMBENCH_ID], "permissions": {"contents": "read"},
            })
            return self.mint
        self.assertEqual((method, target.netloc, target.path, bearer, payload), (
            "DELETE", "api.github.com", "/installation/token", "fake-installation-token", None,
        ))
        return {}

    def fake_sign(self, key, app, fingerprint, work):
        self.assertEqual((key, app, fingerprint), (b"fake-app-key", 42, "a" * 64))
        self.assertTrue(work.is_dir())
        return "fake-app-jwt"

    def fake_fetch(self, token, dest):
        self.assertEqual((token, dest), ("fake-installation-token", self.root / "scummbench"))
        self.calls.append(("fetch", "", ""))
        if self.fetch_error:
            raise self.fetch_error

    def run_checkout(self):
        checkout.prepare(self.env, self.event, b"fake-app-key", http=self.fake_http,
                         signer=self.fake_sign, fetch=self.fake_fetch)

    def use_pr(self):
        ref = "refs/pull/12/merge"
        self.event["number"] = 12
        self.event["pull_request"] = {
            "head": {"repo": {"id": checkout.AGENTSCUMM_ID}},
            "base": {"ref": "main", "repo": {"id": checkout.AGENTSCUMM_ID}},
            "user": {"id": checkout.OWNER_ID},
        }
        self.env.update(GITHUB_EVENT_NAME="pull_request", GITHUB_REF=ref)

    def test_owner_push_mints_fetches_and_revokes(self):
        self.run_checkout()
        self.assertEqual([call[0] for call in self.calls], ["POST", "fetch", "DELETE"])

    def test_owner_same_repo_pr(self):
        self.use_pr()
        self.run_checkout()
        self.assertEqual(self.calls[-1][0], "DELETE")

    def test_fork_pr_rejected_before_using_the_key(self):
        self.use_pr()
        self.event["pull_request"]["head"]["repo"]["id"] = 123
        with self.assertRaises(checkout.CheckoutError):
            self.run_checkout()
        self.assertEqual(self.calls, [])

    def test_wrong_owner_actor_and_ref_rejected_before_using_the_key(self):
        env = self.env.copy()
        for key, value in (("GITHUB_ACTOR_ID", "1"), ("GITHUB_REF", "refs/heads/other"),
                           ("GITHUB_REPOSITORY", "other/agentscumm")):
            with self.subTest(key=key):
                self.env = env | {key: value}
                with self.assertRaises(checkout.CheckoutError):
                    self.run_checkout()
        self.assertEqual(self.calls, [])

    def test_empty_environment_secret_fails_before_minting(self):
        with self.assertRaises(checkout.CheckoutError):
            checkout.prepare(self.env, self.event, b"", http=self.fake_http,
                             signer=self.fake_sign, fetch=self.fake_fetch)
        self.assertEqual(self.calls, [])

    def test_revokes_overbroad_token_without_fetching(self):
        self.mint["repositories"].append({"id": 2, "full_name": "tsilva/other"})
        with self.assertRaises(checkout.CheckoutError):
            self.run_checkout()
        self.assertEqual([call[0] for call in self.calls], ["POST", "DELETE"])

    def test_revokes_token_after_fetch_failure(self):
        self.fetch_error = OSError("fake failure")
        with self.assertRaises(OSError):
            self.run_checkout()
        self.assertEqual(self.calls[-1][0], "DELETE")

    def test_git_isolation_and_exact_commit(self):
        with patch.object(checkout.subprocess, "run") as run, patch.object(
            checkout.subprocess, "check_output", return_value=checkout.SCUMMBENCH_COMMIT + "\n"
        ) as rev_parse, patch.dict(checkout.os.environ, {
            "GIT_CONFIG_VALUE_0": "old-credential", checkout.KEY_ENV: "fake-unexpected-environment-key",
        }):
            checkout.fetch_private_commit("fake-installation-token", self.root / "scummbench")
        init, fetch, detached = run.call_args_list
        self.assertEqual(fetch.args[0][-2:], [f"https://github.com/{checkout.SCUMMBENCH}.git",
                                             checkout.SCUMMBENCH_COMMIT])
        self.assertEqual(fetch.kwargs["env"]["GIT_CONFIG_VALUE_1"], "false")
        self.assertIn("Authorization: Basic", fetch.kwargs["env"]["GIT_CONFIG_VALUE_0"])
        self.assertNotIn(checkout.KEY_ENV, fetch.kwargs["env"])
        for call in (init, detached, rev_parse.call_args):
            self.assertNotIn("GIT_CONFIG_VALUE_0", call.kwargs["env"])
            self.assertNotIn(checkout.KEY_ENV, call.kwargs["env"])
        self.assertNotIn("fake-installation-token", str(run.call_args_list))

    def test_openssl_can_sign_without_a_key_file(self):
        with TemporaryDirectory(dir=self.root) as scratch:
            public = Path(scratch)
            key = subprocess.run(
                ["openssl", "genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048"],
                capture_output=True, check=True,
            ).stdout
            pub_key = subprocess.run(
                ["openssl", "pkey", "-pubout", "-outform", "DER"], input=key,
                capture_output=True, check=True,
            ).stdout
            fingerprint = checkout.hashlib.sha256(pub_key).hexdigest()
            jwt = checkout.sign_app_jwt(key, 42, fingerprint, public)
            self.assertEqual(len(jwt.split(".")), 3)
            self.assertEqual(list(public.iterdir()), [public / "jwt-message"])
            self.assertEqual((public / "jwt-message").read_text(), ".".join(jwt.split(".")[:2]))


if __name__ == "__main__":
    unittest.main()
