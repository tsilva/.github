import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {setTimeout as sleep} from "node:timers/promises";
import {pathToFileURL} from "node:url";
import hashes from "./cache-expressions.json" with {type:"json"};
import {registered} from "./edge.mjs";

// Match the complete ordered policy. A partial rollout must not authorize
// promotion, even when the public hostname currently under test works.
// Existing sites can preflight during the ordered addition of the new host.
// The new site and daily checks always require the complete reviewed policy.
const previous = [
  ["request", 2, "a39d43dcce37d0fb0eba2726b3eefa83119e75cd99814df27584358cd6da9e6c"],
  ["request", 4, "751e26fc93e7628e0416eefc538cafa5ee49c00952aaa11cf982269e3fc878fd"]
];
const byOrigin = {cache:true, edge:"bypass_by_default"};
const requestSettings = [
  {...byOrigin, browser:"respect_origin"}, // Public versioned assets
  {cache:true, edge:"respect_origin", status:[{status_code:200,value:31536000}]}, // Runtime
  {cache:false}, // Application and page bypass, before the two exceptions
  byOrigin, // Immutable subtitles and game files
  {...byOrigin, browser:"respect_origin", status:[
    {status_code_range:{from:201,to:303},value:-1},
    {status_code_range:{from:305},value:-1},
  ]}, // Public pages only
  byOrigin, // Only Fans public JavaScript modules
];

export function checkPolicy(site, policy, transition=false) {
  assert.equal(hashes.request.length,requestSettings.length);
  const rollout = transition && site.id!=="1514899483" &&
    [0,1].some(n=>previous.every(([phase,index,hash],i)=>
      policy[phase][index]?.hash===(i<n?hashes[phase][index]:hash)));
  for(const phase of ["request","response"]){
    assert.equal(policy[phase].length,hashes[phase].length,"Unexpected "+phase+" rule count");
    for(const [index,rule] of policy[phase].entries()){
      const compatible = rollout && previous.some(([p,i])=>phase===p && index===i);
      if (!compatible) assert.equal(rule.hash,hashes[phase][index],phase+" expression or order changed at "+(index+1));
      assert.equal(rule.active,true,phase+" rule disabled at "+(index+1));
    }
  }
  for(const [index,rule] of policy.request.entries()) {
    assert.equal(rule.action,"set_cache_settings");
    assert.equal(rule.custom,false,"Unreviewed cache key");
    const expected=requestSettings[index];
    for(const setting of ["cache","edge","browser","status"]){
      assert.deepEqual(rule[setting],expected[setting],"Unexpected "+setting+" at request rule "+(index+1));
    }
  }
  assert.equal(policy.response[1].action,"set_cache_control");
  assert.deepEqual(policy.response[1].controls,["no-store"],"Unexpected error cache directives");
  const scumm=policy.response[0];
  assert.equal(scumm.action,"set_cache_control");
  assert.deepEqual(scumm.controls,["s-maxage"]);
  assert.deepEqual(scumm.ttl,{operation:"set",value:86400,cloudflare_only:true});
  assert.equal(site.ttl,86400,"Unreviewed HTML lifetime");
  return policy.request[4].hash===hashes.request[4];
}

export function headerPolicy(site, config) {
  if(!site.config)return;
  // ScummWEB's two original routes use the locked Cloudflare response rule.
  const paths=site.id==="1194484994" ? [] : site.routes;
  for(const route of [...paths,...(site.pageSources ?? [])]) {
    const headers=config.headers.filter(rule=>rule.source===route).flatMap(rule=>rule.headers);
    const values=key=>headers.filter(h=>h.key.toLowerCase()===key).map(h=>h.value);
    assert.deepEqual(values("cloudflare-cdn-cache-control"),["public, max-age="+site.ttl],"Unexpected Cloudflare-only lifetime");
    if(site.id==="1514899483")assert.deepEqual(values("cache-control"),["public, max-age=0, must-revalidate"]);
    for(const cc of values("cache-control"))assert.match(cc,/^public, max-age=0, must-revalidate$/);
  }
}

export function localAdapter(caller) {
  return /^ +uses: +[.]\/[.]github\/workflows\/prebuilt-delivery[.]yml *$/m.test(caller);
}

// Keep the isolated reader pinned while the caller and cache contract advance together.
export function nextPublisher(site, caller) {
  assert(["1176162073","1253290016","1174573273"].includes(site.id));
  const refs = [...caller.matchAll(/^    uses: tsilva\/\.github\/\.github\/workflows\/(next-release|broker-next|cache-contract)\.yml@([^\s]+) *$/gm)];
  const publisher = refs[1]?.[1];
  assert(["next-release","broker-next"].includes(publisher));
  assert.deepEqual(refs.map(m=>m[1]),["cache-contract",publisher]);
  for (const ref of refs) assert.match(ref[2],/^[a-f0-9]{40}$/);
  if (publisher==="broker-next") assert.equal(refs[0][2],refs[1][2],"Mixed broker and cache revisions");
  return {publisher,pin:refs[1][2]};
}

export function cvRefresh(site, caller) {
  assert.equal(site.id,"751968666");
  const matches = [...caller.matchAll(/^ +uses: tsilva\/\.github\/\.github\/workflows\/(cache-contract|cv-next|broker-cv|refresh-cv)\.yml@([^\s]+) *$/gm)];
  for (const ref of matches) assert.match(ref[2],/^[a-f0-9]{40}$/);
  const pins=Object.fromEntries(matches.map(m=>[m[1],m[2]]));
  const publisher=pins["broker-cv"] ? "broker-cv" : "cv-next";
  assert.deepEqual(matches.map(m=>m[1]).sort(),["cache-contract",publisher,"refresh-cv"].sort());
  assert(pins["cache-contract"]===pins[publisher] &&
    ([pins[publisher],"62e48784a13aab649caa93a3581aa035a0741e65"].includes(pins["refresh-cv"]) ||
     (publisher==="broker-cv" && pins["refresh-cv"]==="d0659520b3a49cd14c52652eb5e9acec8b1e7a2e")),"Mixed CV delivery revisions");
  return {...site, purge:site.purge.replace("@same-revision","@"+pins["refresh-cv"])};
}

export function demoRefresh(site, caller) {
  assert.equal(site.id,"1497743468");
  const refs = [...caller.matchAll(/^ +uses: tsilva\/\.github\/\.github\/workflows\/(cache-contract|refresh-demolab)\.yml@([0-9a-f]{40}) *$/gm)];
  assert.deepEqual(refs.map(m=>m[1]).sort(),["cache-contract","refresh-demolab"]);
  const pins=Object.fromEntries(refs.map(m=>[m[1],m[2]]));
  // Keep the isolated purge reader on its approved OIDC revision as the verifier evolves.
  assert([pins["cache-contract"],"1a542d746fd5040cb46967e908fb375451a2da38"].includes(pins["refresh-demolab"]),
    "Unapproved DemoLab purge revision");
  return {...site, purge:site.purge.replace("@same-revision","@"+pins["refresh-demolab"])};
}

export function hostnameCoverage(site, caller) {
  if(site.id==="1185444888"){
    const refs=[...caller.matchAll(/^    uses: tsilva\/\.github\/\.github\/workflows\/(nesvibes-cache|nesvibes|refresh-public-pages)\.yml@([0-9a-f]{40}) *$/gm)];
    assert.deepEqual(refs.map(m=>m[1]),["nesvibes-cache","nesvibes","refresh-public-pages","nesvibes-cache"]);
    assert.equal(new Set(refs.map(m=>m[2])).size,1);
    assert(caller.includes("\n  invalidate:\n    needs: publish\n") && caller.includes("\n  verify-pages:\n    needs: invalidate\n"));
    assert(caller.indexOf(refs[2][0])>caller.indexOf("\n  invalidate:") &&
      caller.lastIndexOf(refs[3][0])>caller.indexOf("\n  verify-pages:"));
    return;
  }
  const pattern=/^    uses: tsilva\/\.github\/\.github\/workflows\/(cache-contract|refresh-public-pages)\.yml@([0-9a-f]{40}) *$/gm;
  const refs=[...caller.matchAll(pattern)];
  assert.deepEqual(refs.map(m=>m[1]),["cache-contract","refresh-public-pages"]);
  assert.equal(refs[0][2],refs[1][2],"Mismatched cache and hostname purge pins");
  const block=caller.slice(caller.indexOf("\n  invalidate:\n"));
  assert(block.startsWith("\n  invalidate:\n    needs: publish\n") && block.includes(refs[1][0]),
    "Missing post-publish hostname invalidation for "+site.host);
}

export function coverage(site, source, purgeSource) {
  assert(source.includes("uses: "+site.purge),"Required immutable purge workflow missing");
  const urls=site.routes.map(route=>"https://"+site.host+route);
  const hostnames={"1185444888":"nesvibes","1238743750":"modelviz","1228841811":"embeddingviz",
    "1126848827":"demosim","1166859429":"minariviz","1172540229":"dedrive","1252573192":"waxon","1176180208":"aipit","1501986294":"dontflinch"};
  if(Object.hasOwn(hostnames,site.id)){
    const name=hostnames[site.id];
    assert.equal(site.host,name+".tsilva.eu");
    assert(purgeSource.includes('["'+site.id+'", "'+name+'"]'));
    assert(purgeSource.includes('const hosts = [site + ".tsilva.eu"];'));
    assert(purgeSource.includes('await request(endpoint, secret.secretValue, { hosts })'));
    assert(!purgeSource.includes("const files ="));
  } else if(site.id==="751968666"){
    assert.equal(site.host,"www.tsilva.eu");
    assert(purgeSource.includes('const hosts = ["www.tsilva.eu"];'),"Invalid CV purge scope");
    assert(purgeSource.includes("await request(endpoint, secret.secretValue, { hosts });"));
    assert(!purgeSource.includes("const files ="));
  } else if(site.id==="1499240245"){
    assert.equal(site.host,"riftburn.tsilva.eu");
    assert(purgeSource.includes('const hosts = ["riftburn.tsilva.eu"];'),"Invalid Riftburn purge scope");
    assert(purgeSource.includes("await request(endpoint, secret.secretValue, { hosts });"));
    assert(!purgeSource.includes("const files ="));
  } else if(site.id==="1497743468"){
    assert.equal(site.host,"demolab.tsilva.eu");
    assert(purgeSource.includes('const hosts = ["demolab.tsilva.eu"];'),"Invalid DemoLab purge scope");
    assert(purgeSource.includes("await request(endpoint, secret.secretValue, { hosts });"));
    assert(!purgeSource.includes("const files ="));
  } else if(site.purge.includes("/refresh-next.yml@")){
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
