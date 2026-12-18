import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {appendFileSync,lstatSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {pathToFileURL} from "node:url";

const repo="tsilva/yomiru";
const origin="https://yomiru.tsilva.eu";
const cdn="https://assets-yomiru.tsilva.eu";
const digestOf=bytes=>createHash("sha256").update(bytes).digest("hex");

function ownerRun(run) {
  return run.repository?.full_name===repo && run.repository.id===1462854175 &&
    run.head_repository?.full_name===repo && run.head_repository.id===1462854175 &&
    run.actor?.id===26742 && run.triggering_actor?.id===26742 &&
    run.head_branch==="main" && run.event==="workflow_dispatch";
}

export function evidence(version,get) {
  assert.match(version,/^gha-[1-9]\d*-[1-9]\d*$/);
  const [,id,attempt]=version.split("-");
  const run=get("runs/"+id+"/attempts/"+attempt);
  const sha=run.head_sha;
  assert(ownerRun(run) && String(run.id)===id && String(run.run_attempt)===attempt &&
    /^[a-f0-9]{40}$/.test(sha) && run.display_title==="Release Yomiru "+sha &&
    run.path===".github/workflows/production-delivery.yml","Unexpected promoted Vite run");
  // Use the successful job in the promoted attempt, never another dispatch,
  // a pre-verification artifact, or a cache hit on its own.
  const {jobs,total_count}=get("runs/"+id+"/attempts/"+attempt+"/jobs?per_page=100");
  assert(jobs.length===total_count,"Incomplete release job list");
  const publishers=jobs.filter(j=>j.name==="publish / publish-assets / publish");
  const job=publishers[0];
  const proof=publishers.length===1 && job.run_id===run.id && job.run_attempt===run.run_attempt &&
    job.head_sha===sha && job.status==="completed" && job.conclusion==="success" ?
    job.steps.filter(s=>s.name.startsWith("Verify public CDN ")) : [];
  const step=proof[0];
  const digest=proof.length===1 && step.status==="completed" && step.conclusion==="success" ?
    /^Verify public CDN ([a-f0-9]{64})$/.exec(step.name)?.[1] : "";
  return {sha,version,digest:digest || ""};
}

export async function requireVerifiedManifest(version,sha,digest,get,pause=ms=>new Promise(r=>setTimeout(r,ms))) {
  assert.match(digest,/^[0-9a-f]{64}$/);
  for(let i=0;i<4;i++) {
    const found=evidence(version,get);
    assert.equal(found.sha,sha,"Wrong release commit");
    if(found.digest) {
      assert.equal(found.digest,digest,"Wrong hosted verification digest");
      return;
    }
    if(i<3) await pause(1000*(i+1));
  }
  throw Error("Missing successful hosted CDN verification");
}

export async function readDailyManifest(url,version,env=process.env,request=fetch,load=()=>{
  const path=join(env.RUNNER_TEMP,"yomiru-release-assets","publication.json");
  const stat=lstatSync(path);
  assert(stat.isFile() && stat.size<=1048576);
  return readFileSync(path);
}) {
  const digest=new URL(url).searchParams.get("v");
  assert.match(digest,/^[0-9a-f]{64}$/);
  assert.equal(url,cdn+"/site-assets/"+digest+"/publication.json?v="+digest);
  const response=await request(url,{headers:{Origin:origin},redirect:"error",signal:AbortSignal.timeout(15000)});
  let bytes;
  if(response.status===403 && response.headers.get("cf-mitigated")==="challenge") {
    assert(env.GITHUB_REPOSITORY===repo && env.CACHE_VERSION===version &&
      env.CACHE_DIGEST===digest && env.CACHE_HIT==="true","Missing promoted manifest receipt");
    bytes=load();
    console.log("Matched hosted release verification for challenged manifest",version);
  } else {
    assert.equal(response.status,200,"Unexpected manifest status");
    assert.equal(response.headers.get("access-control-allow-origin"),origin);
    bytes=Buffer.from(await response.arrayBuffer());
  }
  assert.equal(digestOf(bytes),digest,"Wrong manifest digest");
  return bytes.toString("utf8");
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  assert.equal(process.env.GITHUB_REPOSITORY,repo);
  const {gh}=await import("./cache-policy.mjs");
  const result=evidence(process.argv[2],gh);
  for(const key of ["sha","version","digest"])appendFileSync(process.env.GITHUB_OUTPUT,key+"="+result[key]+"\n");
}
