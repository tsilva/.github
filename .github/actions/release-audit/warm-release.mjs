import assert from "node:assert/strict";
import {appendFileSync,readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {registered,browserCheck} from "./edge.mjs";
import {inspect,get} from "./verify/wait.mjs";
import {warmPages,readDocument} from "./warm-pages.mjs";

export async function release(site,event,read) {
  const run=event.workflow_run;
  assert(event.action==="completed" && run.conclusion==="success" &&
    run.path===".github/workflows/production-delivery.yml" &&
    run.head_branch==="main" && run.head_repository.full_name===process.env.GITHUB_REPOSITORY &&
    String(run.head_repository.id)===site.id &&
    ["workflow_dispatch","workflow_run"].includes(run.event));
  const {id,run_attempt,head_sha}=run;
  assert(Number.isSafeInteger(id) && id>0 && Number.isSafeInteger(run_attempt) && run_attempt>0 &&
    /^[a-f0-9]{40}$/.test(head_sha));
  if(event.workflow_run.head_sha!==process.env.GITHUB_SHA && process.env.GITHUB_SHA){
    console.log("Skipping superseded release.");
    return;
  }
  const jobs=await read("runs/"+id+"/attempts/"+run_attempt+"/jobs?per_page=100");
  assert(jobs.jobs.length===jobs.total_count);
  // A successful configuration sync, staging run or documentation-only
  // change is not a deployment. Never warm such runs.
  if(!jobs.jobs.some(j=>j.name.endsWith("publish / promote") && j.conclusion==="success"))return;
  const version=await inspect({run:id,attempt:run_attempt,sha:head_sha,hostnamePurge:!!site.pageSources},read);
  assert(version,"Missing matching promotion or purge");
  return version;
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const env=process.env;
  const site=registered(env);
  if(process.argv[2]==="evidence"){
    const version=await release(site,JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,"utf8")),get);
    if(version)appendFileSync(env.GITHUB_OUTPUT,"version="+version+"\n");
    else console.log("No successful promotion to warm.");
  }else{
    assert.equal(process.argv[2],"warm");
    const {hits,total,retired,failures}=await browserCheck((read,session,browser)=>
      warmPages(site,env.VERSION,(url,signal)=>readDocument(browser,site,url,signal)));
    const summary=site.host+" "+env.VERSION+" "+hits+"/"+total+
      " warm HTML HITs with preconnect checks on application pages.";
    console.log(summary);
    appendFileSync(env.GITHUB_STEP_SUMMARY,summary+"\n");
    if(retired)console.log("::warning::Refresh the curated page list. Retired entries "+retired);
    assert.equal(failures.length,0,"Unverified pages: "+failures.join(", "));
  }
}
