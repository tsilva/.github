import {start} from "../../publish-r2-assets/observer.mjs";
import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";

const site = "https://scummbench.tsilva.eu";
const feed = "https://scummbench-results.tsilva.eu/results/current.json";
const id = "00000000-0000-4000-8000-000000000000";

export function fields(row, names) {
  const allowed = names.split(" ");
  assert(row && typeof row === "object" && !Array.isArray(row));
  assert(Object.keys(row).every(key => allowed.includes(key)), "Unexpected results field");
}

export function projection(data) {
  fields(data, "schema_version games diagnostics revision publication");
  assert.equal(data.schema_version, 1);
  assert(Array.isArray(data.games) && data.games.length);
  fields(data.diagnostics, "discovered plotted counts_only unavailable");
  if (data.publication) fields(data.publication, "mode generated_at");
  let count = 0;
  for (const game of data.games) {
    fields(game, "id label benchmarks");
    for (const benchmark of game.benchmarks) {
      fields(benchmark, "id label context isolated identity_sha256 contract runs");
      fields(benchmark.contract, "game_edition start track progress_revision action_revision " +
        "completion_revision toolset_revision runtime_revision mechanics_revision scummbench_revision");
      for (const run of benchmark.runs) {
        fields(run, "id label date finished_at actions outcome completion_verified completion_actions " +
          "recorded_outcome evidence_status agent_version agent_commit progress_percent missing_data " +
          "screenshot_status points category task_succeeded");
        assert(typeof run.id === "string" && Array.isArray(run.points));
        for (const point of run.points) {
          fields(point, "actions progress");
          assert(Number.isInteger(point.actions) && Number.isFinite(point.progress));
        }
        count++;
      }
    }
  }
  assert(count > 0 && data.diagnostics.plotted + data.diagnostics.counts_only === count, "Missing published records");
}

// Match the NESVibes document probe. Keep the first response paused until
// the context closes, before scripts run or the browser follows a redirect.
async function observe({browser, navigate}, url) {
  const context = await browser.createBrowserContext();
  let timer;
  try {
    const page = await context.newPage();
    await page.setCacheEnabled(false);
    await page.setBypassServiceWorker(true);
    if (url === feed) await page.setExtraHTTPHeaders({Origin:site});
    const cdp = await page.createCDPSession();
    await cdp.send("Network.enable");
    const {frameTree} = await cdp.send("Page.getFrameTree");
    const sent = new Map(), statuses = [];
    cdp.on("Network.requestWillBeSentExtraInfo", ({requestId, headers}) => {
      sent.set(requestId, new Headers(Object.entries(headers).filter(([name]) => !name.startsWith(":"))));
    });
    cdp.on("Network.responseReceivedExtraInfo", ({statusCode}) => {
      if (statusCode >= 200) statuses.push(statusCode);
    });

    const pending = Promise.withResolvers();
    timer = setTimeout(() => pending.reject(Error("Timed out checking " + url)), 25000);
    let starts = 0;
    cdp.on("Fetch.requestPaused", event => {
      const {request, requestId} = event;
      if (event.resourceType !== "Document" || event.frameId !== frameTree.frame.id ||
          request.method !== "GET" || request.url !== url || event.redirectedRequestId) {
        void cdp.send("Fetch.failRequest", {requestId, errorReason:"BlockedByClient"}).catch(pending.reject);
      } else if (event.responseStatusCode || event.responseErrorReason) {
        pending.resolve(event);
      } else if (++starts <= 2) {
        // Chromium can pause the initial GET twice before any response.
        void cdp.send("Fetch.continueRequest", {requestId, interceptResponse:true}).catch(pending.reject);
      } else pending.reject(Error("Unexpected document restart for " + url));
    });
    await cdp.send("Fetch.enable", {patterns:[{urlPattern:"*", requestStage:"Request"}]});
    const reply = await Promise.race([pending.promise, navigate(page, url).then(() => null)]);
    assert(reply?.responseStatusCode, "Missing browser response for " + url);
    const status = reply.responseStatusCode;
    assert.deepEqual(statuses, [status], "Expected one network response for " + url);
    const sentHeaders = sent.get(reply.networkId);
    assert(sentHeaders && !sentHeaders.has("cookie") && !sentHeaders.has("authorization"),
      "Expected an anonymous network request for " + url);
    if (url === feed) assert.equal(sentHeaders.get("origin"), site, "Missing results origin");
    const headers = reply.responseHeaders.map(({name, value}) => [name, value]);
    if (status !== 200) return new Response(null, {status, headers});
    const {body, base64Encoded} = await cdp.send("Fetch.getResponseBody", {requestId:reply.requestId});
    return new Response(Buffer.from(body, base64Encoded ? "base64" : "utf8"), {status, headers});
  } finally {
    clearTimeout(timer);
    await context.close();
  }
}

class EdgeChallenge extends Error {}

export async function verify(phase, sha, request = fetch, open = start) {
  let runtime;
  try {
    await check(phase, sha, request, async url => {
      runtime ??= await open();
      return observe(runtime, url);
    });
  } finally { await runtime?.close(); }
}

export async function check(phase, sha, request, independent) {
  assert(["before", "after"].includes(phase));
  assert.match(sha, /^[a-f0-9]{40}$/);
  async function get(url, status) {
    let response = await request(url, {redirect:"manual", credentials:"omit",
      headers:{Origin:site}, signal:AbortSignal.timeout(15000)});
    if (response.status === 403 && response.headers.get("cf-mitigated") === "challenge" &&
        response.headers.has("cf-ray")) {
      console.log("Checking challenged URL in the isolated browser:", url);
      await response.body?.cancel();
      response = await independent(url);
      if (response.status === 403 && response.headers.get("cf-mitigated") === "challenge" &&
          response.headers.has("cf-ray")) {
        console.log("The browser also received a challenge for", url);
        throw new EdgeChallenge();
      }
    }
    assert.equal(response.status, status, "Unexpected response for " + url);
    assert(!response.headers.has("cf-mitigated"));
    return response;
  }
  const page = await get(site + "/", 200);
  assert.match(page.headers.get("content-type"), /^text\/html\b/i);
  const cached = page.headers.get("x-scummbench-cache");
  if (!cached) assert(!/^(HIT|STALE|UPDATING|REVALIDATED)$/i.test(page.headers.get("cf-cache-status")));
  const html = await page.text();
  assert(html.includes('id="results"') &&
    /src="https:\/\/assets-scummbench\.tsilva\.eu\/site-assets\/bundle\/[a-f0-9]{64}\/app\.js"/.test(html));
  assert(!/spectator\.js|\/api\/live\//.test(html));
  const info = await get(site + "/build-info.json", 200);
  assert(!/^(HIT|STALE|UPDATING|REVALIDATED)$/i.test(info.headers.get("cf-cache-status")));
  const build = await info.json();
  assert.match(build.commit, /^[a-f0-9]{40}$/);
  const stamp = '<meta name="release" content="' + build.commit + '">';
  if (cached || phase === "after") {
    assert(cached === "HIT" || cached === "MISS");
    assert(html.includes(stamp), "Stale homepage");
    assert.match(page.headers.get("cache-control"), /max-age=0, must-revalidate/);
  }
  if (phase === "after") {
    assert.equal(build.commit, sha, "Stale public deployment");
    const again = await get(site + "/", 200);
    assert.equal(again.headers.get("x-scummbench-cache"), "HIT");
    const base = html.match(/src="(https:\/\/assets-scummbench\.tsilva\.eu\/site-assets\/bundle\/[a-f0-9]{64}\/)app\.js"/)[1];
    const hit = await again.text();
    assert(hit.includes(stamp) && hit.includes('src="' + base + 'app.js"'), "Stale cache hit");
    for (const warm of [false, true]) {
      const response = await get(site + "/replays.html", 200);
      const state = response.headers.get("x-scummbench-cache");
      assert(state === "HIT" || (!warm && state === "MISS"), "Replay cache did not warm");
      assert.equal(response.headers.get("x-scummbench-page"), "public-replays-v1");
      assert.match(response.headers.get("content-type"), /^text\/html\b/i);
      assert.equal(response.headers.get("cache-control"), "public, max-age=0, must-revalidate");
      const replay = await response.text();
      assert(replay.includes(stamp) && replay.includes('src="' + base + 'replays.js"'), "Stale replay entry");
    }
  }
  const redirect = await get(site + "/api/results", 307);
  assert.equal(redirect.headers.get("location"), feed);
  await redirect.body?.cancel();
  const published = await get(feed, 200);
  assert.equal(published.headers.get("access-control-allow-origin"), site);
  projection(await published.json());
  projection(await (await get(site + "/results.json", 200)).json());
  for (const path of ["/spectator.js", "/spectator.css", "/api/live", "/api/live/" + id + "/frame",
    "/api/live/" + id + "/actions", "/runs/interactive/" + id + "/run.json"]) {
    const response = await get(site + path, 404);
    await response.body?.cancel();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await verify(process.argv[2], process.argv[3]);
    console.log("Verified public ScummBench results and unavailable local routes");
  } catch (error) {
    if (!(error instanceof EdgeChallenge)) throw error;
    console.log("Both public observations were challenged. Independent verification required.");
    process.exitCode = 42;
  }
}
