import test from "node:test";
import assert from "node:assert/strict";
import { renderWorker as next } from "./next-worker.mjs";
import { renderWorker as images } from "./dontflinch-worker.mjs";
import { projectFor } from "./projects.mjs";
import { nextType, projectNextType } from "./assets.mjs";

const sha="a".repeat(40);
const load=source=>import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
const env=(name,id)=>({
  GITHUB_REPOSITORY:"tsilva/"+name, GITHUB_REPOSITORY_ID:id,
  GITHUB_REF:"refs/heads/main", GITHUB_SHA:sha, GITHUB_RUN_ID:"1", GITHUB_RUN_ATTEMPT:"1",
  GITHUB_WORKFLOW_REF:"tsilva/"+name+"/.github/workflows/production-delivery.yml@refs/heads/main",
  GITHUB_EVENT_NAME:"workflow_run",
});
test("public Next publishers trust only their caller and the broker revision",async()=>{
  for (const [name,id] of Object.entries({"demosim":"1126848827","minariviz":"1166859429","dedrive":"1172540229","waxon":"1252573192","aipit":"1176180208"})) {
    const project=projectFor(env(name,id));
    assert.equal(project.cdn,"https://assets-"+name+".tsilva.eu");
    assert.throws(()=>projectFor(env(name,"1")));
    await assert.rejects(next(name,sha,"transition"));
    const source=await next(name,sha,"broker");
    assert(source.includes("broker-next.yml@"+sha) && source.includes(id) && source.includes(project.publisher));
    assert(!source.includes("next-release.yml"));
    const worker=await load(source);
    for (const [file, type] of [
      ["pyramid.2tdpa8qa08iuy.png","image/png"],["sorbet.f0248a3c.webp","image/webp"],
      ["private.2tdpa8qa08iuy.png",null],["pyramid.2tdpa8qa08iuy.webp",null],["sorbet.webp",null],
    ]) {
      const key = "site-assets/next/_next/static/media/" + file;
      const expected = name === "demosim" ? type : null;
      assert.equal(worker.nextType(key),expected);
      assert.equal(projectNextType(key,"tsilva/"+name),expected);
    }
    for(const font of ["geist_mono_latin_400_700.p.2uq1z72n_bhro.woff2","geist_latin_400_700.p.3hx9oux06s_ai.woff2","InterVariable_latin-s.p.1d7f-fbgqktro.woff2","private.p.1d7f-fbgqktro.woff2"]){
      const key="site-assets/next/_next/static/media/"+font;
      assert.equal(worker.nextType(key),nextType(key));
      assert.equal(nextType(key),font.startsWith("private")?null:"font/woff2");
    }
  }
});
test("owner-only image publisher rejects wrong events, objects and MIME types",async()=>{
  const caller=env("dontflinch","1501986294");
  assert.throws(()=>projectFor(caller));
  const project=projectFor({...caller,GITHUB_EVENT_NAME:"workflow_dispatch",GITHUB_ACTOR_ID:"26742",GITHUB_TRIGGERING_ACTOR:"tsilva"});
  const worker=await load(await images());
  for(const [name,type] of [["private.png","image/png"],["logo.png","image/webp"]]){
    const request=new Request(project.publisher+"/site-assets/"+"b".repeat(64)+"/"+name,{
      method:"PUT",body:"x",headers:{Authorization:"Bearer fixture","content-length":"1","content-type":type,"cache-control":"public, max-age=31536000, immutable"}});
    assert.equal((await worker.serve(request,{},async()=>true)).status,400);
  }
});
