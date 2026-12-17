import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Of, immutableCacheControl } from "./assets.mjs";
import { projectFor } from "./projects.mjs";
import { validateAddress } from "./publish.mjs";

export const workflow = ".github/workflows/production-delivery.yml";
export function apiFor(repo) {
  return (path, binary = false) => {
    const bytes = execFileSync("gh", ["api", "repos/" + repo + "/" + path], {
      maxBuffer: 3_000_000, timeout: 15000, stdio: ["ignore","pipe","ignore"],
    });
    return binary ? bytes : JSON.parse(bytes);
  };
}

export function sameRun(a, run) {
  const ref = a.workflow_run;
  return a.expired === false && a.size_in_bytes > 0 && /^sha256:[a-f0-9]{64}$/.test(a.digest) &&
    ref?.id === run.id && ref.head_sha === run.head_sha && ref.head_branch === "main" &&
    ref.repository_id === run.repository.id && ref.head_repository_id === run.repository.id;
}

export function digestFor(batch, run) {
  const name = run.repository.full_name.split("/")[1];
  const local = ["scummweb","yomiru","riftburn"].includes(name);
  const prefix = (local ? name+"-public-assets-"+run.head_sha :
    (name==="demolab" ? "gallery-assets-" : "public-assets-")+run.id)+"-"+run.run_attempt+"-";
  assert.equal(batch.total_count, batch.artifacts.length);
  const found = batch.artifacts.filter(a => a.name.startsWith(prefix));
  assert.equal(found.length, 1);
  assert(sameRun(found[0], run));
  const tail = found[0].name.slice(prefix.length);
  assert.match(tail, local ? /^[a-f0-9]{64}-(true|false)$/ : /^[a-f0-9]{64}$/);
  return tail.slice(0,64);
}

export function readProof(batch, run, api) {
  const digest = digestFor(batch, run);
  const name = ["cdn-v1",run.id,run.run_attempt,digest].join("-");
  const matches = batch.artifacts.filter(a => a.name === name);
  assert.equal(matches.length, 1);
  const [a] = matches;
  assert(sameRun(a,run) && Number.isSafeInteger(a.id) && a.size_in_bytes <= 2_000_000);
  const zip = api("actions/artifacts/"+a.id+"/zip", true);
  assert.equal("sha256:"+sha256Of(zip),a.digest);
  // Never extract archive paths or execute code from a caller.
  const data = execFileSync("python3",["-I","-c",
    'import io,sys,zipfile\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\n' +
    'assert z.namelist()==["proof.json"] and z.infolist()[0].file_size<=2000000\nsys.stdout.buffer.write(z.read("proof.json"))'],
    { input:zip, timeout:5000, maxBuffer:2_000_000 });
  const {manifest, mask} = JSON.parse(data);
  const bytes = Buffer.from(manifest,"base64");
  assert.equal(sha256Of(bytes),digest);
  const {objects} = JSON.parse(bytes);
  assert(Array.isArray(objects) && objects.length <= 1024 && /^[01]+$/.test(mask) && mask.length === objects.length);
  return {objects,mask,digest};
}

export function routine(compare, base) {
  return compare.status === "ahead" && compare.merge_base_commit?.sha === base &&
    compare.files?.length > 0 && compare.files.length < 300 &&
    compare.files.every(f => [f.filename,f.previous_filename].filter(Boolean).every(path =>
      !/(^|\/)(\.github|scripts|infra|workers?|delivery|deploy|config|middleware|headers|redirects|service-worker|package\.json|[^/]*lock\.|[^/]*\.config\.|vercel\.|wrangler\.|\.env)/i.test(path)));
}

export function changes(objects, previous, project, writes) {
  const byKey = new Map();
  for (const asset of previous) {
    validateAddress(asset, project);
    assert(asset.cacheControl === immutableCacheControl && !byKey.has(asset.key));
    byKey.set(asset.key,asset);
  }
  return objects.map((asset,i) => {
    const old = byKey.get(asset.key);
    // Both URLs have already been validated against their own release ID.
    // Next's dpl changes on each build, even for the same immutable bytes.
    return writes[i] === "0" && old && old.sha256 === asset.sha256 && old.size === asset.size &&
      old.cacheControl === asset.cacheControl && old.contentType === asset.contentType &&
      (old.url === asset.url || asset.key.startsWith("site-assets/next/")) ? "0" : "1";
  }).join("");
}

export function prior(project, env, api) {
  const runs = api("actions/workflows/production-delivery.yml/runs?branch=main&per_page=20").workflow_runs
    .filter(r => r.display_title !== "Audit public HTML cache" && (!project.allowVite || r.event === "workflow_dispatch"));
  const [current,run] = runs;
  assert(String(current.id)===env.GITHUB_RUN_ID && current.head_sha===env.GITHUB_SHA && current.run_attempt===1);
  assert(run.id < current.id && run.conclusion==="success" && run.run_attempt===1 &&
    run.path===workflow && run.head_branch==="main" && /^[a-f0-9]{40}$/.test(run.head_sha) &&
    [run.repository,run.head_repository].every(r=>r.full_name===project.repository && String(r.id)===env.GITHUB_REPOSITORY_ID));
  if (project.allowVite) assert(run.actor.id===26742 && run.triggering_actor.id===26742);
  assert(routine(api("compare/"+run.head_sha+"..."+current.head_sha),run.head_sha));
  const root = "actions/runs/"+run.id;
  const {jobs,total_count} = api(root+"/attempts/1/jobs?per_page=100");
  const prefix = project.repository==="tsilva/curriculum-vitae" ? "Production / publish / " : "publish / ";
  const publisher = project.repository==="tsilva/demolab" ? "assets / publish" :
    project.allowVite || project.repository==="tsilva/scummweb" ? "publish-assets / publish" : "assets";
  assert(jobs.length===total_count);
  for (const suffix of [publisher,"promote"]) {
    const found = jobs.filter(j=>j.name===prefix+suffix);
    assert(found.length===1 && found[0].run_id===run.id && found[0].run_attempt===1 &&
      found[0].head_sha===run.head_sha && found[0].conclusion==="success");
  }
  const proof = readProof(api(root+"/artifacts?per_page=100"),run,api);
  return {objects:proof.objects,project:{...project,deploymentId:"gha-"+run.id+"-1"}};
}

if (import.meta.main) {
  const env = process.env;
  const project = projectFor(env);
  const stored = JSON.parse(env.STORED);
  const bytes = readFileSync(join(env.DIRECTORY,"publication.json"));
  assert.equal(sha256Of(bytes),stored.manifestSha256);
  const {objects} = JSON.parse(bytes);
  assert.equal(objects.length,stored.assets);
  assert(stored.mode==="storage" && /^[01]+$/.test(stored.writes) && stored.writes.length===objects.length &&
    stored.writes.split("1").length-1===stored.uploaded);
  let mask = "1".repeat(objects.length);
  if (env.SCOPE==="routine" && env.GITHUB_RUN_ATTEMPT==="1" &&
      (project.allowVite || env.GITHUB_EVENT_NAME==="workflow_run")) {
    try {
      const base = prior(project,env,apiFor(project.repository));
      mask = changes(objects,base.objects,base.project,stored.writes);
    } catch (error) {
      console.log("Using full CDN verification. Prior evidence unavailable.",error.code ?? "history");
    }
  }
  const path = join(mkdtempSync(join(env.RUNNER_TEMP,"cdn-proof-")),"proof.json");
  writeFileSync(path,JSON.stringify({manifest:bytes.toString("base64"),mask}));
  const receipt = JSON.stringify({...stored,mask});
  appendFileSync(env.GITHUB_OUTPUT,"file="+path+"\nreceipt="+receipt+"\n");
}
