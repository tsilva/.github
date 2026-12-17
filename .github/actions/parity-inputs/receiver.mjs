import {fork} from 'node:child_process';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {pair, encode, digest, context, opener} from './envelope.mjs';

const env = process.env;
const dir = env.RUNNER_TEMP + '/parity-inputs';
const ctx = context(env);
const assets = JSON.parse(fs.readFileSync(new URL('./assets.json',import.meta.url)))[env.GITHUB_REPOSITORY_ID];

let stage = 'handoff';
async function fetchAll(urls) {
  stage = 'destination';
  assert(Array.isArray(urls) && urls.length === assets.length);
  for (const [i,asset] of assets.entries()) {
    stage = 'destination';
    const url = new URL(urls[i]);
    assert(/^https:\/\/[0-9a-f]{32}\.r2\.cloudflarestorage\.com$/.test(url.origin));
    assert(!url.username && !url.password && url.pathname === '/roms-private/'+asset.object_key);
    assert(url.searchParams.get('X-Amz-Expires') === '90');
    stage = 'network';
    const res = await fetch(url,{redirect:'error', signal:AbortSignal.timeout(15000),
      headers:{'accept-encoding':'identity'}});
    if (res.status !== 200) {
      stage = [401,403].includes(res.status) ? 'authorization' : res.status === 404 ? 'missing-object' : 'response';
      throw Error();
    }
    stage = 'size';
    const declared = res.headers.get('content-length');
    assert(declared === null || Number(declared) === asset.size);
    const data = Buffer.alloc(asset.size);
    let offset = 0;
    for await (const chunk of res.body) {
      assert(offset + chunk.length <= asset.size);
      data.set(chunk,offset);
      offset += chunk.length;
    }
    assert(offset === asset.size);
    stage = 'digest';
    assert(digest(data) === asset.sha256);
    stage = 'storage';
    fs.writeFileSync(dir+'/'+asset.filename, data, {flag:'wx',mode:0o600});
  }
}

async function start() {
  assert(assets && env.GITHUB_RUN_ATTEMPT === '1');
  fs.mkdirSync(dir,{mode:0o700});
  const names = ['RUNNER_TEMP','GITHUB_REPOSITORY_ID','GITHUB_RUN_ID','GITHUB_RUN_ATTEMPT','GITHUB_SHA'];
  const child = fork(fileURLToPath(import.meta.url),['hold'],{detached:true,
    env:Object.fromEntries(names.map(k=>[k,env[k]])),stdio:['ignore','ignore','ignore','ipc']});
  const timer = setTimeout(()=>{child.kill();process.exit(1);},15000);
  child.once('message',key=>{
    assert.match(key,/^[A-Za-z0-9_-]{43}$/);
    fs.appendFileSync(env.GITHUB_OUTPUT,'subject=parity-'+key+'\ndigest=sha256:'+digest(ctx)+'\n');
    child.disconnect();
    child.unref();
    clearTimeout(timer);
  });
}

async function hold() {
  const {privateKey,publicKey} = pair();
  process.send(encode(publicKey));
  for (let i=0;i<960;i++) {
    if (!fs.existsSync(dir)) throw Error();
    if (fs.existsSync(dir+'/sealed')) {
      const sealed = fs.readFileSync(dir+'/sealed','utf8').trim();
      fs.unlinkSync(dir+'/sealed');
      await fetchAll(opener(privateKey,ctx)(sealed));
      fs.writeFileSync(dir+'/ready','ok',{flag:'wx'});
      return;
    }
    await delay(1000);
  }
  throw Error();
}

try {
  if (process.argv[2]==='start') await start();
  else if (process.argv[2]==='hold') await hold();
  else throw Error();
} catch {
  if (process.argv[2]==='hold' && fs.existsSync(dir)) fs.writeFileSync(dir+'/failed',stage);
  process.exitCode = 1;
}
