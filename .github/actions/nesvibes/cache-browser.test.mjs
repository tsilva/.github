import {test} from "node:test";
import assert from "node:assert/strict";
import {PublicAssetChallenge} from "../publish-r2-assets/assets.mjs";
import {registered,warm,variants} from "../release-audit/edge.mjs";
import {cacheTarget} from "./monitor-client.mjs";
import {withCacheReader,verifyPriorPromotion} from "./cache-browser.mjs";
import {site,origin} from "./assets.mjs";

const challenged=async()=>{throw new PublicAssetChallenge("Both observations challenged")};

test("only fixed HTML probes can launch the independent reader after a double challenge",async()=>{
  let launches=0;
  const launch=async()=>{launches++;throw Error("unexpected browser")};
  const run=primary=>withCacheReader(read=>read(site+"/"),primary,launch);
  assert.equal(await run(async()=>"original"),"original");
  for(const reason of ["redirect","cookie","HTTP 403","HTTP 502","expired identity","wrong digest"]){
    const failure=Error(reason);
    await assert.rejects(run(async()=>{throw failure}),error=>error===failure);
  }
  for(const [url,extra] of [[site+"/private"],[site+"/sitemap.xml"],[origin+"/"],[site+"/?x"],
    [site+"/?x?cache_probe=1"],[site+"/",{cookie:"other"}],[site+"/",{range:"bytes=0-"}],
    [site+"/?cache_probe=1",{cookie:"cache_probe=1"}],[site+"/",{authorization:"Bearer other"}]]){
    await assert.rejects(withCacheReader(read=>read(url,extra),challenged,launch));
  }
  assert.equal(launches,0);
  assert.equal(cacheTarget(site+"/?cache_probe=1").kind,"query");
  assert.equal(cacheTarget(site+"/play/wavy",{range:"bytes=0-242"}).kind,"range");
});

test("close the isolated runtime on a failed observation",async()=>{
  let closed=0;
  const launch=async()=>({browser:{createBrowserContext:async()=>{throw Error("context failed")}},
    close:async()=>{closed++}});
  await assert.rejects(withCacheReader(read=>read(site+"/"),challenged,launch),/context failed/);
  assert.equal(closed,1);
});

test("paired prefetch never relies on the monitor for either observation",async()=>{
  const policy=registered({GITHUB_REPOSITORY:"tsilva/nesvibes",GITHUB_REPOSITORY_ID:"1185444888"});
  let reads=0,closed=0;
  const launch=async()=>({browser:{createBrowserContext:async()=>{throw Error("browser unavailable")}},
    close:async()=>{closed++}});
  await assert.rejects(withCacheReader((_,session,prefetch)=>prefetch(policy,"gha-12-1"),
    async()=>{reads++;throw Error("HTTP reader used")},launch),/browser unavailable/);
  assert.equal(reads,0);
  assert.equal(closed,1);
});

test("verification-only retries need an earlier promotion and two current hits",async()=>{
  const release="gha-12-1",env={GITHUB_RUN_ID:"12",GITHUB_RUN_ATTEMPT:"2"};
  const hit=async()=>({status:200,body:'<html data-dpl-id="gha-12-1">',headers:{
    "cache-control":"max-age=0","content-type":"text/html","cf-ray":"abc-LIS","cf-cache-status":"HIT"}});
  const baseline={release,cache:"HIT"};
  const verify=(contexts=[hit,hit],expected=release,entries=[baseline])=>
    verifyPriorPromotion({entries,contexts},site+"/",expected,env);
  assert.equal((await verify()).current.release,release);
  for(const wrong of ["gha-12-2","gha-12-3","gha-13-1","unknown"])
    await assert.rejects(verify(undefined,wrong),/earlier attempt/);
  await assert.rejects(verify(undefined,release,[baseline,{...baseline,release:"gha-11-1"}]),/baseline/);
  await assert.rejects(verify([hit]));
  await assert.rejects(verify([hit,async()=>({...await hit(),body:'<html data-dpl-id="gha-11-1">'})]),/Stale/);
  await assert.rejects(verify([async()=>{const r=await hit();r.headers["cf-cache-status"]="MISS";return r},hit]),/fresh/);
  await assert.rejects(verify([hit,async()=>({...await hit(),status:503})]),/503/);
});

// Force only the challenge signal. All responses come from the public edge.
// No GitHub identity, vault access, staging or promotion is needed for this test.
test("hosted browser verifies the public NESVibes cache probes before rollout",
  {skip:process.env.NESVIBES_PUBLIC_PROBES!=="true",timeout:150000},async()=>{
    const policy=registered({GITHUB_REPOSITORY:"tsilva/nesvibes",GITHUB_REPOSITORY_ID:"1185444888"});
    await withCacheReader(async(read,session,prefetch)=>{
      const home=await warm(await session(),site+"/");
      for(const path of [...policy.routes,...policy.samples]){
        const url=site+path;
        await warm(read,url,home.release);
        assert.equal(await variants(read,url,policy.framework),4);
        console.log(url,"4/4 browser bypasses verified");
      }
      const hit=await prefetch(policy,home.release);
      console.log("Prefetch",hit.release,hit.cache);
    },challenged);
  });
