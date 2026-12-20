import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { needsEdgeHit } from "./unfinished/policy.mjs";
import { PublicAssetChallenge, verifyPublicReleaseAsset } from "./assets.mjs";

// A fixed-size pool avoids waiting for the slowest request in every group.
export async function pool(items, perform, concurrency = 4) {
  const queue = items.entries();
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (const [index, item] of queue) await perform(item, index);
  }));
}

export async function retryRequest(request, url, options, pause = sleep, verifiedRead = false) {
  for (let attempt = 0; ; attempt++) {
    let missing = false;
    try {
      const response = await request(url, options);
      // Only a public GET following an authenticated storage receipt can
      // observe a just-published dependency that has not reached the edge.
      missing = verifiedRead && response.status === 404 && !response.headers.has("cf-mitigated") &&
        (options.method ?? "GET") === "GET" && options.redirect === "error";
      if (attempt === 2 || (!missing && ![408, 429, 500, 502, 503, 504].includes(response.status))) return response;
      await response.body?.cancel();
    } catch (error) {
      if (attempt === 2 || !(error instanceof TypeError) || options.signal?.aborted) throw error;
    }
    const delay = missing ? [2000, 6000][attempt] : 500 * 2 ** attempt;
    await pause(delay + Math.floor(Math.random() * 250));
  }
}

export async function findMissing(objects, check) {
  const batches = [];
  for (let i = 0; i < objects.length; i += 32) batches.push(objects.slice(i, i + 32));
  const missing = new Set();
  await pool(batches, async (batch) => {
    const { checked, missing: indices } = await check(batch.map(({ key, contentType, size, sha256 }) => ({ key, contentType, size, sha256 })));
    assert.ok(checked === batch.length && Array.isArray(indices) && new Set(indices).size === indices.length &&
      indices.every((i) => Number.isInteger(i) && i >= 0 && i < checked), "Invalid R2 verification response");
    for (const index of indices) missing.add(batch[index].key);
  });
  return missing;
}

// Retry only a validated cold read. Every response must pass the same
// byte and header checks, even when subsequent requests change locations.
export async function requireEdgeHits(checks,read) {
  let pending=checks;
  for(let attempt=0;attempt<4;attempt++) {
    const headers=await read(pending);
    pending=pending.filter(({asset})=>{
      if(!needsEdgeHit(asset)) return false;
      const reply=headers.get(asset.url);
      assert(reply && !reply.has("set-cookie"),"Invalid public cache response for "+asset.url);
      return reply.get("cf-cache-status")!=="HIT";
    });
    if(!pending.length) return;
  }
  assert.fail("Missing Cloudflare HIT for "+pending.map(x=>x.asset.url).join(", "));
}

function verifySingle(asset,send,options) {
  const read=()=>verifyPublicReleaseAsset(asset,send,options);
  if(!needsEdgeHit(asset)) return read();
  return requireEdgeHits([{asset}],async()=>new Map([[asset.url,await read()]]));
}

export async function verifyDelivery(checks, request, independent, site) {
  const challenged = [];
  const variants = checks.flatMap(asset => asset.key.startsWith("site-assets/next/") ?
    [[asset, false], [asset, true]] : [[asset, false]]);
  await pool(variants, async ([asset, anonymous]) => {
    const range = asset.key.includes("/data/") || ["application/pdf","video/mp4"].includes(asset.contentType);
    const verify = send => verifySingle(asset,send,{site,anonymous,range});
    try {
      try {
        await verify(request);
      } catch(error) {
        // A timed-out request or body cannot be retried with its aborted
        // signal. Restart this immutable read once, including all validation.
        if (error?.name !== "TimeoutError") throw error;
        await verify(request);
      }
    } catch (error) {
      // Only a positively identified challenge can use a second observer.
      // Both paths must verify the same bytes and response headers.
      if (!(error instanceof PublicAssetChallenge) || !independent) throw error;
      challenged.push({asset,anonymous,range:range && asset.size>1});
    }
  }, 8);
  if (challenged.length) {
    if(independent.batch) await independent.batch(challenged);
    else await pool(challenged, ({asset,anonymous,range})=>
      verifySingle(asset,independent,{site,anonymous,range}));
  }
  return challenged.length;
}
