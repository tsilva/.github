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
  response:hashes.response.map((hash,i)=>({hash,active:true,action:"set_cache_control",controls:[i===1?"no-store":"s-maxage"],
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

test("reviewed multiline policy retains provider whitespace and status exclusions",()=>{
  const policy=example();
  // These are independently verified provider digests, including internal newlines.
  const multiline=[
    ["request",1,"5575e6983ce1bcc0f2f73ea264aff84ef1f32601ab0ed87e00e5c0195696b9dc"],
    ["request",2,"a70058ab7c5b9387573586d9f224760e3f09b1d5ebdab35ca9f3caf502ba9382"],
    ["response",0,"0992b094b50eda76f475f3fe89c3acec2642d3ad55b3f00e06c46bdac0b4e8d3"],
  ];
  for (const [phase,index,digest] of multiline) policy[phase][index].hash=digest;
  policy.request[9].status=[
    {status_code_range:{from:201,to:303},value:-1},
    {status_code_range:{from:305},value:-1},
  ];
  for (const registeredSite of Object.values(sites))checkPolicy(registeredSite,policy);
  for (const [phase,index] of multiline) {
    const changed=structuredClone(policy);
    changed[phase][index].hash="unreviewed";
    assert.throws(()=>checkPolicy(site,changed),/expression or order/);
  }
  policy.request[9].status[0].status_code_range.from=200;
  assert.throws(()=>checkPolicy(site,policy),/200 lifetime/);
});

test("only the unexpired HIT at the observed location proves replacement",async()=>{
  const {replacement,paired,prepareObservers}=await import("./edge.mjs");
  const headers={"cf-cache-status":"HIT","content-type":"text/html","cache-control":"public, max-age=0, must-revalidate","cf-ray":"abc-LIS",age:"1"};
  const doc=(version,pop)=>({headers:{...headers,"cf-ray":"abc-"+pop},status:200,body:'<html data-dpl-id="'+version+'">'});
  const old="gha-8-1",next="gha-9-1";
  const first=inspectHTML(doc(old,"LIS"));
  const warm=await prepareObservers("https://example.test/",first,async()=>async()=>doc(old,"DFW"));
  assert.equal(warm.entries.length,3);
  assert.throws(()=>paired(warm.entries,inspectHTML(doc(next,"EWR")),next,86400));
  assert.throws(()=>paired(warm.entries,first,old,86400));
  assert.throws(()=>paired([{...first,age:86400}],inspectHTML(doc(next,"LIS")),next,86400));
  assert.throws(()=>paired([first,inspectHTML(doc(next,"DFW"))],inspectHTML(doc(next,"LIS")),next,86400));
  const run=()=>replacement(warm,"https://example.test/",next,86400,async()=>{});
  warm.contexts=[async()=>doc(next,"EWR"),async()=>doc(old,"DFW")];
  await assert.rejects(run());
  warm.contexts.push(async()=>doc(next,"DFW"));
  await assert.rejects(run(),/Stale response at DFW/);
  warm.contexts.shift();
  warm.contexts[0]=async()=>doc(next,"EWR");
  const {current,before}=await run();
  assert.equal(current.pop,before.pop);
  assert.equal(before.release,old);
  assert.equal(current.release,next);
});

test("only previously enrolled sites may use the prior homepage expression",()=>{
  const previous=example();
  previous.request[9].hash=hashes.beforeLLAME[1];
  for(const s of Object.values(sites)) {
    if(s===sites.llame)assert.throws(()=>checkPolicy(s,previous));
    else checkPolicy(s,previous);
  }
  previous.request[9].hash="unreviewed";
  for(const s of Object.values(sites))assert.throws(()=>checkPolicy(s,previous));
  const purge=readFileSync(new URL("../../workflows/refresh-riftburn.yml",import.meta.url),"utf8");
  coverage(sites.riftburn,"uses: "+sites.riftburn.purge,purge);
  assert.doesNotMatch(purge,/actions\/checkout|\buses:|inputs\.|purge_everything|CLOUDFLARE_CACHE_RULES_READ_TOKEN/);
  assert.match(purge,/github.repository_id == '1499240245'/);
  assert.match(purge,/github.actor_id == '26742'/);
  assert.match(purge,/\.run_attempt == \$attempt/);
  assert.match(purge,/\.conclusion == "success"/);
  assert.throws(()=>coverage(sites.riftburn,"uses: "+sites.riftburn.purge,purge.replace("riftburn.tsilva.eu","example.test")));
});

test("DemoLab requires both rules, fixed purge targets and isolated credentials",()=>{
  const old=example();
  old.request[8].hash=hashes.beforeDemoLab[0];
  for(const s of Object.values(sites))assert.throws(()=>checkPolicy(s,old));
  old.request[9].hash=hashes.beforeDemoLab[1];
  for(const s of Object.values(sites)){
    assert.throws(()=>checkPolicy(s,old));
  }
  const purge=readFileSync(new URL("../../workflows/refresh-demolab.yml",import.meta.url),"utf8");
  coverage(sites.demolab,"uses: "+sites.demolab.purge,purge);
  assert.doesNotMatch(purge,/actions\/checkout|\buses:|inputs\.|purge_everything|CLOUDFLARE_CACHE_RULES_READ_TOKEN/);
  assert.match(purge,/github.repository_id == '1497743468'/);
  assert.match(purge,/\.run_attempt == \$attempt/);
  assert.match(purge,/\.conclusion == "success"/);
});

test("LLAME requires the bypass before eligibility and its own fixed purge",()=>{
  const p=example();
  p.request[9].hash=hashes.beforeHeaderCase;
  for(const s of Object.values(sites))assert.throws(()=>checkPolicy(s,p));
  p.request[9].hash=hashes.beforeLLAME[1];
  p.request[8].hash=hashes.beforeLLAME[0];
  for(const s of Object.values(sites)){
    if(s===sites.llame)assert.throws(()=>checkPolicy(s,p));
    else checkPolicy(s,p);
  }
  p.request[9].hash=hashes.request[9];
  for(const s of Object.values(sites))assert.throws(()=>checkPolicy(s,p));
  const read=name=>readFileSync(new URL("../../workflows/"+name+".yml",import.meta.url),"utf8");
  const purge=read("refresh-llame");
  coverage(sites.llame,read("next-release"),purge);
  assert.throws(()=>coverage(sites.llame,read("next-release"),read("refresh-demolab")));
  assert.doesNotMatch(purge,/actions\/checkout|\buses:|inputs\.|purge_everything|CLOUDFLARE_CACHE_RULES_READ_TOKEN/);
  assert.match(purge,/github.repository_id == '1174573273'/);
  assert.match(purge,/\.run_attempt == \$attempt/);
  assert.match(purge,/\.conclusion == "success"/);
});

test("mixed-case requests must bypass on the wire and failed responses close their connections",async()=>{
  const {wireReader,wireVariants}=await import("./edge.mjs");
  const url="https://demolab.tsilva.eu/";
  const seen=[];
  let closed=0,broken="";
  const open=()=>({
    async read(target,headers){
      assert.equal(target,url);
      const key=Object.keys(headers)[0];
      seen.push(key);
      return {status:200,headers:{"cf-cache-status":key===broken?"HIT":"DYNAMIC"}};
    },
    close(){closed++}
  });
  await wireVariants(url,open);
  assert.deepEqual(seen,["Authorization","Range","RSC","Next-Router-Prefetch"]);
  for(const name of seen.slice()){
    broken=name;
    await assert.rejects(wireVariants(url,open),/uncached/);
  }
  assert.equal(closed,20);
  const client=wireReader();
  try {assert.throws(()=>client.read("https://example.test/"))}finally{client.close()}
});

test("persistent observations still require a fresh browser HIT and never mask stale pages",async()=>{
  const {replacement,prepareObservers}=await import("./edge.mjs");
  const old="gha-99-1",next="gha-100-1";
  const doc=(release,pop)=>({headers:{"cf-cache-status":"HIT","content-type":"text/html","cache-control":"max-age=0",
    "cf-ray":"abc-"+pop,age:"1"},status:200,body:'<html data-dpl-id="'+release+'">'});
  let current=old;
  const observer=await prepareObservers("https://example.test/",inspectHTML(doc(old,"ATL")),
    async()=>async()=>doc(current,current===old?"ATL":"DFW"),async()=>doc(current,"LIS"));
  current=next;
  const verify=()=>replacement(observer,"https://example.test/",next,86400,async()=>{});
  assert.equal((await verify()).before.pop,"LIS");
  observer.contexts=[async()=>doc(old,"DFW")];
  await assert.rejects(verify(),/Stale response/);
  observer.contexts=[async()=>{throw Error("unavailable")}];
  await assert.rejects(verify(),/Missing browser HIT/);
});

test("only the reviewed asset error transition is allowed and LLAME requires no-store", async()=>{
  const {createHash}=await import("node:crypto");
  const digest=value=>createHash("sha256").update(value).digest("hex");
  const p=example();
  const current='(http.host in {"assets-aigrounds.tsilva.eu" "assets-modelarchviz.tsilva.eu" "assets-llame.tsilva.eu"} and starts_with(http.request.uri.path, "/site-assets/") and http.response.code ge 400)';
  assert.equal(digest(current),p.response[1].hash);
  p.response[1].hash=digest(current.replace(' "assets-llame.tsilva.eu"',''));
  for(const entry of Object.values(sites)){
    if(entry===sites.llame)assert.throws(()=>checkPolicy(entry,p));
    else checkPolicy(entry,p);
  }
  p.response[1].hash=digest(current.replace("400","500"));
  for(const entry of Object.values(sites))assert.throws(()=>checkPolicy(entry,p));
  p.response[1].hash=digest(current);
  for(const controls of [[],["max-age"],["no-store","s-maxage"]]){
    p.response[1].controls=controls;
    assert.throws(()=>checkPolicy(sites.llame,p),/error cache directives/);
  }
});

test("LLAME persistent requests are restricted to its own registered homepage",async()=>{
  const {wireReader}=await import("./edge.mjs");
  assert.throws(()=>wireReader({...sites.llame}));
  assert.throws(()=>wireReader(sites.scummweb));
  const client=wireReader(sites.llame);
  try{
    for(const url of ["https://demolab.tsilva.eu/","https://llame.tsilva.eu/chat","https://llame.tsilva.eu/?v=x"])
      assert.throws(()=>client.read(url));
  }finally{client.close()}
});
