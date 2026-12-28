import { get as httpsGet } from "node:https";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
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

const playDocuments = new Set([
  "https://dontflinch.tsilva.eu/play/",
  "https://dontflinch.tsilva.eu/play/index.html",
]);
const playLimit = 16 * 1024 * 1024;

export async function prepareDocument(page, href) {
  if (!playDocuments.has(href)) return;
  // Response.text() reads from Puppeteer's own CDP session. A second
  // session would leave that session's per-resource limit unchanged.
  await page._client().send("Network.enable", {
    // The inspector may store a decoded string using two bytes per character.
    maxResourceBufferSize: 2 * playLimit,
    maxTotalBufferSize: 3 * playLimit,
  });
}

export async function readDocument(response) {
  const html = await response.text();
  if (playDocuments.has(response.url())) {
    assert(Buffer.byteLength(html) <= playLimit, "Oversized play document");
  }
  return html;
}

export async function probe(page, url, prefix, deployment, collect, config) {
  await prepareDocument(page, url.href);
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
  const html = await readDocument(mainResponse);
  if (process.env.FRAMEWORK === "onlyfans") {
    assert.equal(url.href,"https://onlyfans.tsilva.eu/");
    assert.equal(prefix,"https://assets-onlyfans.tsilva.eu");
    assert.equal(html.match(/<html\b[^>]*\bdata-dpl-id="([^"]+)"/i)?.[1],deployment);
    const graph=html.match(/<script[^>]+src="([^"]+\/site-assets\/bundle\/[a-f0-9]{64}\/)play\.js"/)?.[1];
    assert(graph && graph.startsWith(prefix+"/site-assets/bundle/"));
    for(const name of ["art/of.png","art/share.png","art/title-750.webp","art/title-1125.webp","art/sky-portrait.webp"])
      assert(html.includes(graph+name),"Missing versioned "+name);
    for(const name of ["play.js","crowd.css"]){
      assert(artifacts.DevtoolsLog.some(({method,params})=>method==="Network.responseReceived" &&
        params.response.url===graph+name && params.response.status===200 &&
        !params.response.fromDiskCache && !params.response.fromServiceWorker),"Missing live "+name);
    }
    return;
  }
  if (process.env.FRAMEWORK === "dontflinch") {
    assert.equal(url.origin,"https://dontflinch.tsilva.eu");
    assert.equal(prefix,"https://assets-dontflinch.tsilva.eu");
    assert.equal(html.match(/<html\b[^>]*\bdata-dpl-id="([^"]+)"/i)?.[1],deployment);
    assert(mainResponse.headers().link?.includes("<"+prefix+">; rel=preconnect; crossorigin"));
    if (url.pathname === "/") {
      const images = new Set([...html.matchAll(/https:\/\/assets-dontflinch\.tsilva\.eu\/site-assets\/([a-f0-9]{64})\/([\w.-]+\.(?:png|ico|webp))\?v=\1"/g)].map(m=>m[2]));
      assert.deepEqual(images,new Set(["favicon.ico","logo.png","apple-touch-icon.png","tarantula.webp","icon-1024.png","og-image-1200x630.png"]));
    }
    return;
  }
  if (["vite","static"].includes(process.env.FRAMEWORK)) {
    const {manifest, refs} = await page.evaluate(() => ({
      manifest: document.querySelector('meta[name="release-manifest"]')?.content,
      refs: [...document.querySelectorAll('script[src],link[rel="stylesheet"][href]')].map(e => e.src || e.href),
    }));
    if(url.origin==="https://embeddingviz.tsilva.eu"){
      assert(mainResponse.headers().link?.includes("<https://assets-embeddingviz.tsilva.eu>; rel=preconnect; crossorigin"));
      assert(html.includes('id="root"'));
    }
    if(url.origin==="https://modelviz.tsilva.eu"){
      assert(mainResponse.headers().link?.includes("<https://assets-modelviz.tsilva.eu>; rel=preconnect; crossorigin"));
      assert(html.includes('id="default-model-graph"'));
    }
    await verifyVite({origin:url.origin, html, deployment, manifest, refs, prefix, log:artifacts.DevtoolsLog, read: href =>
      url.origin==="https://embeddingviz.tsilva.eu" ? readViteManifest("embeddingviz","EmbeddingViz",href,releaseRequest,()=>isolatedManifest(page.browser(),href,url.origin)) :
      url.origin==="https://modelviz.tsilva.eu" ? readModelVizManifest(href,releaseRequest,()=>isolatedManifest(page.browser(),href)) :
      url.origin==="https://riftburn.tsilva.eu" ? readRiftburnManifest(href) :
      url.origin==="https://demolab.tsilva.eu" ? readGalleryManifest(href) :
      process.env.YOMIRU_DAILY_VERSION===deployment ? import("../vite-evidence.mjs").then(m=>m.readDailyManifest(href,deployment)) :
      page.evaluate(async url => {
        const res = await fetch(url,{credentials:"omit",redirect:"error",signal:AbortSignal.timeout(10000)});
        if (!res.ok) throw Error("Unavailable release manifest");
        return res.text();
      },href)});
    console.log("Verified",url.href,deployment,"Vite navigation and assets ms",Math.round(performance.now()-start));
    return;
  }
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

export function assetPrefix(value, framework) {
  if (!value) return "";
  if (!["vite","static"].includes(framework)) return canonical(value).href;
  const { origin, protocol } = new URL(value);
  assert(protocol === "https:" && (value === origin || value === origin + "/"),
    "Require a canonical HTTPS origin for Vite assets");
  return origin;
}

async function main() {
  const { GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, PAGES, ASSET_PREFIX, EXPECTED } = process.env;
  const pages = PAGES.trim().split(/\r?\n/).map(canonical);
  const prefix = assetPrefix(ASSET_PREFIX, process.env.FRAMEWORK);
  const fast = process.argv[2] === "--wait";
  const version = () => confirmedVersion(fast ? fromGate() : EXPECTED, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT);
  await checkPages(pages, prefix, fast ? version : await version(), fast || process.env.SHARED_BROWSER === "true");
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

function dependencies() {
  const local = createRequire(process.env.FRAMEWORK === "vite" || process.env.SHARED_BROWSER === "true" ? new URL("../browser/package.json",import.meta.url) : resolve("package.json"));
  const locked = createRequire(local.resolve("lighthouse"));
  const load = (resolver, name) => import(pathToFileURL(resolver.resolve(name)).href);
  return { local, locked, load };
}

async function visit(browserURL, urls, prefix, deployment, fast) {
  const { local, locked, load } = dependencies();
  const [{ connect }, { navigationGather }, { default: desktop }] = await Promise.all([
    load(locked, "puppeteer-core"), load(local, "lighthouse/core/gather/navigation-runner.js"),
    load(local, "lighthouse/core/config/desktop-config.js"),
  ]);
  const browser = await connect({ browserURL, defaultViewport: null });
  try {
    for (const href of urls) {
      const url = canonical(href);
      for (let attempt = 1; ; attempt++) {
        const context = fast ? await browser.createBrowserContext() : browser.defaultBrowserContext();
        let page;
        try {
          page = await context.newPage();
          await probe(page, url, prefix, deployment, navigationGather, navigationConfig(desktop, fast));
          break;
        } catch (error) {
          if (attempt === 3) throw error;
          console.warn("Retrying canonical page after propagation", url.href, error.message);
        } finally {
          if (fast) await context.close();
          else await page?.close();
        }
        await sleep(2000 * attempt);
      }
    }
  } finally {
    await browser.disconnect();
  }
}

// Lighthouse clears performance marks process-wide within a JS isolate.
// Give each concurrent collector its own runtime and browser context.
function isolatedVisit(browserURL, href, prefix, deployment) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { browserURL, href, prefix, deployment }, execArgv: [],
    });
    let verified = false;
    worker.once("message", result => { verified = result.href === href && result.deployment === deployment; });
    worker.once("error", reject);
    worker.once("exit", code => code === 0 && verified ? resolve() : reject(Error("Page verification incomplete")));
  });
}

export async function checkPages(pages, prefix, version, fast = false) {
  const start = performance.now();
  const { locked, load } = dependencies();
  const { launch } = await load(locked, "chrome-launcher");
  const chromePath = fast && existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined;
  const instance = await launch({ chromePath, chromeFlags: ["--headless", "--no-sandbox", "--disable-dev-shm-usage"] });
  try {
    const browserURL = "http://127.0.0.1:" + instance.port;
    const ready = performance.now();
    console.log("Verifier browser startup ms", Math.round(ready - start));
    const deployment = typeof version === "function" ? await version() : version;
    console.log("Verifier ready", deployment, "wait after startup ms", Math.round(performance.now() - ready));
    if (fast) {
      await eachPage(pages, true, url => isolatedVisit(browserURL, url.href, prefix, deployment));
    } else {
      await visit(browserURL, pages.map(url => url.href), prefix, deployment, false);
    }
  } finally {
    await instance.kill();
  }
}

if (!isMainThread && workerData?.href) {
  const { browserURL, href, prefix, deployment } = workerData;
  await visit(browserURL, [href], prefix, deployment, true);
  parentPort.postMessage({ href, deployment });
} else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

// Cloudflare loads JS detection in an iframe. Only its reserved path on the
// canonical host is independent of the Vite graph. Never exempt application
// scripts on that host or CDN resources with a similar name.
function cloudflareDetection(url, origin) {
  return url.origin === origin &&
    url.pathname.startsWith("/cdn-cgi/challenge-platform/") && url.pathname.endsWith(".js");
}

// Use the same identified, bounded HTTPS GET as Riftburn's production
// verifier. Never follow redirects or pass credentials to the public CDN.
async function releaseRequest(href, options) {
  const reply = await new Promise((resolve, reject) => {
    httpsGet(href, options, resolve).once("error", reject);
  });
  const chunks = [];
  let length = 0;
  for await (const chunk of reply) {
    length += chunk.length;
    assert(length <= 1048576, "Oversized public manifest");
    chunks.push(chunk);
  }
  assert(reply.complete, "Incomplete public manifest");
  return {status:reply.statusCode, headers:new Headers(reply.headers),
    arrayBuffer:async()=>Buffer.concat(chunks)};
}

// As in the asset publisher, a confirmed edge challenge can be checked in
// a separate anonymous browser context. Serve only a fixed empty HTML page
// and allow exactly one GET to the already validated manifest, with no redirects.
async function isolatedManifest(browser,href,origin="https://modelviz.tsilva.eu") {
  const context=await browser.createBrowserContext();
  try {
    const page=await context.newPage();
    const fixture=origin+"/__release_check__";
    let reply,requested=false;
    await page.setCacheEnabled(false);
    await page.setRequestInterception(true);
    page.on("request",r=>{
      if(!r.redirectChain().length && r.method()==="GET"){
        if(r.url()===fixture)return void r.respond({status:200,contentType:"text/html",body:"<title>Asset check</title>"});
        if(r.url()===href && !requested){
          requested=true;
          return void r.continue();
        }
      }
      void r.abort();
    });
    page.on("response",r=>{if(r.url()===href)reply=r});
    await page.goto(fixture,{timeout:10000,waitUntil:"domcontentloaded"});
    const body=await page.evaluate(async url=>{
      const response=await fetch(url,{credentials:"omit",redirect:"error",signal:AbortSignal.timeout(12000)});
      if(response.status!==200 || response.url!==url)throw Error("Unavailable public manifest");
      const reader=response.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
      let size=0,text="";
      for(;;){
        const {done,value}=await reader.read();
        if(done)return text+decoder.decode();
        size+=value.length;
        if(size>1048576)throw Error("Oversized public manifest");
        text+=decoder.decode(value,{stream:true});
      }
    },href);
    assert(reply && !reply.fromCache() && !reply.fromServiceWorker());
    return new Response(body,{status:reply.status(),headers:reply.headers()});
  } finally {await context.close()}
}

export function readModelVizManifest(href,request=releaseRequest,observer) {
  return readViteManifest("modelviz","ModelViz",href,request,observer);
}

function readViteManifest(site,label,href,request,observer) {
  return publicManifest(site,label,href,async (url,options)=>{
    const res=await request(url,options);
    if(observer && res.status===403 && res.headers.get("cf-mitigated")==="challenge")return observer();
    return res;
  });
}

export function readRiftburnManifest(href,request=releaseRequest) {
  return publicManifest("riftburn", "Riftburn", href, request);
}

export function readGalleryManifest(href,request=releaseRequest) {
  return publicManifest("demolab", "DemoLab", href, request);
}

async function publicManifest(site, label, href, request) {
  const digest=new URL(href).searchParams.get("v");
  assert.match(digest,/^[0-9a-f]{64}$/);
  assert.equal(href,"https://assets-"+site+".tsilva.eu/site-assets/"+digest+"/publication.json?v="+digest);
  const origin="https://"+site+".tsilva.eu";
  const response=await request(href,{
    headers:{Origin:origin, "User-Agent":label+"-Release-Verification/1.0 (+https://github.com/tsilva/"+site+")"},
    signal:AbortSignal.timeout(12000), redirect:"error"
  });
  assert.equal(response.status,200,label+" manifest HTTP "+response.status);
  assert.equal(response.headers.get("access-control-allow-origin"),origin);
  assert(!response.headers.has("set-cookie"));
  assert(!response.headers.has("cf-mitigated"));
  const bytes=Buffer.from(await response.arrayBuffer());
  assert.equal(createHash("sha256").update(bytes).digest("hex"),digest);
  return bytes.toString("utf8");
}

export async function verifyVite({origin="https://yomiru.tsilva.eu",html,deployment,manifest,refs,prefix,log,read}) {
  const gallery=origin==="https://demolab.tsilva.eu";
  const embeddingviz=origin==="https://embeddingviz.tsilva.eu";
  const modelviz=origin==="https://modelviz.tsilva.eu";
  if(embeddingviz)assert.equal(prefix,"https://assets-embeddingviz.tsilva.eu");
  else if(modelviz)assert.equal(prefix,"https://assets-modelviz.tsilva.eu");
  else if(gallery)assert.equal(prefix,"https://assets-demolab.tsilva.eu");
  else if(origin==="https://riftburn.tsilva.eu")assert.equal(prefix,"https://assets-riftburn.tsilva.eu");
  else assert.equal(origin,"https://yomiru.tsilva.eu");
  assert.equal(html.match(/<html\b[^>]*\bdata-dpl-id="([^"]+)"/i)?.[1],deployment,"Wrong HTML release");
  const files = new Set();
  const inlineStyle=modelviz && html.match(/<style>([\s\S]+?)<\/style>/)?.[1];
  const inlineDigest=inlineStyle && createHash("sha256").update(inlineStyle).digest("hex");
  let inlineCSS=false;
  if (prefix) {
    const digest = new URL(manifest).searchParams.get("v");
    assert.match(digest,/^[0-9a-f]{64}$/);
    assert.equal(manifest,prefix + "/site-assets/" + digest + "/publication.json?v=" + digest);
    assert(html.includes('content="' + manifest + '"'));
    const bytes = await read(manifest);
    assert.equal(createHash("sha256").update(bytes).digest("hex"),digest);
    for (const file of JSON.parse(bytes).objects) {
      assert.equal(file.url,prefix + "/" + file.key + "?v=" + file.sha256);
      files.add(file.url);
      if(inlineDigest && file.contentType==="text/css" && file.key.endsWith(".css") &&
        file.sha256===inlineDigest)inlineCSS=true;
      if (gallery) {
        assert.match(file.sha256,/^[a-f0-9]{64}$/);
        assert(file.key.startsWith("site-assets/"+file.sha256+"/"));
      } else files.add(prefix + "/" + file.key);
    }
  } else assert(!manifest);
  const completed = new Set(log.filter(e=>e.method==="Network.loadingFinished").map(e=>e.params.requestId));
  const seen = new Set();
  const ids = new Set();
  for (const {method,params} of log) {
    if (method === "Network.loadingFailed" && ids.has(params.requestId)) throw Error("Failed Vite request");
    const resource = method==="Network.requestWillBeSent" ? params.request :
      method==="Network.responseReceived" ? params.response : null;
    if (!resource) continue;
    const url = new URL(resource.url);
    if (!/\.(css|js)$/.test(url.pathname)) continue;
    if (cloudflareDetection(url,origin)) continue;
    if (url.origin !== prefix && url.origin !== origin) continue;
    if(gallery||modelviz||embeddingviz)assert.equal(url.origin,prefix,"Same-origin bundle");
    assert(prefix && url.origin === prefix ? files.has(url.href) : url.pathname.startsWith("/assets/") &&
      ![...files].some(item=>item.includes("/site-assets/vite/")), "Foreign or mixed Vite asset");
    ids.add(params.requestId);
    if (method !== "Network.responseReceived") continue;
    assert.equal(resource.status,200);
    assert(completed.has(params.requestId));
    assert.match(resource.mimeType,url.pathname.endsWith(".js") ? /^(text|application)\/javascript/ : /^text\/css/);
    seen.add(url.href);
  }
  const app = refs.filter(href => {
    // Navigation deliberately blocks analytics. Require every application response.
    if(embeddingviz && href==="https://www.googletagmanager.com/gtag/js?id=G-H6E3NG7PP5")return false;
    if(modelviz && href==="https://www.googletagmanager.com/gtag/js?id=G-JV1DRFZCL6")return false;
    const url = new URL(href);
    if (url.origin === "https://static.cloudflareinsights.com" &&
        url.pathname.startsWith("/beacon.min.js/")) return false;
    return url.origin !== "https://fonts.googleapis.com" && !cloudflareDetection(url,origin);
  });
  if(gallery)for(const name of ["app.js","catalog.js","hero.js","style.css"])
    assert(app.some(href=>new URL(href).pathname.endsWith("/"+name)), "Missing gallery entry "+name);
  for (const href of app) assert(seen.has(href),"Missing Vite response");
  if(inlineStyle)assert(inlineCSS,"Inline ModelViz CSS does not match the manifest");
  for (const ext of inlineCSS?[".js"]:[".js",".css"]) assert(app.some(href=>new URL(href).pathname.endsWith(ext)));
}
