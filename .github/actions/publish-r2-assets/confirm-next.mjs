// Read-only diagnostics. These checks cannot issue verification receipts.
import assert from "node:assert/strict";
import { assetLimit, immutableCacheControl, publicReleaseAsset, sha256Of, verifyPublicReleaseAsset } from "./assets.mjs";
import { pool, retryRequest } from "./delivery.mjs";
import { projectFor } from "./projects.mjs";
import { validateAddress } from "./publish.mjs";

export function identity(run, name, id, sha, waiting = false) {
  assert(/^(demosim|minariviz|dedrive|waxon|aipit|reshoot|aigrounds|modelarchviz|llame|curriculum-vitae)$/.test(name) && /^[1-9]\d*$/.test(id) && /^[a-f0-9]{40}$/.test(sha));
  const repo = "tsilva/" + name;
  assert(run.id === Number(id) && run.head_sha === sha && run.head_branch === "main" &&
    run.repository.full_name === repo && run.head_repository.full_name === repo &&
    run.repository.id === run.head_repository.id && run.path === ".github/workflows/production-delivery.yml" &&
    (run.event === "workflow_run" || (run.event === "workflow_dispatch" && run.actor.id === 26742)) &&
    (run.status === "in_progress" || (waiting && ["queued", "pending", "waiting", "requested"].includes(run.status))) &&
    Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0,
    "Wrong or inactive release");
  const project = projectFor({
    GITHUB_REPOSITORY: repo, GITHUB_REPOSITORY_ID: String(run.repository.id),
    GITHUB_RUN_ID: id, GITHUB_RUN_ATTEMPT: String(run.run_attempt), GITHUB_SHA: sha,
    GITHUB_EVENT_NAME: run.event, GITHUB_REF: "refs/heads/main",
    GITHUB_WORKFLOW_REF: repo + "/" + run.path + "@refs/heads/main",
  });
  assert(project.allowNext);
  return project;
}

export function evidence(batch, run, kind) {
  const list = batch[kind];
  if (!Array.isArray(list) || list.length !== batch.total_count) return null;
  if (kind === "artifacts") {
    const prefix = "public-assets-" + run.id + "-" + run.run_attempt + "-";
    const matches = list.filter(a => a.name.startsWith(prefix));
    if (!matches.length) return null;
    assert.equal(matches.length, 1, "Ambiguous manifest");
    const [asset] = matches;
    const ref = asset.workflow_run;
    assert(asset.expired === false && asset.size_in_bytes > 0 && /^sha256:[a-f0-9]{64}$/.test(asset.digest) &&
      ref.id === run.id && ref.head_sha === run.head_sha && ref.head_branch === "main" &&
      ref.repository_id === run.repository.id && ref.head_repository_id === run.repository.id);
    const digest = asset.name.slice(prefix.length);
    assert.match(digest, /^[a-f0-9]{64}$/);
    return digest;
  }
  assert.equal(kind, "jobs");
  const name = run.repository.id === 751968666 ? "Production / publish / assets" : "publish / assets";
  const jobs = list.filter(j => j.name === name);
  if (!jobs.length) return null;
  assert.equal(jobs.length, 1);
  const [job] = jobs;
  assert(job.run_id === run.id && job.run_attempt === run.run_attempt && job.head_sha === run.head_sha);
  const steps = job.steps.filter(s => s.name === "Publish and verify immutable storage");
  assert(steps.length <= 1);
  if (job.status === "completed") assert.equal(job.conclusion, "success");
  if (steps[0]?.status !== "completed") {
    assert.notEqual(job.status, "completed");
    return null;
  }
  assert.equal(steps[0].conclusion, "success");
  return job;
}

export async function verifyIndex(project, digest, request = fetch, mask) {
  const send = (url, opts) => retryRequest(request, url, opts);
  const response = await send(publicReleaseAsset("/publication.json", digest, project.cdn).url,
    { redirect: "error", headers: { Origin: project.site }, signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), project.site);
  assert.equal(response.headers.get("content-type")?.split(";")[0], "application/json");
  assert(response.headers.get("cache-control")?.includes("immutable"));
  const parts = [];
  let length = 0;
  for await (const part of response.body) {
    length += part.length;
    assert(length <= 1048576);
    parts.push(part);
  }
  const bytes = Buffer.concat(parts);
  assert.equal(sha256Of(bytes), digest);
  const {objects} = JSON.parse(bytes);
  assert(Array.isArray(objects) && objects.length >= project.minObjects && objects.length <= 1024);
  const keys = new Set();
  const checks = [];
  if (mask) assert(/^[01]+$/.test(mask) && mask.length===objects.length);
  for (const [i,asset] of objects.entries()) {
    validateAddress(asset, project);
    assert(!keys.has(asset.key) && asset.cacheControl === immutableCacheControl &&
      Number.isSafeInteger(asset.size) && asset.size >= 0 && asset.size <= assetLimit(project.repository, asset.key, asset.contentType));
    keys.add(asset.key);
    if (mask?.[i]==="0") continue;
    checks.push([asset, false]);
    if (asset.key.startsWith("site-assets/vite/")) checks.push([{...asset,url:project.cdn+"/"+asset.key},false]);
    if (asset.key.startsWith("site-assets/next/")) checks.push([asset, true]);
  }
  // One bounded queue for both browser request variants. Anonymous requests
  // have no Origin header and still require the same status, type, cache and bytes.
  await pool(checks, ([asset, anonymous]) => verifyPublicReleaseAsset(asset, send, {
    site: project.site, anonymous, range: asset.key.includes("/data/") || ["application/pdf","video/mp4"].includes(asset.contentType),
  }), 8);
  return { files: objects.length, checks: checks.length, ...(mask ? {carried:mask.split("0").length-1} : {}) };
}
