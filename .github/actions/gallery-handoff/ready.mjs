import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {appendFileSync} from "node:fs";
import {setTimeout as sleep} from "node:timers/promises";
import {pathToFileURL} from "node:url";

export function handoff({run,attempt,sha},get) {
  const result=get("attempts/"+attempt+"/jobs?per_page=100");
  assert(result.total_count<=100,"Too many release jobs");
  if(result.total_count!==result.jobs.length)return;
  const jobs=result.jobs.filter(j=>j.name==="publish / prepare / prepare");
  assert(jobs.length<=1,"Ambiguous preparation");
  const job=jobs[0];
  if(!job)return;
  assert(job.run_id===run && job.run_attempt===attempt && job.head_sha===sha,"Mismatched preparation");
  if(job.status!=="completed")return;
  assert.equal(job.conclusion,"success","Packaging did not succeed");
  const assets=get("artifacts?per_page=100");
  assert(assets.total_count<=100,"Too many release artifacts");
  if(assets.total_count!==assets.artifacts.length)return;
  const prefix="gallery-assets-"+run+"-"+attempt+"-";
  const matches=assets.artifacts.filter(a=>a.name.startsWith(prefix));
  if(!matches.length)return;
  assert.equal(matches.length,1,"Ambiguous public artifact");
  const [a]=matches,source=a.workflow_run;
  const manifest=a.name.slice(prefix.length);
  assert(source.id===run && source.head_sha===sha && source.head_branch==="main" &&
    source.repository_id===1497743468 && source.head_repository_id===1497743468 &&
    a.expired===false && a.size_in_bytes>0 && Number.isSafeInteger(a.id) && a.id>0 &&
    /^[a-f0-9]{64}$/.test(manifest) && /^sha256:[a-f0-9]{64}$/.test(a.digest),"Unverified public artifact");
  return {artifact:a.id,manifest};
}

async function main(env) {
  assert(env.GITHUB_REPOSITORY==="tsilva/demolab" && env.GITHUB_REPOSITORY_ID==="1497743468" &&
    env.GITHUB_REF==="refs/heads/main" &&
    env.GITHUB_WORKFLOW_REF==="tsilva/demolab/.github/workflows/production-delivery.yml@refs/heads/main");
  const id={run:Number(env.GITHUB_RUN_ID),attempt:Number(env.GITHUB_RUN_ATTEMPT),sha:env.GITHUB_SHA};
  assert([id.run,id.attempt].every(x=>Number.isSafeInteger(x)&&x>0) && /^[a-f0-9]{40}$/.test(id.sha));
  const get=path=>JSON.parse(execFileSync("gh",["api","repos/tsilva/demolab/actions/runs/"+id.run+"/"+path],
    {encoding:"utf8",timeout:10000,maxBuffer:4194304}));
  const start=Date.now();
  while(Date.now()-start<180000){
    const ready=handoff(id,get);
    if(ready){
      appendFileSync(env.GITHUB_OUTPUT,"artifact="+ready.artifact+"\nmanifest="+ready.manifest+"\n");
      console.log("Matched successful gallery preparation after",Date.now()-start,"ms");
      return;
    }
    await sleep(Date.now()-start<30000?1100:3500);
  }
  throw Error("No matching completed gallery handoff");
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)await main(process.env);
