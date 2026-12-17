#!/usr/bin/env node
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { appendFile, lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { assetLimit, isRecording, immutableCacheControl, publicReleaseAsset, nextAddress, viteAddress, sha256Of } from "./assets.mjs";
import { findMissing, pool, retryRequest, verifyDelivery } from "./delivery.mjs";
import { sampleType } from "./reshoot.mjs";
import { projectFor } from "./projects.mjs";

async function getIdentity(request, tokenAudience, env = process.env) {
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  assert.ok(url.protocol === "https:" && url.hostname.endsWith(".actions.githubusercontent.com") &&
    !url.username && !url.password && !url.port, "Unexpected GitHub OIDC endpoint");
  url.searchParams.set("audience", tokenAudience);
  const response = await request(url, {
    headers: { Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
    redirect: "error", signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, 200, "GitHub refused the site-assets OIDC identity");
  const { value } = await response.json();
  assert.ok(typeof value === "string" && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value), "Invalid OIDC response");
  return value;
}

export function validateAddress(asset, project) {
  const tail = asset.key?.match(/^site-assets\/[a-f0-9]{64}(\/.+)$/)?.[1];
  assert.deepEqual(Object.keys(asset).sort(), ["cacheControl", "contentType", "key", "sha256", "size", "url"]);
  assert.match(asset.contentType, /^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:; charset=utf-8)?$/i);
  if (project.repository === "tsilva/reshoot") {
    assert(tail && sampleType(tail.slice(1)) === asset.contentType, "Only Reshoot gallery images are public");
  }
  const address = tail ? publicReleaseAsset(tail, asset.sha256, project.cdn) :
    project.allowVite ? viteAddress(asset.key, asset.sha256, project) : nextAddress(asset.key, asset.sha256, project);
  if (!tail) assert.equal(asset.contentType, address.contentType);
  assert.equal(asset.key, address.key);
  assert.equal(asset.url, address.url);
}

export async function publishSiteAssets(directory, project, expectedDigest, request = fetch, identity = getIdentity,
  { mode = "full", verifiedManifest, confirmChallenges, scoped = false, incremental = false } = {}) {
  assert.ok(mode === "full" || mode === "storage", "Unknown asset verification mode");
  const { publisher, cdn, minObjects = 1 } = project;
  const started = Date.now();
  const root = await realpath(directory);
  // Local artifact only. Bound the file before reading and reject links in any path component.
  async function readAsset(key, size, contentType) {
    const file = join(root, key);
    const [stat, resolved] = await Promise.all([lstat(file), realpath(file)]);
    assert.ok(stat.isFile() && stat.size <= assetLimit(project.repository, key, contentType) &&
      (size === undefined || stat.size === size) && resolved === file, "Invalid release file: " + key);
    return readFile(file);
  }
  const manifest = await readAsset("publication.json");
  const manifestSha256 = sha256Of(manifest);
  assert.ok(manifestSha256 === expectedDigest, "Staged manifest digest mismatch");
  const plan = JSON.parse(manifest);
  assert.deepEqual(Object.keys(plan), ["objects"]);
  const { objects } = plan;
  assert.ok(Array.isArray(objects) && objects.length >= minObjects && objects.length <= 1024, "Invalid release asset count");
  const seen = new Set();
  for (const asset of objects) {
    validateAddress(asset, project);
    assert.ok(!seen.has(asset.key) && Number.isSafeInteger(asset.size) &&
      asset.size >= 0 && asset.size <= assetLimit(project.repository, asset.key, asset.contentType), "Invalid size or duplicate release asset");
    assert.equal(asset.cacheControl, immutableCacheControl);
    seen.add(asset.key);
  }
  // Absence is only a hint. Every omitted key must pass the same authenticated
  // storage check as a supplied file before the first conditional write.
  const omitted = new Set();
  await pool(objects, async (asset) => {
    if (isRecording(project.repository, asset)) {
      assert.ok(asset.size > 0, "Empty recording");
      return;
    }
    if (incremental === true) {
      try {
        await lstat(join(root, asset.key));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        omitted.add(asset.key);
        return;
      }
    }
    const body = await readAsset(asset.key, asset.size, asset.contentType);
    assert.equal(body.byteLength, asset.size, asset.key);
    assert.equal(sha256Of(body), asset.sha256, asset.key);
  }, 8);
  const record = {
    ...publicReleaseAsset("/publication.json", manifestSha256, cdn),
    contentType: "application/json", size: manifest.length, sha256: manifestSha256,
  };
  assert.ok(!seen.has(record.key));
  let token, expires = 0;
  const fetchWithRetry = (url, options) => retryRequest(request, url, options);
  async function send(path, method, contentType, body, digest, importSize) {
    if (Date.now() >= expires) {
      expires = Date.now() + 120_000;
      token = identity(fetchWithRetry, publisher);
    }
    const response = await fetchWithRetry(publisher + "/" + path, {
      method, body, redirect: "error", signal: AbortSignal.timeout(importSize ? 240_000 : 60_000),
      headers: { Authorization: "Bearer " + await token, "Content-Type": contentType,
        ...(importSize ? { "X-DemoLab-Import-Size": String(importSize) } : {}),
        ...(method === "PUT" && { "X-Asset-SHA256": digest }) },
    });
    assert.ok(method === "POST" ? response.status === 200 : [201, 204].includes(response.status),
      `Publisher returned ${response.status} for ${path}`);
    return response;
  }
  const missing = await findMissing([...objects, record], async (batch) =>
    (await send("verify", "POST", "application/json", JSON.stringify(batch))).json());
  for (const key of omitted) {
    assert.ok(!missing.has(key), "Required R2 object missing. Retry with a complete artifact: " + key);
  }
  // Store the exact public dependency list independently of expiring CI artifacts.
  if (missing.delete(record.key)) await send(record.key, "PUT", record.contentType, manifest, manifestSha256);
  const uploads = objects.filter((asset) => missing.has(asset.key));
  await pool(uploads, async (asset) => {
    if (isRecording(project.repository, asset)) {
      await send(asset.key, "PUT", asset.contentType, null, asset.sha256, asset.size);
      return;
    }
    const body = await readAsset(asset.key, asset.size, asset.contentType);
    assert.equal(sha256Of(body), asset.sha256, asset.key);
    await send(asset.key, "PUT", asset.contentType, body, asset.sha256);
  });
  const publication = {
    manifestSha256, assets: objects.length, ...(incremental ? { omitted: omitted.size } : {}),
    ...(scoped ? {writes:objects.map(a=>missing.has(a.key) ? "1" : "0").join("")} : {}),
    reused: objects.length - uploads.length, uploaded: uploads.length,
    uploadedBytes: uploads.reduce((n, file) => n + file.size, 0),
    storageMs: Date.now() - started,
  };
  return checkPublication(publication, objects, project, fetchWithRetry, started,
    {mode, verifiedManifest, confirmChallenges});
}

async function checkPublication(publication, objects, project, request, started,
  {mode, verifiedManifest, confirmChallenges}) {
  const {manifestSha256} = publication;
  const exact = verifiedManifest === manifestSha256;
  const {mask, writes} = publication;
  if (mask !== undefined) {
    assert.equal(mode, "full");
    assert(/^[01]+$/.test(mask) && mask.length===objects.length && writes.length===objects.length &&
      /^[01]+$/.test(writes) && writes.split("1").length-1===publication.uploaded &&
      [...mask].every((bit,i)=>bit==="1" || writes[i]==="0"), "Invalid public verification scope");
  }
  const checks = mode === "full" ? objects.filter((_,i)=>!mask || mask[i]==="1") : [];
  const uploadedAt = Date.now();
  const probes = publication.writes && mode==="full" ? [
    ...checks.flatMap(a=>a.key.startsWith("site-assets/vite/") ? [a,{...a,url:project.cdn+"/"+a.key}] : [a]),
    {...publicReleaseAsset("/publication.json",manifestSha256,project.cdn),sha256:manifestSha256,
      contentType:"application/json",size:publication.manifestBytes},
  ] : checks;
  const challenged = await verifyDelivery(probes, request, exact || Boolean(confirmChallenges), project.site);
  const checkedAt = Date.now();
  if (challenged && !exact) await confirmChallenges(manifestSha256);
  return {
    ...publication,
    publicMs: checkedAt - uploadedAt, receiptMs: Date.now() - checkedAt,
    ...(publication.writes && mode==="full" ? {fetched: checks.length, carried: objects.length-checks.length} : {}),
    mode, publicChecks: mode === "full" ? objects.length : 0, challenged, elapsedMs: Date.now() - started,
  };
}

// A successful storage step is visible to the independent verifier before
// any CDN requests. Only this second step emits the full public receipt.
export async function finishPublication(bytes, stored, digest, project, confirmChallenges, request = fetch, verifiedManifest) {
  assert((project.allowVite || project.allowNext) && typeof confirmChallenges === "function");
  assert.equal(sha256Of(bytes), digest, "Changed publication manifest");
  assert.equal(stored.manifestSha256, digest);
  assert.equal(stored.mode, "storage");
  const {objects} = JSON.parse(bytes);
  assert(Array.isArray(objects) && objects.length >= project.minObjects && objects.length <= 1024);
  assert.equal(stored.assets, objects.length);
  for (const count of [stored.uploaded, stored.reused]) assert(Number.isSafeInteger(count) && count >= 0);
  assert.equal(stored.uploaded + stored.reused, objects.length);
  assert(Number.isSafeInteger(stored.storageMs) && stored.storageMs >= 0);
  // Only previously validated public URLs from this project's CDN can be read.
  for (const asset of objects) {
    validateAddress(asset, project);
  }
  return checkPublication(stored.writes ? {...stored,manifestBytes:bytes.length} : stored, objects, project, (url, opts) => retryRequest(request, url, opts),
    Date.now() - stored.storageMs, {mode:"full", confirmChallenges,
      verifiedManifest: project.allowNext ? verifiedManifest : undefined});
}

export function finishVite(bytes, stored, digest, project, ...args) {
  assert(project.allowVite);
  return finishPublication(bytes, stored, digest, project, ...args);
}

// An independent verifier can attest to this exact build while the original
// job is still running. A rebuild would change the deployment ID and digest.
export async function waitForReceipt(digest, project, env = process.env, request = fetch, pause = sleep) {
  const { repository: repo, receiptWorkflow: workflow } = project;
  const attempt = project.ownerReceipt ? "-" + env.GITHUB_RUN_ATTEMPT : "";
  const title = "R2 " + env.GITHUB_RUN_ID + attempt + " " + digest;
  console.log("Cloudflare challenged verification. Waiting for " + title);
  // GitHub's success filter can lag behind completed dispatches. Check both
  // status and conclusion locally, alongside the release identity.
  const api = "https://api.github.com/repos/" + repo + "/actions/workflows/" + workflow +
    "/runs?branch=main&event=workflow_dispatch&per_page=10";
  const start = Date.now();
  const deadline = start + 480_000;
  let polls = 0;
  do {
    polls++;
    const response = await retryRequest(request, api, {
      headers: { Authorization: "Bearer " + env.GH_TOKEN },
      redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    assert.equal(response.status, 200, "Could not read independent verification receipts");
    const { workflow_runs: runs } = await response.json();
    if (runs.some((run) => run.head_repository?.full_name === repo && run.repository?.full_name === repo &&
      (!(project.allowVite || project.ownerReceipt) || (run.actor?.id === 26742 && run.triggering_actor?.id === 26742)) &&
      run.head_sha === env.GITHUB_SHA && run.head_branch === "main" &&
      run.status === "completed" && run.conclusion === "success" &&
      run.event === "workflow_dispatch" && run.path === ".github/workflows/" + workflow &&
      run.display_title === title)) {
      console.log("Matched independent receipt", polls, "polls in", Date.now() - start, "ms");
      return;
    }
    // Check early receipts promptly, then spread the remaining requests over
    // the original eight-minute window. Keep the 40-poll budget.
    const delay = project.allowNext ? (polls <= 16 ? 2000 : 18_667) :
      project.allowVite ? (polls <= 12 ? 2000 : 16_500) : 12_000;
    await pause(Math.min(delay, Math.max(0, deadline - Date.now())));
  } while (polls < 40 && Date.now() < deadline);
  throw new Error("Missing independent CDN receipt for " + digest);
}

if (import.meta.main) {
  try {
    const project = projectFor(process.env);
    const confirm = project.receiptWorkflow && process.env.GH_TOKEN
      ? (digest) => waitForReceipt(digest, project) : undefined;
    const receipt = await publishSiteAssets(process.env.RELEASE_DIRECTORY, project,
      process.env.EXPECTED_MANIFEST, fetch, getIdentity, {
        mode: process.env.ASSET_VERIFICATION,
        scoped: ["routine","full"].includes(process.env.PUBLIC_SCOPE),
        incremental: process.env.INCREMENTAL === "true",
        verifiedManifest: process.env.VERIFIED_MANIFEST,
        confirmChallenges: confirm,
      });
    console.log(JSON.stringify(receipt));
    if (process.env.GITHUB_OUTPUT) {
      await appendFile(process.env.GITHUB_OUTPUT, `receipt=${JSON.stringify(receipt)}\n`);
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      await appendFile(process.env.GITHUB_STEP_SUMMARY, `### R2 delivery\n\n    ${JSON.stringify(receipt)}\n`);
    }
  } catch (error) {
    console.error(`R2 asset publication stopped: ${error.message}`);
    process.exitCode = 1;
  }
}
