import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { changes, prior, routine, workflow } from "./scope.mjs";
import { active, ready } from "./confirm-release.mjs";
import { sha256Of, nextAddress, immutableCacheControl } from "./assets.mjs";
import { finishPublication } from "./publish.mjs";
import { cvRefresh } from "../release-audit/cache-policy.mjs";

const repo = {id:1176162073,full_name:"tsilva/aigrounds"};
const run = {repository:repo,head_repository:repo,head_sha:"a".repeat(40),head_branch:"main",
  id:11,run_attempt:1,event:"workflow_run",actor:{id:26742},triggering_actor:{login:"tsilva"},
  display_title:"Production delivery",path:workflow,status:"in_progress"};
const project = active(run,repo.full_name,"11","1",run.head_sha);
const before = {...project,deploymentId:"gha-10-1"};
const objects = p => [1,2,3].map(n=>({
  ...nextAddress("site-assets/next/_next/static/chunks/12345678"+n+".js",sha256Of("x"),p),
  size:1,sha256:sha256Of("x"),cacheControl:immutableCacheControl,
}));
const current = objects(project), old = objects(before);
const compare = {status:"ahead",merge_base_commit:{sha:"b".repeat(40)},files:[{filename:"app/view.tsx"}]};
test("unchanged immutable objects carry, changed or recreated objects are read",()=>{
  assert.equal(changes(current,old,before,"010"),"010");
  assert.equal(changes(current,[{...old[0],sha256:sha256Of("y")},old[1]],before,"000"),"101");
  assert.throws(()=>changes(current,current,before,"000"));
  assert.throws(()=>changes(current,[...old,old[0]],before,"000"));
  for (const files of [[],Array(300).fill({filename:"a"}),[{filename:"a",previous_filename:".github/a"}],[{filename:"web/vite.config.ts"}]]) {
    assert(!routine({...compare,files},compare.merge_base_commit.sha));
  }
});
test("prior evidence requires the same successful publisher, promotion and digest",()=>{
  const bytes = Buffer.from(JSON.stringify({objects:old}));
  const digest = sha256Of(bytes);
  const zip = execFileSync("python3",["-I","-c",'import sys,zipfile,io\nb=io.BytesIO()\nwith zipfile.ZipFile(b,"w") as z: z.writestr("proof.json",sys.stdin.buffer.read())\nsys.stdout.buffer.write(b.getvalue())'],
    {input:JSON.stringify({manifest:bytes.toString("base64"),mask:"111"})});
  const base = {...run,id:10,head_sha:compare.merge_base_commit.sha,conclusion:"success"};
  const jobs = ["publish / assets","publish / promote"].map(name=>({name,run_id:10,run_attempt:1,head_sha:base.head_sha,conclusion:"success"}));
  const artifacts = ["public-assets-","cdn-v1-"].map(prefix=>({name:prefix+"10-1-"+digest,
    id:7,digest:"sha256:"+sha256Of(zip),size_in_bytes:zip.length,expired:false,
    workflow_run:{id:10,head_sha:base.head_sha,head_branch:"main",repository_id:repo.id,head_repository_id:repo.id}}));
  const load = ()=>prior(project,{GITHUB_SHA:run.head_sha,GITHUB_RUN_ID:"11",GITHUB_REPOSITORY_ID:String(repo.id)},
    path=>path.includes("/workflows/") ? {workflow_runs:[run,base]} : path.startsWith("compare/") ? compare :
      path.includes("/jobs?") ? {jobs,total_count:2} : path.includes("/artifacts?") ? {artifacts,total_count:2} : zip);
  assert.deepEqual(load().objects,old);
  for(const [obj,field,bad] of [[base,"conclusion","failure"],[base,"run_attempt",2],[jobs[1],"conclusion","skipped"],
    [artifacts[1],"expired",true],[artifacts[0],"name","wrong"],[artifacts[1],"digest","sha256:"+sha256Of("wrong")]]) {
    const saved=obj[field]; obj[field]=bad; assert.throws(load); obj[field]=saved;
  }
});
test("owner verifier requires the active attempt and successful storage",()=>{
  const job = {name:"publish / assets",run_id:11,run_attempt:1,head_sha:run.head_sha,status:"in_progress",
    steps:[{name:"Publish and verify immutable storage",conclusion:"success"},{name:"Verify the exact public manifest and files",status:"in_progress"}]};
  const batch = {jobs:[job],total_count:1};
  assert(ready(run,batch));
  job.steps[0].conclusion="failure"; assert(!ready(run,batch));
  job.run_attempt=2; assert.throws(()=>ready(run,batch));
  assert.throws(()=>active(run,repo.full_name,"11","2",run.head_sha));
  assert.throws(()=>active({...run,display_title:"Audit public HTML cache"},repo.full_name,"11","1",run.head_sha));
});
test("public checks require the manifest and reject skipped writes",async()=>{
  const bytes=Buffer.from(JSON.stringify({objects:current})), digest=sha256Of(bytes);
  const stored={mode:"storage",assets:3,reused:2,uploaded:1,manifestSha256:digest,storageMs:1,writes:"010",mask:"010"};
  const seen=[];
  const request = async url=>{
    seen.push(url);
    const index=url.includes("publication.json");
    return new Response(index?bytes:"x",{headers:{"cache-control":immutableCacheControl,
      "access-control-allow-origin":project.site,"content-type":index?"application/json":current[1].contentType}});
  };
  const result=await finishPublication(bytes,stored,digest,project,assert.fail,request);
  assert.equal(result.fetched,1); assert.equal(result.carried,2);
  assert(seen.length===2 && seen.includes(current[1].url));
  await assert.rejects(finishPublication(bytes,{...stored,mask:"000"},digest,project,assert.fail,request));
});
test("the approved CV purge stays isolated from the updated publisher",()=>{
  const source = pin => ["cache-contract","cv-next","refresh-cv"].map((name,i)=>
    "  uses: tsilva/.github/.github/workflows/"+name+".yml@"+(i===2?pin:run.head_sha)).join("\n");
  const site={id:"751968666",purge:"refresh-cv.yml@same-revision"};
  const trusted="62e48784a13aab649caa93a3581aa035a0741e65";
  assert.equal(cvRefresh(site,source(trusted)).purge,"refresh-cv.yml@"+trusted);
  assert.throws(()=>cvRefresh(site,source("f".repeat(40))));
});
