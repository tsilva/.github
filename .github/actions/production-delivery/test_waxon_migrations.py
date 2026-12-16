import os
import unittest
from unittest.mock import Mock, patch

import waxon_migrations as m


class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.rows = [(str(i) * 64, i, "SELECT 1;") for i in range(1, 10)]
        self.history = [f"{h}|{t}" for h, t, _ in self.rows]
        self.env = dict(GITHUB_REPOSITORY="tsilva/waxon", GITHUB_REPOSITORY_ID="1252573192",
                        GITHUB_REPOSITORY_OWNER_ID="26742", SHARED_DELIVERY_REVISION="a"*40,
                        GITHUB_EVENT_NAME="workflow_run")

    def test_scoped_reader(self):
        with patch.dict(os.environ, self.env, clear=True):
            self.assertEqual(m.delivery.runtime_secret_names(m.source()), [m.KEY])
            for changes in ({"GITHUB_EVENT_NAME": "repository_dispatch"},
                            {"GITHUB_REPOSITORY":"tsilva/tubescribe", "GITHUB_REPOSITORY_ID":"1411588422"}):
                with patch.dict(os.environ, changes), self.assertRaises(ValueError):
                    m.source()

    def test_manifest_before_login(self):
        with patch.dict(os.environ, self.env, clear=True), patch.object(m.delivery, "context"), \
                patch.object(m.delivery, "verify_ci"), patch.object(m, "contents", return_value=b'{}'), \
                patch.object(m.delivery, "infisical_secrets") as secrets:
            with self.assertRaises(KeyError):
                m.main()
            secrets.assert_not_called()

    def test_connection(self):
        url = "postgresql://test:synthetic@ep-test.neon.tech/test?sslmode=require"
        self.assertEqual(m.connection(url)["PGSSLMODE"], "verify-full")
        for bad in [url.replace("ep-test", "ep-test-pooler"), url + "&host=invalid",
                    url.replace("require", "disable"), url.replace("neon.tech", "neon.tech.invalid")]:
            with self.assertRaises(ValueError):
                m.connection(bad)

    def test_read_only_and_mismatches(self):
        with patch.object(m, "execute", return_value=self.history) as execute:
            self.assertEqual(m.apply({}, self.rows, None), 0)
            self.assertIn("BEGIN READ ONLY", execute.call_args.args[1])
            execute.assert_called_once()
        for bad in [[], self.history[:7], self.history[::-1], self.history + ["extra"]]:
            with patch.object(m, "execute", return_value=bad) as execute, self.assertRaises(ValueError):
                m.apply({}, self.rows, None)
            execute.assert_called_once()

    def test_pending_rechecks_prefix_and_readback(self):
        authorize = Mock()
        with patch.object(m, "execute", side_effect=[self.history[:8], [], self.history]) as execute:
            self.assertEqual(m.apply({}, self.rows, authorize), 1)
            authorize.assert_called_once()
            sql = execute.call_args_list[1].args[1]
            self.assertIn("ACCESS EXCLUSIVE", sql)
            self.assertIn("IS DISTINCT FROM", sql)
            self.assertEqual(sql.count("INSERT INTO"), 1)
            self.assertTrue(sql.endswith("COMMIT;"))
        with patch.object(m, "execute", side_effect=[self.history[:8], [], []]), self.assertRaises(ValueError):
            m.apply({}, self.rows, authorize)

    def test_no_inherited_credentials(self):
        with patch.object(m.subprocess, "run", return_value=Mock(stdout=b"")) as run:
            m.execute({"PGHOST": "example.invalid"}, "SELECT 1;")
            self.assertEqual(run.call_args.kwargs["env"], {"PGHOST":"example.invalid"})
            self.assertNotIn("SELECT 1;", run.call_args.args[0])
