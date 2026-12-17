import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { identity, evidence, verifyIndex } from "./confirm-next.mjs";
import { waitForReceipt } from "./publish.mjs";
import { immutableCacheControl, nextAddress, sha256Of } from "./assets.mjs";

const repository = {full_name:"tsilva/aigrounds",id:1176162073};
const run = {repository, head_repository:repository, head_sha:"a".repeat(40), head_branch:"main",
  id:123, run_attempt:2, status:"in_progress", event:"workflow_run", path:".github/workflows/production-delivery.yml"};
const project = identity(run,"aigrounds","123",run.head_sha);
const digest = sha256Of("file");
const batch = (job) => ({total_count:1,jobs:[job]});

test("incomplete, failed, stale and cross-project uploads cannot initiate requests", () => {
  for (const patch of [{status:"completed"},{id:234},{head_branch:"test"},{repository:{...repository,id:3}}]) {
    assert.throws(() => identity({...run,...patch},"aigrounds","123",run.head_sha));
  }
  const step = {name:"Publish and verify immutable storage",status:"completed",conclusion:"success"};
  const job = {name:"publish / assets",run_id:123,run_attempt:2,head_sha:run.head_sha,steps:[step]};
  assert.equal(evidence(batch(job),run,"jobs"),job);
  assert.equal(evidence({...batch(job),total_count:2},run,"jobs"),null);
  assert.equal(evidence(batch({...job,steps:[]}),run,"jobs"),null);
  for (const patch of [{run_attempt:1},{head_sha:"b".repeat(40)},{steps:[{...step,conclusion:"failure"}]}]) {
    assert.throws(() => evidence(batch({...job,...patch}),run,"jobs"));
  }
  const artifact = {name:"public-assets-123-2-"+digest,expired:false,size_in_bytes:30,digest:"sha256:"+digest,
    workflow_run:{...run,repository_id:repository.id,head_repository_id:repository.id}};
  const check = artifacts => evidence({artifacts,total_count:artifacts.length},run,"artifacts");
  assert.equal(check([artifact]),digest);
  assert.equal(check([{...artifact,name:"public-assets-123-1-"+digest}]),null);
  assert.throws(() => check([artifact,artifact]));
  assert.throws(() => check([{...artifact,expired:true}]));
});

test("only owner confirmation for the current attempt satisfies the Next gate",async () => {
  const valid = { ...run, event:"workflow_dispatch", actor:{id:26742}, triggering_actor:{id:26742},
    display_title:"R2 123-2 "+digest, status:"completed", conclusion:"success", path:".github/workflows/public-asset-receipt.yml" };
  let polls = 0;
  await waitForReceipt(digest,project,{GITHUB_RUN_ID:"123",GITHUB_RUN_ATTEMPT:"2",GITHUB_SHA:run.head_sha},
    async () => Response.json({workflow_runs:++polls === 2 ? [valid] : [
      {...valid,display_title:"R2 123-1 "+digest},{...valid,actor:{id:42}},{...valid,triggering_actor:{id:42}}]}),
    async () => assert.equal(polls,1));
  assert.equal(polls,2);
});

test("independent checks reject bad anonymous variants, wrong bytes and cross-origin URLs",async () => {
  const objects = [1,2,3].map(i => ({
    ...nextAddress("site-assets/next/_next/static/chunks/1234567"+i+".js",digest,project),
    sha256:digest,size:4,cacheControl:immutableCacheControl,
  }));
  const manifest = () => JSON.stringify({objects});
  let anonymous = 0;
  const check = (status=200,body="file") => verifyIndex(project,sha256Of(manifest()),async (url,{headers}) => {
    const index = url.includes("/publication.json?");
    if (!headers.Origin) anonymous++;
    return new Response(index ? manifest() : headers.Origin ? "file" : body,{
      status:headers.Origin ? 200 : status,headers:{"cache-control":immutableCacheControl,
        "content-type":index ? "application/json" : "text/javascript","access-control-allow-origin":project.site}});
  });
  assert.deepEqual(await check(),{files:3,checks:6});
  assert.equal(anonymous,3);
  await assert.rejects(check(404),/Expected 200/);
  await assert.rejects(check(200,"evil"),/Incorrect bytes/);
  objects[1].url="https://invalid.example/";
  await assert.rejects(check());
});

test("the optional index round-trips the verified bytes only after promotion", t => {
  const workflow = readFileSync(new URL("../../workflows/next-release.yml",import.meta.url),"utf8");
  assert(!workflow.includes("curl "));
  assert(workflow.indexOf("promote-sentry") < workflow.indexOf("Save only the manifest"));
  assert(workflow.indexOf("Verify the exact public") < workflow.indexOf("Pass the verified"));
  const dir = mkdtempSync(join(tmpdir(),"next-index-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const contents = '{"objects":[]}\n';
  const env = {...process.env,RUNNER_TEMP:dir,FILE:join(dir,"input"),GITHUB_OUTPUT:join(dir,"output"),DIGEST:sha256Of(contents)};
  writeFileSync(env.FILE,contents);
  const step = name => {
    const block = workflow.split("- name: "+name)[1].split("run: |\n")[1].split("\n");
    const shell = block.slice(0,block.findIndex(line => !line.startsWith("          "))).join("\n");
    return spawnSync("bash",["-c",shell],{env,encoding:"utf8"});
  };
  assert.equal(step("Pass the verified").status,0);
  env.INDEX_DATA = readFileSync(env.GITHUB_OUTPUT,"utf8").trim().slice(5);
  assert.equal(step("Save only the manifest").status,0);
  const target = join(dir,"next-index");
  assert.equal(readFileSync(join(target,"publication.json"),"utf8"),contents);
  rmSync(target,{recursive:true});
  env.DIGEST = digest;
  assert.notEqual(step("Save only the manifest").status,0);
  assert.notEqual(step("Pass the verified").status,0);
  assert(existsSync(env.FILE));
});

test("queue states permit observation only and cannot hide a replaced or failed release", () => {
  for (const status of ["queued", "pending", "waiting", "requested"]) {
    const queued = { ...run, status };
    assert.deepEqual(identity(queued, "aigrounds", "123", run.head_sha, true), project);
    assert.throws(() => identity(queued, "aigrounds", "123", run.head_sha));
    assert.throws(() => identity({ ...queued, head_sha: "b".repeat(40) }, "aigrounds", "123", run.head_sha, true));
    assert.notDeepEqual(identity({ ...queued, run_attempt: 3 }, "aigrounds", "123", run.head_sha, true), project);
  }
  for (const status of ["completed", "cancelled", "failure", "unknown"]) {
    assert.throws(() => identity({ ...run, status }, "aigrounds", "123", run.head_sha, true));
  }
});

test("CV requires its nested production upload evidence",()=>{
  const repo={id:751968666,full_name:"tsilva/curriculum-vitae"};
  const cv={...run,repository:repo,head_repository:repo};
  assert.equal(identity(cv,"curriculum-vitae","123",run.head_sha).site,"https://www.tsilva.eu");
  const job={name:"Production / publish / assets",run_id:123,run_attempt:2,head_sha:run.head_sha,
    steps:[{name:"Publish and verify immutable storage",status:"completed",conclusion:"success"}]};
  assert.equal(evidence(batch(job),cv,"jobs"),job);
  assert.equal(evidence(batch({...job,name:"publish / assets"}),cv,"jobs"),null);
});
