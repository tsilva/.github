import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {renderWorker} from "./turbotoot-worker.mjs";
import {projectFor} from "./projects.mjs";

const env = {
  GITHUB_REPOSITORY:"tsilva/turbotoot", GITHUB_REPOSITORY_ID:"1520966559",
  GITHUB_ACTOR_ID:"26742", GITHUB_TRIGGERING_ACTOR:"tsilva", GITHUB_EVENT_NAME:"workflow_dispatch",
  GITHUB_REF:"refs/heads/main", GITHUB_RUN_ATTEMPT:"1", GITHUB_RUN_ID:"1", GITHUB_SHA:"a".repeat(40),
  GITHUB_WORKFLOW_REF:"tsilva/turbotoot/.github/workflows/production-delivery.yml@refs/heads/main",
};
const project=projectFor(env);
test("Turbo Toot requires the same owner dispatch for build and publication",()=>{
  const script=fileURLToPath(new URL("../r2-prebuilt/identity.sh",import.meta.url));
  const resolve=overrides=>spawnSync("bash",[script],{env:{PATH:process.env.PATH,...env,...overrides}});
  assert.equal(JSON.parse(resolve({}).stdout).project,"turbotoot");
  for (const change of [{GITHUB_RUN_ATTEMPT:"2"},{GITHUB_REPOSITORY:"tsilva/other"},
    {GITHUB_REF:"refs/heads/dev"},{GITHUB_ACTOR_ID:"1"},{GITHUB_EVENT_NAME:"workflow_run"},
    {GITHUB_TRIGGERING_ACTOR:"other"},{GITHUB_WORKFLOW_REF:"wrong"}]) {
    assert.throws(()=>projectFor({...env,...change}));
    assert.notEqual(resolve(change).status,0);
  }
});
test("only immutable, approved game assets and the publication manifest can be stored",async()=>{
  const source=await renderWorker();
  assert(source.includes(project.publisher) && !source.includes("yomiru"));
  const worker=await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
  const digest=createHash("sha256").update("x").digest("hex");
  const bucket=new Map();
  const storage={
    async head(key){return bucket.get(key);},
    async put(key,data,options){
      assert.equal(options.onlyIf.get("If-None-Match"),"*");
      if(bucket.has(key)) return null;
      bucket.set(key,{size:data.byteLength,httpMetadata:options.httpMetadata,checksums:{sha256:Buffer.from(options.sha256,"hex")}});
      return {};
    }
  };
  async function put(file,type,body="x",allow=true){
    const req=new Request(project.publisher+"/site-assets/"+digest+"/"+file,{method:"PUT",body,headers:{
      "Content-Type":type,"Content-Length":String(body.length),Authorization:"Bearer fixture","X-Asset-SHA256":digest}});
    return (await worker.serve(req,storage,async()=>allow)).status;
  }
  assert.equal(await put("game.js","text/javascript","x",false),401);
  assert.equal(await put("game.js","text/javascript","y"),422);
  for(const [name,type] of [["game.js.map","application/json"],["other.js","text/javascript"],
    ["private/game.js","text/javascript"],["race.mp3","audio/wav"],["index.html","text/plain"]]) {
    assert.equal(await put(name,type),400);
  }
  assert.equal(bucket.size,0);
  for(const [name,type] of [["game.js","text/javascript"],["game.css","text/css"],
    ["lilita-one.woff2","font/woff2"],["nunito.woff2","font/woff2"],["race.mp3","audio/mpeg"],
    ["farts.wav","audio/wav"],["publication.json","application/json"]]) {
    assert.equal(await put(name,type),201);
    assert.equal(await put(name,type),204);
  }
  assert.equal(bucket.size,7);
});
