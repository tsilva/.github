import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import sites from "./cache-sites.json" with {type:"json"};
import hashes from "./cache-expressions.json" with {type:"json"};
import {localAdapter,checkPolicy,headerPolicy,ready,coverage} from "./cache-policy.mjs";
import {registered,transition,inspectHTML,bypass,warm} from "./edge.mjs";
const site=sites.scummweb;
const env={GITHUB_REPOSITORY:"tsilva/scummweb",GITHUB_REPOSITORY_ID:site.id,GITHUB_RUN_ID:"7",GITHUB_RUN_ATTEMPT:"2",GITHUB_SHA:"abc"};
const example=()=>({
  request:hashes.request.map((hash,i)=>({hash,active:true,action:"set_cache_settings",cache:![6,8].includes(i),
    browser:"respect_origin",edge:"bypass_by_default"})),
  response:hashes.response.map(hash=>({hash,active:true,action:"set_cache_control",controls:["s-maxage"],
    ttl:{operation:"set",value:86400,cloudflare_only:true}}))
});
test("deny unregistered callers, drift, method or order changes and extra rules",()=>{
  assert.equal(registered(env),site);
  assert.throws(()=>registered({...env,GITHUB_REPOSITORY_ID:"1"}));
  for(const s of Object.values(sites))checkPolicy(s,example());
  for(const change of [
    p=>p.request.reverse(),p=>p.request.push(p.request[0]),p=>p.request[5].hash="missing-purge",
    p=>p.request[6].hash="later-bypass",p=>p.request[9].active=false,p=>p.request[1].browser="override_origin",
    p=>p.request[9].edge="override_origin",p=>p.request[1].custom=true,
    p=>p.request[9].status=[{status_code:200,value:20}],
    p=>p.response[0].ttl.value=20,p=>p.response[0].ttl.cloudflare_only=false,
  ]){
    const p=example();change(p);assert.throws(()=>checkPolicy(site,p));
  }
});
test("require exact routes and Cloudflare TTL including origin-only CV",()=>{
  const header=value=>({headers:[{source:"/",headers:[{key:"Cloudflare-CDN-Cache-Control",value}]}]});
  headerPolicy(sites["curriculum-vitae"],header("public, max-age=86400"));
  assert.throws(()=>headerPolicy(sites.yomiru,header("public, max-age=20")));
  const urls=site.routes.map(r=>"https://"+site.host+r);
  const caller="uses: "+site.purge;
  const script="const files = "+JSON.stringify(urls)+";";
  coverage(site,caller,script);
  assert.throws(()=>coverage(site,caller,script.replace("compatibility","private")));
  assert.throws(()=>coverage(site,"",script));
});
test("promotion needs a running same-attempt verifier with a completed preflight",()=>{
  const job={name:"cache / probe",run_id:7,run_attempt:2,head_sha:"abc",status:"in_progress",
    steps:[{name:"Validate policy and warm public HTML",conclusion:"success"}]};
  const result={total_count:1,jobs:[job]};
  ready(result,env);
  for(const change of [{run_id:1},{run_attempt:1},{head_sha:"mismatch"},{status:"completed"},{steps:[]}]){
    assert.throws(()=>ready({...result,jobs:[{...job,...change}]},env));
  }
  assert.throws(()=>ready({...result,total_count:2},env));
});
test("a successful purge with stale HTML or an expired baseline cannot pass",async()=>{
  const headers={"cf-cache-status":"HIT","content-type":"text/html","cache-control":"public, max-age=0, must-revalidate","cf-ray":"abc-LIS",age:"1"};
  const doc={headers,status:200,body:'<html data-dpl-id="gha-7-2">'};
  const item=inspectHTML(doc,"gha-7-2");
  const old={...item,release:"gha-6-1"};
  assert.throws(()=>inspectHTML(doc,"gha-8-1"));
  assert.throws(()=>transition(item,item,86400));
  assert.throws(()=>transition({...old,age:86400},item,86400));
  assert.throws(()=>transition({...old,pop:"MAD"},item,86400));
  assert.throws(()=>transition(old,{...item,cache:"DYNAMIC"},86400));
  for(const change of [{"cache-control":"max-age=20"},{"set-cookie":"a=b"},{"cf-mitigated":"challenge"}]){
    assert.throws(()=>inspectHTML({...doc,headers:{...headers,...change}}));
  }
  await warm(async()=>doc,"https://example.test/","gha-7-2",old);
  assert.throws(()=>bypass(doc));
  assert.throws(()=>bypass({...doc,status:403}));
  bypass({...doc,headers:{"cf-cache-status":"DYNAMIC"}});
});
test("credentialed reader is isolated and only reads the two cache phases",()=>{
  const text=readFileSync(new URL("../../workflows/cache-rules.yml",import.meta.url),"utf8");
  assert.doesNotMatch(text,/actions\/checkout|\buses:|inputs\.|purge_cache|CLOUDFLARE_CACHE_PURGE_TOKEN/);
  assert.match(text,/phase\("request"\), phase\("response"\)/);
  assert.match(text,/job_workflow_ref: "tsilva\/\.github\/\.github\/workflows\/cache-rules.yml@"/);
});

test("follow only an explicit local prebuilt caller for registered sites",()=>{
  assert.equal(localAdapter("  publish:\n    uses: ./.github/workflows/prebuilt-delivery.yml\n"),true);
  assert.equal(localAdapter("    # uses: ./.github/workflows/prebuilt-delivery.yml"),false);
  assert.equal(localAdapter("    uses: other/example/.github/workflows/prebuilt-delivery.yml@main"),false);
});
