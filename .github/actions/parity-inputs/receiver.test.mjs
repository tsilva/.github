import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {context, digest, seal} from './envelope.mjs';

async function exercise(status, payload, expected) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receiver-test-'));
  const root = path.join(dir,'parity-inputs');
  const env = {RUNNER_TEMP:dir, GITHUB_REPOSITORY_ID:'123', GITHUB_RUN_ID:'555',
    GITHUB_RUN_ATTEMPT:'1', GITHUB_SHA:'a'.repeat(40), GITHUB_OUTPUT:path.join(dir,'outputs')};
  try {
    for (const name of ['receiver.mjs','envelope.mjs']) {
      fs.copyFileSync(new URL(name,import.meta.url),path.join(dir,name));
    }
    fs.writeFileSync(path.join(dir,'assets.json'),JSON.stringify({
      123:[{filename:'sample',object_key:'fixture',size:4,sha256:digest('safe')}]
    }));
    fs.writeFileSync(path.join(dir,'mock.mjs'),`
      globalThis.fetch = async () => new Response(${JSON.stringify(payload)}, {
        status:${status},headers:{}
      });
    `);
    const child = spawnSync(process.execPath,['--import','./mock.mjs','receiver.mjs','start'],
      {env, cwd:dir,timeout:20000,encoding:'utf8'});
    assert.equal(child.status,0);
    const output = fs.readFileSync(env.GITHUB_OUTPUT,'utf8');
    assert(output.includes('digest=sha256:'+digest(context(env))));
    const key = output.match(/subject=parity-([A-Za-z0-9_-]{43})/)[1];
    const url = 'https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/roms-private/fixture?X-Amz-Expires=90';
    fs.writeFileSync(path.join(root,'sealed'),seal(key,context(env),[url]));
    for (let i=0;i<100 && !['ready','failed'].some(n=>fs.existsSync(path.join(root,n)));i++) await delay(100);
    assert(!fs.existsSync(path.join(root,'sealed')));
    if (expected==='ready') {
      assert(fs.existsSync(path.join(root,'ready')));
      assert.equal(fs.readFileSync(path.join(root,'sample'),'utf8'),'safe');
    } else {
      assert(!fs.existsSync(path.join(root,'sample')));
      assert.equal(fs.readFileSync(path.join(root,'failed'),'utf8'),expected);
    }
  } finally {
    fs.rmSync(dir,{recursive:true,force:true});
  }
}

test('the isolated holder consumes a sealed grant and checks the response',async () => {
  await exercise(200,'safe','ready');
  await exercise(403,'hidden','authorization');
  await exercise(200,'more than four bytes','size');
  await exercise(200,'fake','digest');
});
