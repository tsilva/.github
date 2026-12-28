// Standalone Worker on two exact ScummBench URLs. No bindings or secrets.
const home = "https://scummbench.tsilva.eu/";
const pages = new Map([[home, "public-results-v1"], [home + "replays.html", "public-replays-v1"]]);
const browser = "public, max-age=0, must-revalidate";

function respond(response, status) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", browser);
  headers.set("CDN-Cache-Control", "no-store");
  headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  headers.set("X-ScummBench-Cache", status);
  return new Response(response.body, {headers});
}

export async function homepage(request, cache, origin) {
  const marker = pages.get(request.url);
  if (!marker || request.method !== "GET" ||
      ["cookie","authorization","range","rsc","next-router-prefetch","next-router-state-tree",
        "next-router-segment-prefetch","next-url","x-vercel-protection-bypass",
        "x-vercel-set-bypass-cookie","cf-access-jwt-assertion","upgrade"].some(key => request.headers.has(key)))
    return origin(request);

  // The key and the origin fetch are identical for every anonymous reader.
  // Never send client-specific headers to the origin on a cache fill.
  const key = new Request(request.url, {redirect:"manual"});
  let cached;
  try { cached = await cache.match(key); } catch { return origin(request); }
  if (cached?.status === 200 && cached.headers.get("x-scummbench-page") === marker)
    return respond(cached,"HIT");

  const response = await origin(key);
  const headers = new Headers(response.headers);
  if (response.status !== 200 || headers.get("x-scummbench-page") !== marker ||
      !/^text\/html\b/i.test(headers.get("content-type")) || headers.has("set-cookie") ||
      headers.has("cf-mitigated") || headers.get("cache-control") !== browser ||
      (headers.has("vary") && !/^accept-encoding$/i.test(headers.get("vary"))))
    return response;

  // Only the Worker copy may be reused. Bound stale time even if a purge fails.
  headers.delete("CDN-Cache-Control");
  headers.delete("Cloudflare-CDN-Cache-Control");
  headers.set("Cache-Control", "public, max-age=86400");
  try {
    await cache.put(key,new Response(response.clone().body,{headers}));
  } catch { return respond(response,"BYPASS"); }
  return respond(response,"MISS");
}

export default {
  fetch(request) { return homepage(request,caches.default,fetch); },
};
