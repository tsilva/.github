// Read-only diagnostics. These checks cannot issue verification receipts.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { immutableCacheControl, publicReleaseAsset, sha256Of, viteAddress, verifyPublicReleaseAsset } from "./assets.mjs";
import { pool } from "./delivery.mjs";

const repo = "tsilva/yomiru";
const site = "https://yomiru.tsilva.eu";
const cdn = "https://assets-yomiru.tsilva.eu";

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

export function uploadComplete({jobs, total_count: total}, env) {
  if (!Array.isArray(jobs) || jobs.length !== total) return false;
  const publishers = jobs.filter(j => j.name === "publish / publish-assets / publish");
  assert(publishers.length <= 1, "Ambiguous publisher");
  const job = publishers[0];
  if (!job) return false;
  assert(job.run_id === Number(env.GITHUB_RUN_ID) &&
    job.run_attempt === Number(env.GITHUB_RUN_ATTEMPT) && job.head_sha === env.GITHUB_SHA,
    "Wrong publisher attempt");
  if (job.status === "completed") assert.equal(job.conclusion, "success", "Publication failed");
  const steps = job.steps.filter(s => s.name === "Store immutable Vite assets");
  assert(steps.length <= 1, "Ambiguous upload");
  if (steps[0]?.status !== "completed") return false;
  assert.equal(steps[0].conclusion, "success", "Upload failed");
  return true;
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

// Retry transient propagation failures only after the upload gate.
export async function published(url, options, request = fetch, pause = sleep) {
  for (let i=0; ; i++) {
    const response = await request(url, options);
    if (i >= 20 || ![404,408,429,500,502,503,504].includes(response.status)) return response;
    await response.body?.cancel();
    await pause(i < 6 ? 750 : 2000);
  }
}
