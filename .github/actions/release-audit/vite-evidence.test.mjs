import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {evidence,readDailyManifest} from "./vite-evidence.mjs";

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
const receipt={...run,id:778,conclusion:"success",path:".github/workflows/public-asset-receipt.yml",display_title:"R2 777 "+digest};
const get=(change={},release=run)=>path=>path.startsWith("workflows/")?{workflow_runs:[{...receipt,...change}]}:
  path.includes("/attempts/")?release:{artifacts:[{name:"yomiru-public-assets-"+sha+"-1-"+digest+"-true"}]};

test("a daily challenge fallback requires the exact owner receipt",()=>{
  assert.deepEqual(evidence(version,get()),{sha,version,digest});
  for(const change of [{actor:{id:5}},{head_repository:{}},{conclusion:"failure"},{head_sha:"b".repeat(40)},
    {display_title:"R2 777 "+"c".repeat(64)},{display_title:"R2 776 "+digest}])
    assert.equal(evidence(version,get(change)).digest,"");
  assert.throws(()=>evidence(version,get({},{...run,run_attempt:2})));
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
