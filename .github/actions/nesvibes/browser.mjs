import assert from "node:assert/strict";
import {start} from "../publish-r2-assets/observer.mjs";
import {site, origin} from "./assets.mjs";
import {assetType} from "./worker.mjs";

export function allowed(url) {
  const u = new URL(url);
  if (u.href !== url || u.username || u.password || u.href !== u.origin + u.pathname) return false;
  return (u.origin === site && /^\/(?:sitemap\.xml|play\/[a-z0-9-]+)?$/.test(u.pathname)) ||
    (u.origin === origin && !!assetType(u.pathname));
}

export function checkedResponse(url, response, data) {
  assert(allowed(url) && response?.url() === url, "Missing public response");
  assert(!response.fromCache() && !response.fromServiceWorker(), "Expected an edge response");
  const headers = new Headers(response.headers());
  assert(!headers.has("cf-mitigated") && !headers.has("set-cookie"), "Challenge or cookie on "+url);
  assert.equal(response.status(), 200, url);
  assert(data.length > 0 && data.length <= 16*1024*1024, "Invalid public file size");
  return new Response(data, {headers});
}

// Only this local document executes. Read public content as bytes, including
// HTML and scripts. Browser CORS enforcement and network headers are both required.
export async function withPublicReader(operation, send=request=>request.continue()) {
  const runtime = await start();
  try {
    const context = await runtime.browser.createBrowserContext();
    const page = await context.newPage();
    const fixture = site + "/__release_check__";
    const pending = new Map();
    await page.setCacheEnabled(false);
    await page.setBypassServiceWorker(true);
    await page.setRequestInterception(true);
    page.on("request", r => {
      if (r.url() === "about:blank") return void r.continue();
      if (r.url() === fixture && r.isNavigationRequest() && !r.redirectChain().length) {
        return void r.respond({status:200, contentType:"text/html", body:"<title>NESVibes</title><p>Public delivery check</p>"});
      }
      if (r.method() === "GET" && r.resourceType() === "fetch" && pending.has(r.url()) &&
          !r.redirectChain().length && !r.headers().cookie && !r.headers().authorization) {
        return void send(r);
      }
      void r.abort();
    });
    page.on("response", r => {
      if (pending.has(r.url())) pending.get(r.url()).push(r);
    });
    await runtime.navigate(page, fixture);
    assert.equal(page.url(), fixture);
    return await operation(async url => {
      assert(allowed(url) && !pending.has(url), "Unexpected or duplicate public request");
      const replies = [];
      pending.set(url, replies);
      try {
        const bytes = await page.evaluate(async address => {
          const r = await fetch(address, {credentials:"omit", redirect:"error", signal:AbortSignal.timeout(18000)});
          if (!r.ok || r.url !== address) throw Error("Unexpected HTTP "+r.status+" for "+address);
          const reader = r.body.getReader();
          const chunks = [];
          let size = 0;
          for (;;) {
            const {done, value} = await reader.read();
            if (done) break;
            size += value.length;
            if (size > 16*1024*1024) {
              await reader.cancel();
              throw Error("Oversized public object");
            }
            chunks.push(value);
          }
          return (await new Blob(chunks).bytes()).toBase64();
        }, url);
        assert.equal(replies.length, 1, "Expected one network response for "+url);
        return checkedResponse(url, replies[0], Buffer.from(bytes, "base64"));
      } finally {
        pending.delete(url);
      }
    });
  } finally {
    await runtime.close();
  }
}
