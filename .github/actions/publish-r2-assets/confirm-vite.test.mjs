import test from "node:test";
import assert from "node:assert/strict";
import { publicReleaseAsset, immutableCacheControl, sha256Of } from "./assets.mjs";
import { published, releaseIdentity, verifyManifest } from "./confirm-vite.mjs";
import { waitForReceipt } from "./publish.mjs";

const sha = "a".repeat(40);
const repo = {id:1462854175,full_name:"tsilva/yomiru"};
const actor = {id:26742};
const run = {id:12,head_sha:sha,head_branch:"main",repository:repo,head_repository:repo,actor,
  triggering_actor:actor,event:"workflow_dispatch",path:".github/workflows/production-delivery.yml",
  display_title:"Release Yomiru "+sha,status:"in_progress",run_attempt:2};

test("only an active owner release can receive CDN confirmation", () => {
  assert.equal(releaseIdentity(run,"12",sha).GITHUB_RUN_ATTEMPT,"2");
  for (const change of [{actor:{id:123}},{triggering_actor:{id:123}},{head_repository:{id:123}},
    {head_sha:"b".repeat(40)},{id:13},{status:"completed"},{event:"push"},{head_branch:"dev"}]) {
    assert.throws(()=>releaseIdentity({...run,...change},"12",sha));
  }
});

test("receipt polling rejects different commits and other actors for Yomiru", async () => {
  const digest = sha256Of("fixture");
  const valid = {...run,path:".github/workflows/public-asset-receipt.yml",display_title:"R2 12 "+digest,
    conclusion:"success"};
  let polls = 0;
  const delays = [];
  await waitForReceipt(digest,{repository:repo.full_name,receiptWorkflow:"public-asset-receipt.yml",allowVite:true},
    releaseIdentity(run,"12",sha), async()=>Response.json({workflow_runs:++polls===2?[valid]:[
      {...valid,triggering_actor:{id:1}},{...valid,actor:{id:1}},{...valid,head_sha:"c".repeat(40)}
    ]}),async ms=>delays.push(ms));
  assert.deepEqual(delays,[2000]);
  assert.equal(polls,2);
});

test("manifest and every public byte must agree before attestation", async () => {
  const cdn="https://assets-yomiru.tsilva.eu", site="https://yomiru.tsilva.eu";
  const objects=[1,2,3,4].map(n=>({...publicReleaseAsset("/"+n+".png",sha256Of("a"),cdn),
    size:1,sha256:sha256Of("a"),contentType:"image/png",cacheControl:immutableCacheControl}));
  const manifest=JSON.stringify({objects});
  const digest=sha256Of(manifest);
  const serve=(status,body="a")=>async url=>{
    const index=url.includes("publication.json");
    return new Response(index?manifest:body,{status:index?200:status,headers:{
      "access-control-allow-origin":site,"cache-control":immutableCacheControl,
      "content-type":index?"application/json":"image/png"}});
  };
  assert.equal(await verifyManifest(digest,serve(200)),4);
  await assert.rejects(verifyManifest(sha,serve(200)));
  await assert.rejects(verifyManifest(digest,serve(200,"b")));
  await assert.rejects(verifyManifest(digest,serve(404)));
  await assert.rejects(verifyManifest(digest,serve(403)));
});

test("early checks wait for publication but never accept missing or forbidden files", async () => {
  const request = statuses => async () => new Response(null, {status:statuses.shift() ?? 404});
  const delays = [];
  const read = statuses => published("https://cdn.invalid/file", {}, request(statuses), async ms=>delays.push(ms));
  assert.equal((await read([404,503,200])).status,200);
  assert.deepEqual(delays,[750,750]);
  assert.equal((await read([403,200])).status,403);
  assert.equal((await read([])).status,404);
  assert.equal(delays.length,22);
});

test("a failed relative import blocks an otherwise valid receipt", async () => {
  const cdn="https://assets-yomiru.tsilva.eu", site="https://yomiru.tsilva.eu";
  const objects=[1,2,3,4].map(n=>{
    const key="site-assets/vite/"+sha256Of("graph")+"/assets/file"+n+"-abcd1234.js";
    return {key,url:cdn+"/"+key+"?v="+sha256Of("a"),sha256:sha256Of("a"),
      size:1,contentType:"text/javascript",cacheControl:immutableCacheControl};
  });
  const manifest=JSON.stringify({objects});
  const serve=async url=>{
    const index=url.includes("publication.json");
    return new Response(index?manifest:url.endsWith(".js")?"b":"a",{headers:{
      "access-control-allow-origin":site,"cache-control":immutableCacheControl,
      "content-type":index?"application/json":"text/javascript"}});
  };
  await assert.rejects(verifyManifest(sha256Of(manifest),serve),/Incorrect bytes/);
});
