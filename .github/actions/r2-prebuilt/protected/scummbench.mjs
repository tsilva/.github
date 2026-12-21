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

// Navigate to the actual document, as in the public page audit. An in-page
// fetch from a synthetic document is a different request at the edge.
// Use a fresh, anonymous context for each fixed URL. Do not execute site
// scripts, load subresources or follow the API redirect to inspect its target.
async function observe({browser}, url) {
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    await page.setCacheEnabled(false);
    await page.setJavaScriptEnabled(false);
    if (url === feed) await page.setExtraHTTPHeaders({Origin:site});
    await page.setRequestInterception(true);
    let first, reply;
    page.on("request", request => {
      if (!first && request.method() === "GET" && request.url() === url &&
          request.isNavigationRequest() && request.frame() === page.mainFrame() &&
          !request.redirectChain().length) {
        first = request;
        return void request.continue();
      }
      void request.abort();
    });
    page.on("response", response => {
      if (first && response.request() === first && response.url() === url &&
          response.statusText() !== "Internal Redirect") reply = response;
    });
    try {
      await page.goto(url, {waitUntil:"domcontentloaded", timeout:15000});
    } catch (error) {
      // Aborting a redirect also rejects goto. Only the original 307 can
      // satisfy the redirect check, including the exact Location below.
      if (url !== site + "/api/results" || reply?.status() !== 307) throw error;
    }
    assert(reply && !reply.fromCache() && !reply.fromServiceWorker(), "Missing browser response for " + url);
    const body = reply.status() === 200 ? await reply.text() : null;
    return new Response(body, {status:reply.status(), headers:reply.headers()});
  } finally { await context.close(); }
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
  assert(!/^(HIT|STALE|UPDATING|REVALIDATED)$/i.test(page.headers.get("cf-cache-status")));
  const html = await page.text();
  assert(html.includes('id="results"') &&
    /src="https:\/\/assets-scummbench\.tsilva\.eu\/site-assets\/bundle\/[a-f0-9]{64}\/app\.js"/.test(html));
  assert(!/spectator\.js|\/api\/live\//.test(html));
  const build = await (await get(site + "/build-info.json", 200)).json();
  assert.match(build.commit, /^[a-f0-9]{40}$/);
  if (phase === "after") assert.equal(build.commit, sha, "Stale public deployment");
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
