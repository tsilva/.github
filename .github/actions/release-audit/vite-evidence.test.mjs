import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {evidence,readDailyManifest,requireVerifiedManifest} from "./vite-evidence.mjs";

const sha="a".repeat(40);
const version="gha-777-1";
const bytes=Buffer.from('{"objects":[]}');
const digest=createHash("sha256").update(bytes).digest("hex");
const url="https://assets-yomiru.tsilva.eu/site-assets/"+digest+"/publication.json?v="+digest;
const owner={id:26742};
const repo={id:1462854175,full_name:"tsilva/yomiru"};
const run={id:777,run_attempt:1,head_sha:sha,actor:owner,triggering_actor:owner,
  repository:repo,head_repository:repo,head_branch:"main",event:"workflow_dispatch",
  path:".github/workflows/production-delivery.yml",display_title:"Release Yomiru "+sha};
const step={name:"Verify public CDN "+digest,status:"completed",conclusion:"success"};
const job={name:"publish / publish-assets / publish",run_id:777,run_attempt:1,
  head_sha:sha,status:"completed",conclusion:"success",steps:[step]};
const get=(change={},release=run)=>path=>path.includes("/attempts/1/jobs?") ?
  {total_count:1,jobs:[{...job,...change}]}:release;

test("a daily challenge fallback requires the exact hosted verification step",async()=>{
  assert.deepEqual(evidence(version,get()),{sha,version,digest});
  for(const change of [{name:"other"},{run_id:7},{run_attempt:2},{status:"queued"},{conclusion:"failure"},
    {head_sha:"b".repeat(40)},{steps:[]},{steps:[step,step]},{steps:[{...step,conclusion:"skipped"}]},
    {steps:[{...step,status:"in_progress"}]},{steps:[{...step,name:step.name+"0"}]}])
    assert.equal(evidence(version,get(change)).digest,"");
  for(const change of [{run_attempt:2},{actor:{id:5}},{head_repository:{}}])
    assert.throws(()=>evidence(version,get({},{...run,...change})));
  await assert.rejects(requireVerifiedManifest(version,sha,"f".repeat(64),get()),/digest/);
  await assert.rejects(requireVerifiedManifest(version,"b".repeat(40),digest,get()),/commit/);
  let count=0;
  await requireVerifiedManifest(version,sha,digest,path=>get(count?{}:{steps:[]})(path),()=>count++);
  assert.equal(count,1);
  await assert.rejects(requireVerifiedManifest(version,sha,digest,get({steps:[]}),()=>{}),/Missing/);
});
test("reject arbitrary 403, absent evidence, stale versions and corrupted indexes",async()=>{
  const env={GITHUB_REPOSITORY:"tsilva/yomiru",CACHE_VERSION:version,CACHE_DIGEST:digest,CACHE_HIT:"true"};
  const challenge=async()=>new Response("",{status:403,headers:{"cf-mitigated":"challenge"}});
  const read=(change={},request=challenge,data=bytes)=>readDailyManifest(url,version,{...env,...change},request,()=>data);
  assert.equal(await read(),bytes.toString());
  for(const change of [{CACHE_VERSION:"gha-777-2"},{CACHE_DIGEST:""},{CACHE_HIT:"false"},{GITHUB_REPOSITORY:"other"}])
    await assert.rejects(read(change));
  await assert.rejects(read({},challenge,Buffer.from("other")));
  for(const status of [403,404,500])await assert.rejects(read({},async()=>new Response("",{status})));
  await assert.rejects(read({},async()=>new Response(bytes)));
  assert.equal(await read({CACHE_DIGEST:""},async()=>new Response(bytes,{
    headers:{"access-control-allow-origin":"https://yomiru.tsilva.eu"}})),bytes.toString());
});
