// Run from a reviewed checkout on the release owner's machine. No Cloudflare
// credentials are needed. A receipt attests only to publicly readable bytes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { immutableCacheControl, publicReleaseAsset, sha256Of, viteAddress, verifyPublicReleaseAsset } from "./assets.mjs";
import { pool } from "./delivery.mjs";
import { selectHandoff } from "../r2-prebuilt/observe.mjs";

const repo = "tsilva/yomiru";
const site = "https://yomiru.tsilva.eu";
const cdn = "https://assets-yomiru.tsilva.eu";
const gh = (...args) => execFileSync("gh", args, { encoding: "utf8", timeout: 20000 }).trim();
const get = path => JSON.parse(gh("api", "repos/" + repo + "/actions/runs/" + path));

export function releaseIdentity(run, id, sha) {
  assert(/^[1-9]\d+$/.test(id) && /^[a-f0-9]{40}$/.test(sha));
  assert(run.id === Number(id) && run.head_sha === sha && run.head_branch === "main" &&
    run.repository.id === 1462854175 && run.head_repository.id === 1462854175 &&
    run.actor.id === 26742 && run.triggering_actor.id === 26742 &&
    run.event === "workflow_dispatch" && run.path === ".github/workflows/production-delivery.yml" &&
    run.display_title === "Release Yomiru " + sha && run.status === "in_progress" &&
    Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0, "Not an active owner release");
  return { GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: String(run.run_attempt), GITHUB_SHA: sha,
    GITHUB_REPOSITORY: repo, GITHUB_REPOSITORY_ID: "1462854175", EXPECT_ASSETS: "true" };
}

export async function verifyManifest(digest, request = fetch) {
  const {url} = publicReleaseAsset("/publication.json",digest,cdn);
  const response = await request(url, {redirect:"error", headers:{Origin:site}, signal:AbortSignal.timeout(15000)});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"),site);
  assert.equal(response.headers.get("content-type")?.split(";")[0],"application/json");
  const parts = [];
  let length = 0;
  for await (const part of response.body) {
    length += part.length;
    assert(length <= 1024 * 1024);
    parts.push(part);
  }
  const bytes = Buffer.concat(parts);
  assert.equal(sha256Of(bytes),digest,"Wrong public manifest");
  const {objects} = JSON.parse(bytes);
  assert(Array.isArray(objects) && objects.length >= 4 && objects.length <= 1024);
  const keys = new Set();
  for (const asset of objects) {
    const {key, sha256, size, contentType} = asset;
    const tail = key.match(/^site-assets\/[a-f0-9]{64}(\/.+)$/)?.[1];
    const expected = tail ? publicReleaseAsset(tail,sha256,cdn) : viteAddress(key,sha256,{cdn,allowVite:true});
    assert(key === expected.key && asset.url === expected.url && !keys.has(key) &&
      typeof contentType === "string" && (!expected.contentType || contentType === expected.contentType) &&
      Number.isSafeInteger(size) && size > 0 && size <= 16 * 1024 * 1024 &&
      asset.cacheControl === immutableCacheControl);
    keys.add(key);
  }
  // Start the large dictionary early. Relative imports and versioned URLs
  // are separate requests, and every response must match before dispatch.
  const checks = objects.flatMap(asset => asset.key.startsWith("site-assets/vite/")
    ? [asset, {...asset,url:cdn+"/"+asset.key}] : [asset]);
  checks.sort((a,b) => b.size - a.size);
  await pool(checks, asset => verifyPublicReleaseAsset(asset, request, {site}), 8);
  return objects.length;
}

// The handoff can precede the publisher by a runner queue and a download.
// A cache miss while uploads are in flight is never a successful check.
export async function published(url, options, request = fetch, pause = sleep) {
  for (let i=0; ; i++) {
    const response = await request(url, options);
    if (i >= 20 || ![404,408,429,500,502,503,504].includes(response.status)) return response;
    await response.body?.cancel();
    await pause(i < 6 ? 750 : 2000);
  }
}

if (import.meta.main) {
  const [, , id, sha] = process.argv;
  assert(/^[1-9]\d+$/.test(id) && /^[a-f0-9]{40}$/.test(sha));
  assert.equal(gh("api","user","--jq",".id"),"26742");
  const env = releaseIdentity(get(id),id,sha);
  const started = Date.now();
  let handoff;
  for (let i=0; i<82; i++) {
    const batch = get(id + "/artifacts?per_page=100");
    if (batch.total_count === batch.artifacts.length) handoff = selectHandoff(batch,env);
    if (handoff) break;
    if (i%6 === 5) assert.deepEqual(releaseIdentity(get(id),id,sha),env);
    await sleep(i < 16 ? 2000 : 5000);
  }
  assert(handoff,"No complete asset handoff");
  const selected = Date.now();
  // Wait for this immutable manifest to appear, then validate the exact
  // public bytes. Start the timeout for individual files after the handoff.
  const manifestUrl = publicReleaseAsset("/publication.json",handoff.manifest,cdn).url;
  const count = await verifyManifest(handoff.manifest, (url, options) =>
    published(url, url === manifestUrl ? {...options, signal: AbortSignal.timeout(60000)} : options));
  console.log("Handoff ms",selected-started,"publication and checks ms",Date.now()-selected);
  console.log("Verified",count,"public assets for",handoff.manifest);
  assert.deepEqual(releaseIdentity(get(id),id,sha),env);
  console.log(gh("workflow","run","public-asset-receipt.yml","--repo",repo,"--ref","main",
    "-f","run_id="+id,"-f","manifest="+handoff.manifest));
}
