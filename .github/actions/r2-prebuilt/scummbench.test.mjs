import assert from "node:assert/strict";
import test from "node:test";
import {verify} from "./protected/scummbench.mjs";

const sha = "a".repeat(40);
const site = "https://scummbench.tsilva.eu";
const feed = "https://scummbench-results.tsilva.eu/results/current.json";
function fixture({commit = sha, stamp = commit, cache = "HIT", replay = commit, replayHit = replay,
  replayCache = "HIT", replayHeaders = {}, leak, login, extra, cors = site} = {}) {
  let firstReplay = true;
  const run = {id:"test", points:[{actions:2, progress:3}], ...extra};
  const data = {schema_version:1, diagnostics:{plotted:1, counts_only:0},
    games:[{benchmarks:[{contract:{}, runs:[run]}]}]};
  return async (url, options) => {
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "manual");
    const base = 'https://assets-scummbench.tsilva.eu/site-assets/bundle/' + "a".repeat(64) + '/';
    if (url === site + "/") return new Response('<meta name="release" content="' + stamp +
      '"><div id="results"></div><script src="' + base + 'app.js"></script>',
      {status:login ? 302 : 200, headers:{"content-type":"text/html","x-scummbench-cache":cache,
        "cache-control":"public, max-age=0, must-revalidate"}});
    if (url === site + "/replays.html") {
      const first = firstReplay;
      firstReplay = false;
      return new Response('<meta name="release" content="' + (first ? replay : replayHit) +
        '"><script src="' + base + 'replays.js"></script>', {headers:{
          "content-type":"text/html","x-scummbench-cache":first ? "MISS" : replayCache,
          "x-scummbench-page":"public-replays-v1","cache-control":"public, max-age=0, must-revalidate",...replayHeaders}});
    }
    if (url === site + "/build-info.json") return Response.json({commit});
    if (url === site + "/api/results") return Response.redirect(feed, 307);
    if (url === feed) return Response.json(data, {headers:{"access-control-allow-origin":cors}});
    if (url === site + "/results.json") return Response.json(data);
    return new Response(null, {status:leak && url.endsWith(leak) ? 200 : 404});
  };
}

test("ScummBench accepts the previous build only before promotion", async () => {
  await verify("before", sha, fixture({commit:"b".repeat(40)}));
  await verify("after", sha, fixture());
  await verify("before", sha, fixture({cache:"",stamp:""}));
  for (const bad of [{stamp:"b".repeat(40)},{replay:"b".repeat(40)},{cache:"MISS"},{cache:""}])
    await assert.rejects(verify("after",sha,fixture(bad)));
  for (const bad of [{replayHit:"b".repeat(40)}, {replayCache:"MISS"}, {replayCache:""},
    {replayHeaders:{"x-scummbench-page":"public-results-v1"}}, {replayHeaders:{"cache-control":"private"}},
    {replayHeaders:{"content-type":"application/json"}}])
    await assert.rejects(verify("after",sha,fixture(bad)));
  await assert.rejects(verify("after", sha, fixture({commit:"b".repeat(40)})));
  await assert.rejects(verify("after", sha, fixture({login:true})));
  await assert.rejects(verify("after", sha, fixture({cors:"*"})));
});

test("ScummBench rejects private routes and non-display fields", async () => {
  for (const leak of ["/spectator.js", "/spectator.css", "/frame", "/actions", "/run.json"]) {
    await assert.rejects(verify("after", sha, fixture({leak})));
  }
  for (const extra of [{trajectory:[]}, {points:[{actions:2, progress:3, frame:"private"}]}]) {
    await assert.rejects(verify("after", sha, fixture({extra})));
  }
});

test("only confirmed challenges permit an independent, uncached browser observation", async () => {
  const challenge = () => new Response(null, {status:403, headers:{"cf-mitigated":"challenge", "cf-ray":"test"}});
  let opened = 0, closed = 0, contexts = 0;
  const visited = [];
  function observer(read, {starts = 2, wire = true, duplicate, credentials, missingOrigin} = {}) {
    return async () => {
      opened++;
      return {
        close:async () => { closed++; },
        browser:{createBrowserContext:async () => ({
          close:async () => { contexts++; },
          newPage:async () => ({
            setCacheEnabled:async enabled => assert.equal(enabled, false),
            setBypassServiceWorker:async enabled => assert.equal(enabled, true),
            setExtraHTTPHeaders:async function(headers) { this.headers = headers; },
            createCDPSession:async function() { return this; },
            on(event, handler) { this[event] = handler; },
            allowed:[], blocked:[],
            async send(method, options) {
              switch (method) {
                case "Page.getFrameTree": return {frameTree:{frame:{id:"main"}}};
                case "Network.enable": return;
                case "Fetch.enable":
                  assert.deepEqual(options.patterns, [{urlPattern:"*", requestStage:"Request"}]);
                  return;
                case "Fetch.continueRequest":
                  assert.equal(options.interceptResponse, true);
                  this.allowed.push(options.requestId);
                  return;
                case "Fetch.failRequest": this.blocked.push(options.requestId); return;
                case "Fetch.getResponseBody":
                  assert.equal(this.result.status, 200);
                  assert.equal(options.requestId, "reply");
                  return {body:Buffer.from(await this.result.text()).toString("base64"), base64Encoded:true};
                default: assert.fail(method);
              }
            },
          }),
        })},
        async navigate(page, url) {
          assert.deepEqual(page.headers, url === feed ? {Origin:site} : undefined);
          const event = {resourceType:"Document", frameId:"main", request:{url, method:"GET"}, networkId:"n"};
          const pause = change => page["Fetch.requestPaused"]({...event, ...change});
          pause({requestId:"script", resourceType:"Script"});
          pause({requestId:"frame", frameId:"child"});
          pause({requestId:"wrong", request:{url:site + "/other", method:"GET"}});
          pause({requestId:"redirect", redirectedRequestId:"other"});
          assert.deepEqual(page.blocked, ["script", "frame", "wrong", "redirect"]);
          for (let i = 0; i < starts; i++) pause({requestId:i});
          assert.deepEqual(page.allowed, starts === 1 ? [0] : [0, 1]);
          visited.push(url);
          const result = page.result = await read(url, {redirect:"manual", credentials:"omit"});
          if (wire) {
            const headers = {...(!missingOrigin && page.headers), ...credentials};
            page["Network.requestWillBeSentExtraInfo"]({requestId:"n", headers});
            if (duplicate) page["Network.responseReceivedExtraInfo"]({statusCode:307});
            page["Network.responseReceivedExtraInfo"]({statusCode:result.status});
          }
          pause({requestId:"reply", responseStatusCode:result.status,
            responseHeaders:Array.from(result.headers, ([name,value]) => ({name,value}))});
          return new Promise(() => {}); // Navigation stays paused until context teardown.
        },
      };
    };
  }
  for (const headers of [{}, {"cf-ray":"test"}, {"cf-mitigated":"challenge"}]) {
    await assert.rejects(verify("after", sha, () => new Response(null, {status:403, headers}), observer(fixture())));
  }
  assert.equal(opened, 0);
  await verify("after", sha, challenge, observer(fixture()));
  assert.equal(opened, 1);
  assert.equal(contexts, 14);
  assert.equal(new Set(visited).size, 12);
  assert.equal(visited[0], site + "/");
  assert(visited.includes(feed));
  const redirect = async (url, opts) => url === site + "/api/results"
    ? Response.redirect(site + "/wrong", 307) : fixture()(url, opts);
  await assert.rejects(verify("after", sha, challenge, observer(redirect)));
  for (const read of [challenge, fixture({commit:"b".repeat(40)}), fixture({login:true}), fixture({leak:"/actions"})]) {
    await assert.rejects(verify("after", sha, challenge, observer(read)));
  }
  await verify("after", sha, challenge, observer(fixture(), {starts:1}));
  for (const options of [{starts:3}, {wire:false}, {duplicate:true}, {missingOrigin:true},
    {credentials:{Cookie:"private"}}, {credentials:{Authorization:"private"}}]) {
    await assert.rejects(verify("after", sha, challenge, observer(fixture(), options)));
  }
  await assert.rejects(verify("after", sha, challenge, observer(fixture({cors:"*"}))));
  assert.equal(closed, opened);
});

// Exercise the real network and the locked browser in read-only PR checks.
// Only the initial challenge signal is synthetic.
test("hosted browser verifies the public ScummBench routes",
  {skip:process.env.SCUMMBENCH_PUBLIC_PROBES !== "true", timeout:150000}, async () => {
    await verify("before", sha, () => new Response(null,
      {status:403, headers:{"cf-mitigated":"challenge", "cf-ray":"test"}}));
  });

import {confirm, endpoint} from "./protected/independent.mjs";
import {render} from "./protected/render-observer.mjs";

test("independent receipt is fresh, complete and bound to the exact release and request", async () => {
  const env = {GITHUB_REPOSITORY:"tsilva/scummbench", GITHUB_REPOSITORY_ID:"1453828526",
    GITHUB_SHA:sha, GITHUB_RUN_ID:"42", GITHUB_RUN_ATTEMPT:"1", SCUMMBENCH_PHASE:"before",
    SCUMMBENCH_MANIFEST:"d".repeat(64), ACTIONS_ID_TOKEN_REQUEST_URL:"https://test.actions.githubusercontent.com/oidc",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN:"fixture"};
  const request = (changes, cache="no-store") => {
    let audience;
    return async (url, init) => {
      assert.equal(init.redirect,"error");
      if (url instanceof URL) {
        audience = url.searchParams.get("audience");
        return Response.json({value:"fake.test.token"});
      }
      assert.equal(url,audience);
      assert.equal(new URL(url).origin,endpoint);
      assert.equal(init.method,"POST");
      const nonce = url.split("/").at(-1);
      return Response.json({nonce,phase:"before",sha,run:"42",attempt:"1",manifest:env.SCUMMBENCH_MANIFEST,
        checkedAt:Date.now(),checks:11,...changes},{headers:{"cache-control":cache}});
    };
  };
  await confirm(env,request({}));
  for (const change of [{phase:"after"},{run:"1"},{attempt:"2"},{manifest:"b".repeat(64)},
    {sha:"f".repeat(40)},{nonce:"other"},{checks:10},{checkedAt:0},{checkedAt:Date.now()+120000}]) {
    await assert.rejects(confirm(env,request(change)));
  }
  await assert.rejects(confirm(env,request({},"public")));
  await assert.rejects(confirm({...env,GITHUB_REPOSITORY_ID:"2"},request({})));
});

test("rendered observer verifies the pinned identity and performs only the fixed public checks", async () => {
  const pin = "f".repeat(40);
  const workerSource = await render(pin);
  assert(!workerSource.includes("SITE_ASSETS") && !workerSource.includes("bucket"));
  const worker = await import("data:text/javascript;base64," +
    Buffer.from(workerSource+"\nexport {observeRelease};").toString("base64"));
  const keys = await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,
    publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},false,["sign","verify"]);
  const jwk = {...await crypto.subtle.exportKey("jwk",keys.publicKey), kid:"test"};
  const encode = v => Buffer.from(JSON.stringify(v)).toString("base64url");
  const url = endpoint+"/after/"+"d".repeat(64)+"/"+crypto.randomUUID();
  const now = Math.floor(Date.now()/1000);
  const issuer = "https://token.actions.githubusercontent.com";
  async function observe(changes={}, read=fixture()) {
    const claims = {iss:issuer, repository_id:"1453828526",repository_owner_id:"26742",
      aud:url,repository:"tsilva/scummbench",ref:"refs/heads/main",environment:"Production",
      runner_environment:"github-hosted",event_name:"workflow_run",
      workflow_ref:"tsilva/scummbench/.github/workflows/production-delivery.yml@refs/heads/main",
      sha, job_workflow_sha:pin,nbf:now,iat:now,exp:now+300,run_id:"42",run_attempt:"1",
      job_workflow_ref:"tsilva/.github/.github/workflows/broker-sentry.yml@"+pin,...changes};
    const data = encode({alg:"RS256",kid:"test"})+"."+encode(claims);
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5",keys.privateKey,Buffer.from(data));
    const req = new Request(url,{method:"POST",headers:{Authorization:"Bearer "+data+"."+
      Buffer.from(signature).toString("base64url")}});
    return worker.observeRelease(req,async (address,init)=>{
      if(address===issuer+"/.well-known/jwks") return Response.json({keys:[jwk]});
      assert(!init.headers.Authorization);
      assert(address.startsWith(site+"/") || address===feed);
      return read(address,{...init,credentials:"omit"});
    });
  }
  const response = await observe();
  assert.equal(response.status,200);
  assert.equal((await response.json()).checks,14);
  for (const change of [{aud:url+"other"},{repository_id:"1"},{ref:"refs/heads/other"},
    {job_workflow_sha:sha},{job_workflow_ref:"other"},{run_attempt:"2"},{environment:"Preview"},
    {event_name:"pull_request"},{workflow_ref:"different"}]) {
    assert.equal((await observe(change)).status,403);
  }
  for(const read of [fixture({login:true}),fixture({leak:"/actions"}),fixture({commit:"0".repeat(40)}),
    fixture({cors:"*"}),fixture({extra:{trajectory:[]}}),async()=>new Response(null,{status:403})]) {
    assert.equal((await observe({},read)).status,502);
  }
  assert.equal((await worker.default.fetch(new Request(url,{method:"POST"}))).status,401);
  assert.equal((await worker.default.fetch(new Request(url+"?target=other"))).status,404);
});
