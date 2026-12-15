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

export function verify({ page, deployment, prefix, html, assets, responses }) {
  assert.match(deployment, /^gha-[1-9]\d*-[1-9]\d*$/);
  const root = html.match(/<html\b[^>]*>/i)?.[0];
  assert.equal(root?.match(/\bdata-dpl-id="([^"]+)"/)?.[1], deployment, "Stale or missing HTML release");
  const expected = (prefix || canonical(page).origin) + "/_next/static/";
  const types = new Set();
  for (const asset of new Set(assets)) {
    const url = new URL(asset);
    assert(asset.startsWith(expected) && url.search === "?dpl=" + deployment && !url.hash,
      "Unexpected Next asset origin, path or release");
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

async function probe(browser, url, prefix, deployment) {
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    const responses = new Map();
    const requested = new Set();
    await page.setCacheEnabled(false);
    await page.setRequestInterception(true);
    page.on("request", request => {
      const target = new URL(request.url());
      const type = request.resourceType();
      if (target.pathname.includes("/_next/static/") && /\.(js|css)$/.test(target.pathname)) {
        requested.add(target.href);
      }
      // Avoid loading the entire gallery or sending third-party analytics.
      if (["image", "media", "font"].includes(type) ||
          ![url.origin, prefix && new URL(prefix).origin].includes(target.origin)) {
        void request.abort();
      } else {
        void request.continue();
      }
    });
    page.on("response", response => responses.set(response.url(), {
      status: response.status(), mime: response.headers()["content-type"] ?? "",
    }));
    const response = await page.goto(url.href, { waitUntil: "load", timeout: 25000 });
    assert.equal(response?.status(), 200, "Expected an available public page");
    assert.equal(response.url(), url.href, "Unexpected redirect");
    await page.waitForNetworkIdle({ idleTime: 500, timeout: 10000 });
    const html = await response.text();
    const references = await page.evaluate(() => Array.from(
      document.querySelectorAll('script[src],link[rel="stylesheet"][href]'), el => el.src || el.href
    ).filter(href => new URL(href).pathname.includes("/_next/static/")));
    verify({ page: url.href, prefix, deployment, html, assets: [...references, ...requested], responses });
    console.log("Verified", url.href, deployment, requested.size, "Next assets. Edge", response.headers()["cf-cache-status"]);
  } finally {
    await context.close();
  }
}

async function main() {
  const { GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, PAGES, ASSET_PREFIX } = process.env;
  const pages = PAGES.trim().split(/\r?\n/).map(canonical);
  if (ASSET_PREFIX) canonical(ASSET_PREFIX);
  const deployment = process.env.EXPECTED;
  assert.match(deployment, /^gha-[1-9]\d*-[1-9]\d*$/);
  const [, run, attempt] = deployment.split("-");
  assert(run === GITHUB_RUN_ID && Number(attempt) <= Number(GITHUB_RUN_ATTEMPT), "Wrong promotion");
  // Reuse the hosted CI browser and the caller's frozen Lighthouse dependencies.
  const local = createRequire(resolve("package.json"));
  const locked = createRequire(local.resolve("lighthouse"));
  const { launch } = await import(pathToFileURL(locked.resolve("chrome-launcher")).href);
  const { connect } = await import(pathToFileURL(locked.resolve("puppeteer-core")).href);
  const instance = await launch({ chromeFlags: ["--headless", "--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    const browser = await connect({ browserURL: "http://127.0.0.1:" + instance.port });
    for (const url of pages) {
      for (let attempt = 1; ; attempt++) {
        try {
          await probe(browser, url, ASSET_PREFIX, deployment);
          break;
        } catch (error) {
          if (attempt === 3) throw error;
          console.warn("Retrying canonical page after propagation", url.href, error.message);
          await sleep(2000 * attempt);
        }
      }
    }
  } finally {
    await instance.kill();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
