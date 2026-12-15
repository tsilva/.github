import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export function canonical(value) {
  const page = new URL(value);
  assert(page.protocol === "https:" && !page.username && !page.password &&
    !page.search && !page.hash && page.href === value, "Require a canonical public HTTPS URL");
  return page;
}

function validateAsset(asset, expected, deployment) {
  const url = new URL(asset);
  assert(url.href === asset && asset.startsWith(expected) &&
    /\.(js|css)$/.test(url.pathname) && url.search === "?dpl=" + deployment && !url.hash,
  "Unexpected Next asset origin, path or release");
  return url;
}

export function verify({ page, deployment, prefix, html, assets, responses }) {
  assert.match(deployment, /^gha-[1-9]\d*-[1-9]\d*$/);
  const root = html.match(/<html\b[^>]*>/i)?.[0];
  assert.equal(root?.match(/\bdata-dpl-id="([^"]+)"/)?.[1], deployment, "Stale or missing HTML release");
  const expected = (prefix || canonical(page).origin) + "/_next/static/";
  const types = new Set();
  for (const asset of new Set(assets)) {
    const url = validateAsset(asset, expected, deployment);
    const result = responses.get(asset);
    assert.equal(result?.status, 200, "Missing or unsuccessful Next asset response");
    if (url.pathname.endsWith(".js")) {
      assert.match(result.mime, /^(application|text)\/(java|ecma)script\b/i);
      types.add("js");
    } else {
      assert(url.pathname.endsWith(".css"));
      assert.match(result.mime, /^text\/css\b/i);
      types.add("css");
    }
  }
  assert.equal(types.size, 2, "Expected both Next scripts and stylesheets");
}

export function navigationConfig(desktop, fast = false) {
  // Select just the network gatherers. navigationGather does not execute
  // audits. Do not enable gatherMode, which persists raw browser artifacts.
  return { ...desktop, settings: {
    ...desktop.settings,
    // Retain the load and paint gates and their full timeouts. Shorten only
    // the quiet window for the release probe, never the scored daily audit.
    ...(fast && { pauseAfterFcpMs: 350, pauseAfterLoadMs: 350,
      networkQuietThresholdMs: 350, cpuQuietThresholdMs: 350 }),
    onlyAudits: ["network-requests"],
    disableFullPageScreenshot: true,
    blockedUrlPatterns: [
      "https://www.googletagmanager.com/gtag/js*", "https://www.googletagmanager.com/gtm.js*",
      "https://*.google-analytics.com/*", "https://analytics.google.com/g/collect*",
      "https://stats.g.doubleclick.net/g/collect*",
    ],
  } };
}

function nextAsset(href) {
  const path = new URL(href).pathname;
  return path.includes("/_next/static/") && /\.(js|css)$/.test(path);
}

export async function checkResponses({ page, deployment, prefix, html, references, log, read }) {
  const assets = new Set(references);
  const responses = new Map();
  const requests = new Map();
  const finished = new Set();
  for (const { method, params } of log) {
    const id = params.requestId;
    if (method === "Network.requestWillBeSent" && nextAsset(params.request.url)) {
      assets.add(params.request.url);
      requests.set(id, params.request.url);
    }
    if (method === "Network.loadingFailed" && requests.has(id)) {
      throw new Error("Next asset request failed");
    }
    if (method === "Network.loadingFinished") finished.add(id);
    if (method !== "Network.responseReceived" || !nextAsset(params.response.url)) continue;
    const { url, status, mimeType } = params.response;
    assert.equal(status, 200, "Unsuccessful Next asset response");
    assets.add(url);
    responses.set(url, { status, mime: mimeType, id });
  }
  const expected = (prefix || canonical(page).origin) + "/_next/static/";
  for (const asset of assets) validateAsset(asset, expected, deployment);
  // A DOM reference can be conditional or arrive after collection stopped.
  // Never replace a known failure with a successful second request.
  const missing = [...assets].filter(asset => !finished.has(responses.get(asset)?.id));
  assert(missing.length <= 32, "Too many unobserved assets");
  for (const asset of missing) {
    const file = new URL(asset).pathname.split("/").pop();
    console.log("Checking unobserved Next file", file);
    responses.set(asset, await read(asset));
  }
  verify({ page, deployment, prefix, html, assets, responses });
  return assets.size;
}

export async function probe(page, url, prefix, deployment, collect, config) {
  let mainResponse;
  page.on("response", response => {
    if (response.request().resourceType() === "document" && response.frame() === page.mainFrame()) {
      mainResponse = response;
    }
  });
  const start = performance.now();
  const { artifacts } = await collect(page, url.href, { config, flags: { logLevel: "error", channel: "cli" } });
  const collected = performance.now();
  assert.equal(mainResponse?.status(), 200, "Expected an available public page");
  assert.equal(mainResponse.url(), url.href, "Unexpected redirect");
  assert.equal(page.url(), url.href, "Unexpected navigation");
  const html = await mainResponse.text();
  const references = await page.evaluate(() => Array.from(
    document.querySelectorAll('script[src],link[rel="stylesheet"][href]'), el => el.src || el.href
  ).filter(href => new URL(href).pathname.includes("/_next/static/")));
  const extracted = performance.now();
  const count = await checkResponses({
    page: url.href, deployment, prefix, html, references, log: artifacts.DevtoolsLog,
    read: asset => page.evaluate(async href => {
      const response = await fetch(href, { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10000) });
      const bytes = await response.arrayBuffer();
      return { status: bytes.byteLength ? response.status : 0, mime: response.headers.get("content-type") ?? "" };
    }, asset),
  });
  console.log("Page timing", url.pathname, "navigation + network log ms", Math.round(collected - start),
    "HTML + references ms", Math.round(extracted - collected), "asset verification ms", Math.round(performance.now() - extracted));
  console.log("Verified", url.href, deployment, count, "Next assets. Edge", mainResponse.headers()["cf-cache-status"]);
}

export async function confirmedVersion(value, runId, runAttempt) {
  const deployment = await value;
  assert.match(deployment, /^gha-[1-9]\d*-[1-9]\d*$/);
  const [, run, attempt] = deployment.split("-");
  assert(run === runId && Number(attempt) <= Number(runAttempt), "Wrong promotion");
  return deployment;
}

async function fromGate() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input.trim();
}

async function main() {
  const { GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, PAGES, ASSET_PREFIX, EXPECTED } = process.env;
  const pages = PAGES.trim().split(/\r?\n/).map(canonical);
  if (ASSET_PREFIX) canonical(ASSET_PREFIX);
  const fast = process.argv[2] === "--wait";
  const version = () => confirmedVersion(fast ? fromGate() : EXPECTED, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT);
  await checkPages(pages, ASSET_PREFIX, fast ? version : await version(), fast);
}

export async function eachPage(pages, fast, visit) {
  // Always drain both contexts before browser shutdown, including on failure.
  const width = fast ? 2 : 1;
  for (let i = 0; i < pages.length; i += width) {
    const results = await Promise.allSettled(pages.slice(i, i + width).map(url => visit(url)));
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
  }
}

export async function checkPages(pages, prefix, version, fast = false) {
  const start = performance.now();
  const local = createRequire(resolve("package.json"));
  const locked = createRequire(local.resolve("lighthouse"));
  const load = (resolver, name) => import(pathToFileURL(resolver.resolve(name)).href);
  const [{ launch }, { connect }, { navigationGather }, { default: desktop }] = await Promise.all([
    load(locked, "chrome-launcher"), load(locked, "puppeteer-core"),
    load(local, "lighthouse/core/gather/navigation-runner.js"), load(local, "lighthouse/core/config/desktop-config.js"),
  ]);
  const loaded = performance.now();
  const instance = await launch({ chromeFlags: ["--headless", "--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    const browser = await connect({ browserURL: "http://127.0.0.1:" + instance.port, defaultViewport: null });
    const ready = performance.now();
    console.log("Verifier imports ms", Math.round(loaded - start), "browser startup ms", Math.round(ready - loaded));
    const deployment = typeof version === "function" ? await version() : version;
    console.log("Verifier ready", deployment, "wait after startup ms", Math.round(performance.now() - ready));
    await eachPage(pages, fast, async url => {
      for (let attempt = 1; ; attempt++) {
        const context = fast ? await browser.createBrowserContext() : browser.defaultBrowserContext();
        let page;
        try {
          page = await context.newPage();
          await probe(page, url, prefix, deployment, navigationGather, navigationConfig(desktop, fast));
          return;
        } catch (error) {
          if (attempt === 3) throw error;
          console.warn("Retrying canonical page after propagation", url.href, error.message);
        } finally {
          if (fast) await context.close();
          else await page?.close();
        }
        await sleep(2000 * attempt);
      }
    });
  } finally {
    await instance.kill();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
