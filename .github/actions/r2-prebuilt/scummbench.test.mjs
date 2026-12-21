import assert from "node:assert/strict";
import test from "node:test";
import {verify} from "./protected/scummbench.mjs";

const sha = "a".repeat(40);
const site = "https://scummbench.tsilva.eu";
const feed = "https://scummbench-results.tsilva.eu/results/current.json";
function fixture({commit = sha, leak, login, extra, cors = site} = {}) {
  const run = {id:"test", points:[{actions:2, progress:3}], ...extra};
  const data = {schema_version:1, diagnostics:{plotted:1, counts_only:0},
    games:[{benchmarks:[{contract:{}, runs:[run]}]}]};
  return async (url, options) => {
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "manual");
    if (url === site + "/") return new Response('<div id="results"></div><script src="' +
      'https://assets-scummbench.tsilva.eu/site-assets/bundle/' + "a".repeat(64) + '/app.js"></script>',
      {status:login ? 302 : 200, headers:{"content-type":"text/html"}});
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
  function observer(read, cached = false) {
    return async () => {
      opened++;
      return {
        close:async () => { closed++; },
        navigate:async (page, url) => { page.url = () => url; },
        browser:{createBrowserContext:async () => ({
          close:async () => { contexts++; },
          newPage:async () => ({
            setCacheEnabled:async enabled => assert.equal(enabled, false),
            setRequestInterception:async enabled => assert.equal(enabled, true),
            on(event, handler) { this[event] = handler; },
            async evaluate(_, url) {
              const result = await read(url, {redirect:"manual", credentials:"omit"});
              this.response({url:() => url, statusText:() => "", fromCache:() => cached,
                fromServiceWorker:() => false, status:() => result.status, headers:() => result.headers});
              return result.status === 200 ? result.text() : null;
            },
          }),
        })},
      };
    };
  }
  for (const headers of [{}, {"cf-ray":"test"}, {"cf-mitigated":"challenge"}]) {
    await assert.rejects(verify("after", sha, () => new Response(null, {status:403, headers}), observer(fixture())));
  }
  assert.equal(opened, 0);
  await verify("after", sha, challenge, observer(fixture()));
  assert.equal(opened, 1);
  assert(contexts > 5);
  for (const read of [challenge, fixture({commit:"b".repeat(40)}), fixture({login:true}), fixture({leak:"/actions"})]) {
    await assert.rejects(verify("after", sha, challenge, observer(read)));
  }
  await assert.rejects(verify("after", sha, challenge, observer(fixture(), true)));
  assert.equal(closed, opened);
});
