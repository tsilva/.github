import test from "node:test";
import assert from "node:assert/strict";
import {projectFor} from "./projects.mjs";
import {validateAddress} from "./publish.mjs";
import {onlyFans,bundleDigest,bundleType,validateBundle} from "./unfinished/policy.mjs";
import {publisher} from "./unfinished/worker.mjs";

test("Only Fans restricts the publisher to an exact owner dispatch and pin",async()=>{
  const env = {GITHUB_REPOSITORY_ID:"1514899483",GITHUB_REPOSITORY:"tsilva/onlyfans",
    GITHUB_EVENT_NAME:"workflow_dispatch",GITHUB_ACTOR_ID:"26742",GITHUB_TRIGGERING_ACTOR:"tsilva",
    GITHUB_WORKFLOW_REF:"tsilva/onlyfans/.github/workflows/production-delivery.yml@refs/heads/main",
    GITHUB_REF:"refs/heads/main",GITHUB_RUN_ID:"1",GITHUB_RUN_ATTEMPT:"1",GITHUB_SHA:"a".repeat(40)};
  assert.equal(projectFor(env).publisher,onlyFans.publisher);
  for(const field of ["GITHUB_ACTOR_ID","GITHUB_TRIGGERING_ACTOR","GITHUB_WORKFLOW_REF",
    "GITHUB_REPOSITORY","GITHUB_RUN_ATTEMPT","GITHUB_EVENT_NAME"]) {
    assert.throws(()=>projectFor({...env,[field]:field==="GITHUB_EVENT_NAME"?"workflow_run":"2"}));
  }
  const pin="b".repeat(40);
  const worker=await publisher("onlyfans",pin);
  assert(worker.includes("onlyfans-assets.yml@"+pin) && worker.includes("1514899483"));
  assert(worker.includes('claims.run_attempt === "1"') && !worker.includes('"workflow_run"'));
  const api=await import("data:text/javascript;base64,"+Buffer.from(worker).toString("base64"));
  assert.equal((await api.serve(new Request(onlyFans.publisher+"/check",{method:"POST"}),{})).status>=400,true);
});

test("Only the complete interface graph is eligible for publication",()=>{
  const files=["play.js","neoprint.js","crowd.css",...["allocation","fans","layout","motion","resolution","speech","world"].map(n=>n+".mjs"),
    "art/of.png","art/share.png",
    ...["eye","hand","hat","sky","sky-portrait","soot","title","title-750","title-1125"].map(n=>"art/"+n+".webp")];
  const sha256="d".repeat(64);
  const prefix="site-assets/bundle/"+bundleDigest(files.map(name=>({name,sha256})))+"/";
  const objects=files.map(name=>({key:prefix+name,sha256}));
  validateBundle(objects,onlyFans);
  for (const {key} of objects) {
    const contentType=bundleType(onlyFans.repository,key);
    assert(contentType);
    validateAddress({key,sha256,url:onlyFans.cdn+"/"+key,size:1,contentType,cacheControl:""},onlyFans);
  }
  assert.throws(()=>validateBundle(objects.slice(1),onlyFans));
  assert.throws(()=>validateBundle([...objects.slice(1),objects[1]],onlyFans));
  assert.throws(()=>validateBundle(objects.map(item=>({...item,sha256:"c".repeat(64)})),onlyFans));
  for (const name of ["catalogue.json","art/private.webp","art/title-375.webp","art/private.png","art/share.webp","play.js.map","index.html","../play.js"])
    assert.equal(bundleType(onlyFans.repository,prefix+name),null);
});
