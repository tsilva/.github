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
