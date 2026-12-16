import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {setTimeout as sleep} from "node:timers/promises";
import {pathToFileURL} from "node:url";
import hashes from "./cache-expressions.json" with {type:"json"};
import {registered} from "./edge.mjs";

// Exact expression fingerprints include exclusions and rule order. Unknown
// expressions require review, even when a new rule looks unrelated by name.
export function checkPolicy(site, policy) {
  for (const phase of ["request","response"]) {
    assert.equal(policy[phase].length,hashes[phase].length,"Unexpected "+phase+" rule count");
    for (const [index, rule] of policy[phase].entries()) {
      // Existing sites remain safe while the bypass is updated and then
      // eligibility is added. Never accept eligibility without the bypass.
      const prior=phase==="request" && site.host!=="demolab.tsilva.eu" &&
        (index===9 || (index===8 && policy.request[9].hash===hashes.beforeDemoLab[1])) &&
        rule.hash===hashes.beforeDemoLab[index-8];
      const migrating=phase==="request" && index===9 && rule.hash===hashes.beforeHeaderCase &&
        policy.request[8].hash===hashes.request[8] && site.host!=="demolab.tsilva.eu";
      if(!prior && !migrating)assert.equal(rule.hash,hashes[phase][index],phase+" expression or order changed at "+(index+1));
      assert(rule.active,phase+" rule disabled at "+(index+1));
    }
  }
  for(const [index,rule] of policy.request.entries()) {
    assert.equal(rule.action,"set_cache_settings");
    assert.equal(rule.cache,![6,8].includes(index),"Unexpected eligibility at "+(index+1));
    if (![1,5,9].includes(index)) continue;
    assert.equal(rule.browser,"respect_origin","Browser override at request rule "+(index+1));
    assert.equal(rule.edge,"bypass_by_default","Edge override at request rule "+(index+1));
    assert(!rule.custom,"Unreviewed cache key");
    for(const entry of rule.status||[]) {
      const lo=entry.status_code ?? entry.status_code_range?.from ?? 100;
      const hi=entry.status_code ?? entry.status_code_range?.to ?? 599;
      assert(hi<200 || lo>200,"Unexpected 200 lifetime override");
      assert(entry.value <= 0,"Unexpected status lifetime");
    }
  }
  const scumm=policy.response[0];
  assert.equal(scumm.action,"set_cache_control");
  assert.deepEqual(scumm.controls,["s-maxage"]);
  assert.deepEqual(scumm.ttl,{operation:"set",value:86400,cloudflare_only:true});
  assert.equal(site.ttl,86400,"Unreviewed HTML lifetime");
}

export function headerPolicy(site, config) {
  if(!site.config)return;
  for(const route of site.routes) {
    const headers=config.headers.filter(rule=>rule.source===route).flatMap(rule=>rule.headers);
    const values=key=>headers.filter(h=>h.key.toLowerCase()===key).map(h=>h.value);
    assert.deepEqual(values("cloudflare-cdn-cache-control"),["public, max-age="+site.ttl],"Unexpected Cloudflare-only lifetime");
    for(const cc of values("cache-control"))assert.match(cc,/^public, max-age=0, must-revalidate$/);
  }
}

export function localAdapter(caller) {
  return /^ +uses: +[.]\/[.]github\/workflows\/prebuilt-delivery[.]yml *$/m.test(caller);
}

export function coverage(site, source, purgeSource) {
  assert(source.includes("uses: "+site.purge),"Required immutable purge workflow missing");
  const urls=site.routes.map(route=>"https://"+site.host+route);
  if(site.purge.includes("/refresh-next.yml@")){
    const name=site.host.split(".")[0];
    assert(purgeSource.includes('["'+site.id+'", "'+name+'"]'));
    assert(purgeSource.includes('const files = ["https://" + site + ".tsilva.eu/"];'));
    assert.deepEqual(urls,["https://"+name+".tsilva.eu/"]);
    assert(source.includes("purge-homepage: true"),"Homepage purge disabled");
  } else {
    assert.deepEqual(JSON.parse(purgeSource.match(/const files = (\[.*\]);/)?.[1]||"null"), urls,"Purge targets differ");
  }
  assert(!purgeSource.includes("purge_everything"));
}

export function gh(path) {
  return JSON.parse(execFileSync("gh",["api","repos/"+process.env.GITHUB_REPOSITORY+"/actions/"+path],
    {timeout:12000,maxBuffer:4194304}));
}
export function ready(result,env) {
  assert(result.total_count===result.jobs.length,"Incomplete job list");
  const jobs=result.jobs.filter(j=>j.name==="cache / probe");
  assert.equal(jobs.length,1,"Missing or duplicate cache job");
  const job=jobs[0];
  assert(job.run_id===Number(env.GITHUB_RUN_ID)&&job.run_attempt===Number(env.GITHUB_RUN_ATTEMPT)&&
    job.head_sha===env.GITHUB_SHA && job.status==="in_progress","Cache probe stopped or mismatched");
  const steps=job.steps.filter(s=>s.name==="Validate policy and warm public HTML");
  assert.equal(steps.length,1);
  assert.equal(steps[0].conclusion,"success","Cache preflight incomplete");
}
export async function gate(env=process.env) {
  registered(env);
  for(let i=0;;i++){
    try {
      ready(gh("runs/"+env.GITHUB_RUN_ID+"/attempts/"+env.GITHUB_RUN_ATTEMPT+"/jobs?per_page=100"),env);
      console.log("Verified cache preflight for this promotion");
      return;
    } catch(e) {if(i===7)throw e;await sleep(1500)}
  }
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)await gate();
