import json
import subprocess
import time
import unittest
from unittest.mock import patch

import host_delivery as host


class HostTests(unittest.TestCase):
    def setUp(self):
        self.pin, self.sha, self.run = "a"*40, "b"*40, "1234"
        self.ctx = host.context(self.pin, self.sha, self.run)
        self.record = dict(context=self.ctx, expires=int(time.time())+600, key="x"*43, challenge="y"*43)

    def test_registered_caller(self):
        pin, sha, run = self.pin, self.sha, self.run
        c = dict(iss="https://token.actions.githubusercontent.com", aud=host.api.INFISICAL,
                 repository=host.REPO, repository_id="1265171001", repository_owner_id="26742",
                 runner_environment="github-hosted", run_attempt="1", ref="refs/heads/main",
                 sha=sha, workflow_sha=sha, job_workflow_ref=host.TRUST+pin, job_workflow_sha=pin,
                 actor_id="26742", event_name="workflow_dispatch", run_id=run,
                 workflow_ref=host.REPO+"/"+host.CALLER+"@refs/heads/main",
                 sub="repo:tsilva@26742/gradlab@1265171001:ref:refs/heads/main",
                 iat=time.time(), exp=time.time()+180)
        host.claims(c, pin, sha, run)
        for k, v in dict(repository_id="2", run_attempt="2", ref="refs/heads/fork",
                         runner_environment="self-hosted", job_workflow_ref="main",
                         workflow_ref="wrong", sub="wrong", actor_id="3", run_id="99",
                         workflow_sha="b", environment="Production", exp=0).items():
            with self.subTest(field=k), self.assertRaises(ValueError):
                host.claims(c | {k:v}, pin, sha, run)
        ci = dict(head_sha=sha, head_branch="main", event="push", repository={"id":1265171001},
                  path=".github/workflows/gradlab-python-checks.yml", conclusion="success")
        host.check_ci([ci], sha)
        for rows in [[], [ci | {"conclusion":"failure"}], [ci | {"head_sha":pin}]]:
            with self.assertRaises(ValueError):
                host.check_ci(rows, sha)

    def test_expiry_and_replay(self):
        host.recipient(json.dumps(self.record), self.ctx)
        for extra in [dict(expires=0), dict(expires=time.time()+1200), dict(context=self.ctx+"2"),
                      dict(key="bad"), dict(project="other")]:
            with self.assertRaises(ValueError):
                host.recipient(json.dumps(self.record | extra), self.ctx)
        with patch.object(host.api, "required", side_effect=[self.pin, self.sha, "999"]), \
                patch.object(host, "login", return_value="fixture"), \
                patch.object(host, "read", return_value=json.dumps(self.record)) as read, \
                self.assertRaises(SystemExit):
            host.main()
        read.assert_called_once_with("fixture", "tracking", host.REGISTER)

    def test_scope_and_ciphertext(self):
        self.assertEqual(len({x["project"] for x in host.SCOPES.values()}), 4)
        with patch.object(host.api, "request") as request:
            for group, key in [("control", "AWS_ACCESS_KEY_ID"), ("cleanup", host.REGISTER)]:
                with self.assertRaises(ValueError):
                    host.read("fixture", group, key)
            request.assert_not_called()
        data = {n:{k:"synthetic" for k in cfg["keys"]} for n,cfg in host.SCOPES.items()}
        with self.assertRaises(ValueError):
            host.seal(self.record, data | {"control":{"other":"synthetic"}})
        js = """
        const crypto = require('node:crypto'), assert = require('node:assert/strict');
        const {privateKey, publicKey} = crypto.generateKeyPairSync('x25519');
        const [target, data] = JSON.parse(require('node:fs').readFileSync(0,'utf8'));
        target.key = publicKey.export({format:'jwk'}).x;
        const wire = require('node:child_process').execFileSync(process.execPath,[process.argv[1]],
                      {input:JSON.stringify([target,data]),encoding:'utf8'});
        assert(!wire.includes('synthetic'));
        const [x,iv,body,tag] = wire.split('.');
        const peer = crypto.createPublicKey({key:{kty:'OKP',crv:'X25519',x},format:'jwk'});
        const shared = crypto.diffieHellman({privateKey,publicKey:peer});
        function open(ctx, text) {
          const key = crypto.hkdfSync('sha256',shared,Buffer.from(ctx),'host-delivery/v1',32);
          const dec = crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(iv,'base64url'));
          dec.setAuthTag(Buffer.from(tag,'base64url'));
          dec.setAAD(Buffer.from(ctx));
          return JSON.parse(Buffer.concat([dec.update(text),dec.final()]));
        }
        const text = Buffer.from(body,'base64url');
        assert.deepStrictEqual(open(target.context,text).data,data);
        assert.throws(()=>open(target.context+'2',text));
        text[0] ^= 1;
        assert.throws(()=>open(target.context,text));
        """
        subprocess.run(["node", "-e", js, str(host.ROOT/"host_seal.mjs")],
                       input=json.dumps([self.record, data]), text=True, check=True)
