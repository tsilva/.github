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
  const path="public-asset-receipt.yml";
  const {workflow_runs:runs}=get("workflows/"+path+"/runs?event=workflow_dispatch&status=success&head_sha="+sha+"&per_page=100");
  const prefixes=["R2 "+id+"-"+attempt+" ","R2 "+id+" "];
  const receipts=runs.filter(r=>ownerRun(r) && r.head_sha===sha && r.conclusion==="success" &&
    r.path===".github/workflows/"+path && prefixes.some(p=>r.display_title.startsWith(p)));
  const digests=new Set(receipts.map(r=>r.display_title.split(" ").at(-1)));
  // A run can have multiple attempts. The artifact and browser must match
  // the exact promoted attempt, even if a different attempt has a receipt.
  const artifacts=get("runs/"+id+"/artifacts?per_page=100").artifacts;
  const key="yomiru-public-assets-"+sha+"-"+attempt+"-";
  const matching=artifacts.filter(a=>a.name.startsWith(key)).map(a=>a.name.slice(key.length))
    .filter(s=>/^[0-9a-f]{64}-(true|false)$/.test(s)).map(s=>s.slice(0,64));
  if (matching.length) {
    assert.equal(matching.length,1,"Ambiguous promoted manifest");
    return {sha,version,digest:digests.has(matching[0])?matching[0]:""};
  }
  // Old artifacts expire. A single receipt for a first-attempt promotion
  // can still authorize its exact bytes while the public index is retained.
  const digest=attempt==="1" && digests.size===1?[...digests][0]:"";
  return {sha,version,digest:/^[0-9a-f]{64}$/.test(digest)?digest:""};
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
    console.log("Matched independent owner verification for challenged manifest",version);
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
