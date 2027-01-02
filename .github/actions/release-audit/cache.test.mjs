import test from "node:test";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import sites from "./cache-sites.json" with {type:"json"};
import hashes from "./cache-expressions.json" with {type:"json"};
import {nextPublisher,cvRefresh,demoRefresh,hostnameCoverage,localAdapter,checkPolicy,headerPolicy,ready,coverage} from "./cache-policy.mjs";
import {onlyFansBaseline,registered,transition,inspectHTML,bypass,warm,verifyRiftburnOrigin} from "./edge.mjs";
const site=sites.scummweb;
const env={GITHUB_REPOSITORY:"tsilva/scummweb",GITHUB_REPOSITORY_ID:site.id,GITHUB_RUN_ID:"7",GITHUB_RUN_ATTEMPT:"2",GITHUB_SHA:"abc"};
const example=()=>({
  request:[
    {cache:true,edge:"bypass_by_default",browser:"respect_origin"},
    {cache:true,edge:"respect_origin",status:[{status_code:200,value:31536000}]},
    {cache:false},
    {cache:true,edge:"bypass_by_default"},
    {cache:true,edge:"bypass_by_default",browser:"respect_origin",status:[
      {status_code_range:{from:201,to:303},value:-1},
      {status_code_range:{from:305},value:-1},
    ]},
    {cache:true,edge:"bypass_by_default"},
  ].map((settings,i)=>({...settings,hash:hashes.request[i],active:true,action:"set_cache_settings",custom:false})),
  response:[
    {controls:["s-maxage"],ttl:{operation:"set",value:86400,cloudflare_only:true}},
    {controls:["no-store"]},
  ].map((settings,i)=>({...settings,hash:hashes.response[i],active:true,action:"set_cache_control"})),
});
test("deny unregistered callers, drift, method or order changes and extra rules",()=>{
  assert.equal(registered(env),site);
  assert.throws(()=>registered({...env,GITHUB_REPOSITORY_ID:"1"}));
  for(const s of Object.values(sites))checkPolicy(s,example());
  for(const change of [
    p=>p.request.reverse(),p=>p.request.push(p.request[0]),p=>p.request[4].hash="missing-purge",
    p=>p.request[2].cache=true,p=>p.request[2].active=false,p=>p.request[4].browser="override_origin",
    p=>p.request[0].edge="override_origin",p=>p.request[3].custom=true,
    p=>p.request[4].status[0].status_code_range.from=200,
    p=>p.request[4].status.pop(),p=>p.request[4].status[1].value=86400,
    p=>p.request[1].status[0].status_code=404,p=>p.request[1].status[0].value=0,
    p=>p.request[3].browser="override_origin",p=>p.request[2].edge="respect_origin",
    p=>p.response[0].ttl.value=20,p=>p.response[0].ttl.cloudflare_only=false,
  ]){
    const p=example();change(p);assert.throws(()=>checkPolicy(site,p));
  }
});
test("require the scoped Only Fans module rule after the public page rule",()=>{
  const expression='(http.host eq "assets-onlyfans.tsilva.eu" and http.request.method in {"GET" "HEAD"} and http.request.uri.path strict wildcard "/site-assets/bundle/*/*.mjs" and not (http.request.uri.path strict wildcard "/site-assets/bundle/*/*/*") and http.request.uri.query eq "" and http.cookie eq "" and not any(lower(http.request.headers.names[*])[*] eq "authorization"))';
  assert.equal(hashes.request[5],createHash("sha256").update(expression).digest("hex"));
  for (const change of [
    p=>p.request.pop(),
    p=>p.request[5].hash=p.request[3].hash,
    p=>p.request[5].active=false,
    p=>p.request[5].edge="respect_origin",
    p=>p.request[5].custom=true,
  ]) {
    const policy=example();
    change(policy);
    assert.throws(()=>checkPolicy(sites["curriculum-vitae"],policy));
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

test("reject previous, partial and reordered policies for every registered caller",()=>{
  const legacy=[
    "3132c8199705ab74b36c646398dd5547aa3eff98fc0e36bd14d27f33b7ef53d7",
    "5575e6983ce1bcc0f2f73ea264aff84ef1f32601ab0ed87e00e5c0195696b9dc",
    "a70058ab7c5b9387573586d9f224760e3f09b1d5ebdab35ca9f3caf502ba9382",
    "4ec5db3acb11cb831645d8804000c726748625fded0a936b0d7709a7dfe2bb17",
    "3b2ade5a0a50122c9f7b36bac0a3a5dcc357a718a45316ffaf31314118269c21",
    "b2eb11e2c2b954306e1446984f3fc00ae401f3c9792e03b31e862fa9a8ed3388",
    "e8220121787b353b68ec8d20b8d5877f630ca304e17777ca379217f002dc3311",
    "625b296b6d170d80466a3fdd374488bb008a5e2be0b3024ce65860f8160354b5",
    "a60a197caca77b03b2299dc414aeed731db0f049c3f49b9265080be1ea7c9216",
    "903a01d0c8cc8021d55f901c52d90e9be9d10a6105aa70c8e0ac32b2bba296ec"
];
  assert.equal(hashes.request.length,6);
  assert.equal(hashes.request[1],legacy[4],"Preserve the one-year runtime exception");
  assert.equal(hashes.response[0],"0992b094b50eda76f475f3fe89c3acec2642d3ad55b3f00e06c46bdac0b4e8d3");
  for(const s of Object.values(sites)){
    const old=example();
    old.request=legacy.map(hash=>({hash}));
    assert.throws(()=>checkPolicy(s,old),/rule count/);
    for(const [i,index] of [1,4,6,7,9].entries()){
      const changed=example();
      if(i===1)continue;
      changed.request[i].hash=legacy[index];
      assert.throws(()=>checkPolicy(s,changed),/expression or order/);
    }
    const misplaced=example();
    [misplaced.request[2],misplaced.request[3]]=[misplaced.request[3],misplaced.request[2]];
    assert.throws(()=>checkPolicy(s,misplaced),/expression or order/);
  }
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

test("Riftburn checks explicit Origin against the promoted release and closes the connection",async()=>{
  let closed=0;
  const open=(target,client)=>({
    async read(url,headers){
      assert.equal(client,"Riftburn");
      assert.equal(url,target);
      assert.equal(url,"https://riftburn.tsilva.eu/");
      assert.deepEqual(headers,{Origin:"https://riftburn.tsilva.eu"});
      return {headers:{"cf-cache-status":"HIT","content-type":"text/html","cache-control":"max-age=0",
        "cf-ray":"abc-MAD",age:"1"},status:200,body:'<html data-dpl-id="gha-7-2">'};
    },
    close(){closed++}
  });
  assert.equal((await verifyRiftburnOrigin("gha-7-2",open)).release,"gha-7-2");
  await assert.rejects(verifyRiftburnOrigin("gha-8-1",open),/Stale or missing release/);
  assert.equal(closed,2);
});

test("Riftburn requires the owner-only purge",()=>{
  const purge=readFileSync(new URL("../../workflows/refresh-riftburn.yml",import.meta.url),"utf8");
  coverage(sites.riftburn,"uses: "+sites.riftburn.purge,purge);
  for(const stale of [purge.replace("const hosts","const files"),purge.replace("{ hosts }","{ files }"),
    purge.replace('["riftburn.tsilva.eu"]','["riftburn.tsilva.eu","assets-riftburn.tsilva.eu"]')]){
    assert.throws(()=>coverage(sites.riftburn,"uses: "+sites.riftburn.purge,stale));
  }
  assert.doesNotMatch(purge,/actions\/checkout|\buses:|inputs\.|purge_everything|CLOUDFLARE_CACHE_RULES_READ_TOKEN/);
  assert.match(purge,/github.repository_id == '1499240245'/);
  assert.match(purge,/github.actor_id == '26742'/);
  assert.match(purge,/\.run_attempt == \$attempt/);
  assert.match(purge,/\.conclusion == "success"/);
  assert.throws(()=>coverage(sites.riftburn,"uses: "+sites.riftburn.purge,purge.replace("riftburn.tsilva.eu","example.test")));
});

test("only existing sites can preflight an ordered rollout",()=>{
  const prior=example();
  for(const [index,hash] of [
    [4,"751e26fc93e7628e0416eefc538cafa5ee49c00952aaa11cf982269e3fc878fd"],
    [2,"a39d43dcce37d0fb0eba2726b3eefa83119e75cd99814df27584358cd6da9e6c"]
  ]){
    prior.request[index].hash=hash;
    for(const current of Object.values(sites)){
      assert.throws(()=>checkPolicy(current,prior));
      if(current.id==="1514899483") assert.throws(()=>checkPolicy(current,prior,true));
      else assert.equal(checkPolicy(current,prior,true),false);
    }
  }
  prior.request[4].hash=hashes.request[4];
  assert.throws(()=>checkPolicy(site,prior,true));
});
test("browser prefetch requires a warm HIT for the promoted page",async()=>{
  const {verifyPrefetch}=await import("./edge.mjs");
  const release="gha-777-1";
  const page={status:200,body:'<html data-dpl-id="gha-777-1">',headers:{
    "cache-control":"public, max-age=0","content-type":"text/html","cf-ray":"test-LIS","cf-cache-status":"HIT"
  }};
  const cold={status:503,body:"",headers:{"cf-speculation-refused":"cold"}};
  let closed=0;
  const calls=[];
  const probe=(...responses)=>verifyPrefetch(sites.demolab,release,url=>{
    assert.equal(url,"https://demolab.tsilva.eu/syzygy/game-boy");
    return {read:async(target,headers)=>{
      assert.equal(target,url);
      calls.push(headers);
      return headers ? responses.shift() : page;
    },close:()=>closed++};
  });
  assert.equal((await probe(cold,page)).release,release);
  assert.deepEqual(calls,[undefined,{"Sec-Purpose":"prefetch"},undefined,{"Sec-Purpose":"prefetch"}]);
  await assert.rejects(probe(cold,cold,cold),/503/);
  await assert.rejects(probe({...page,body:'<html data-dpl-id="gha-666-1">'}),/Stale/);
  await assert.rejects(probe({...page,headers:{...page.headers,"cf-cache-status":"MISS"}}),/reuse/);
  await assert.rejects(probe({...page,headers:{...page.headers,"set-cookie":"private"}}),/cookie/);
  assert.equal(closed,5);
  await assert.rejects(verifyPrefetch({...sites.demolab},release),/Unregistered/);
});

test("public page families require an isolated same-revision hostname purge",()=>{
  const read=name=>readFileSync(new URL("../../workflows/"+name+".yml",import.meta.url),"utf8");
  const workflow=read("refresh-public-pages");
  const contract=read("cache-contract");
  const pin="a".repeat(40);
  const uses=name=>"    uses: tsilva/.github/.github/workflows/"+name+".yml@"+pin;
  const caller=uses("cache-contract")+"\n  invalidate:\n    needs: publish\n"+uses("refresh-public-pages");
  for(const [name,entry] of Object.entries(sites)){
    if(!entry.pageSources)continue;
    assert.equal(entry.host,name+".tsilva.eu");
    assert(workflow.includes('["'+entry.id+'", "'+name+'"]'));
    assert(contract.split("REQUIRE_HOSTNAME_PURGE:")[1].includes('"tsilva/'+name+'"'));
    const sources=[...(entry===site?[]:entry.routes),...entry.pageSources];
    const headers=sources.map(source=>({source,headers:[{key:"Cloudflare-CDN-Cache-Control",value:"public, max-age=86400"}]}));
    headerPolicy(entry,{headers});
    assert.throws(()=>headerPolicy(entry,{headers:headers.slice(0,-1)}));
    const registeredCaller=entry===sites.nesvibes
      ?caller.replace("cache-contract","nesvibes-cache").replace("  invalidate:",uses("nesvibes")+"\n  invalidate:")+
        "\n  verify-pages:\n    needs: invalidate\n"+uses("nesvibes-cache"):caller;
    hostnameCoverage(entry,registeredCaller);
    assert.throws(()=>hostnameCoverage(entry,registeredCaller.replace(pin,"b".repeat(40))));
    assert.throws(()=>hostnameCoverage(entry,registeredCaller.replace("needs: publish","needs: build")));
    if(entry===sites.nesvibes)assert.throws(()=>hostnameCoverage(entry,caller));
  }
  assert(workflow.includes('job="publish / promote"'));
  assert(workflow.includes('if [[ "$GITHUB_REPOSITORY_ID" == 1453828526 ]]; then\n            job="Build, stage and promote the exact CI commit / promote / broker"'));
  assert(workflow.includes('.name == $job') && workflow.includes('--arg job "$job"'));
  assert(workflow.includes('const hosts = [site + ".tsilva.eu"];'));
  assert(workflow.includes("await request(endpoint, secret.secretValue, { hosts })"));
  assert.doesNotMatch(workflow,/actions\/checkout|\buses:|inputs\.|purge_everything|\bfiles\b/);
});

test("routing changes require two clean browser rounds and report freshness separately",async()=>{
  const {replacement}=await import("./edge.mjs");
  const old="gha-50110691154-1",next="gha-50119924489-1";
  const page=(pop="EWR",release=next,cache="HIT")=>({status:200,
    headers:{"cf-cache-status":cache,"content-type":"text/html","cache-control":"max-age=0","cf-ray":"abc-"+pop},
    body:'<html data-dpl-id="'+release+'">'});
  const entries=["DFW","ATL"].map(pop=>inspectHTML(page(pop,old)));
  const hit=async()=>page();
  const verify=(contexts,wire,baseline=entries)=>replacement(
    {entries:baseline,contexts,wire},"https://example.test/",next,86400,async()=>{});
  let rounds=0;
  const moved=await verify([async()=>{rounds++;return page()},hit],hit);
  assert.equal(rounds,2);
  assert.equal(moved.current.pop,"EWR");
  assert.deepEqual(moved.previousLocations,["DFW","ATL"]);
  assert.equal(moved.before,undefined);
  const disconnected=await verify([hit,hit],async()=>{throw Error("socket closed")});
  assert.deepEqual(disconnected.previousLocations,["DFW","ATL"]);
  let calls=0;
  const returned=await verify([async()=>page(++calls===1?"EWR":"DFW"),hit]);
  assert.equal(returned.before.pop,"DFW");
  assert.equal(returned.previousLocations,undefined);
  let attempts=0;
  await verify([async()=>page("EWR",next,++attempts===2?"MISS":"HIT"),hit]);
  assert.equal(attempts,4);
  await assert.rejects(verify([hit],hit));
  await assert.rejects(verify([hit,hit],async()=>page("LIS",old)),/Stale response/);
  let first=true;
  await assert.rejects(verify([hit,async()=>{
    if(!first)return page();
    first=false;
    return page("ATL",old);
  }]),/Stale response at ATL/);
  await assert.rejects(verify([hit,async()=>page("EWR","gha-9-1")]),/Stale response/);
  await assert.rejects(verify([hit,async()=>({...page(),status:403})]),/Invalid public HTML/);
  await assert.rejects(verify([hit,async()=>page("EWR",next,"DYNAMIC")]));
  await assert.rejects(verify([hit,async()=>{throw Error("unavailable")}]));
  await assert.rejects(verify([hit,hit],undefined,[{...entries[0],at:0}]),/expired/);
  await assert.rejects(verify([hit,hit],undefined,[{...entries[0],release:next}]),/survived/);
  await assert.rejects(verify([hit,hit],undefined,[]),/Missing warm baseline/);
});

test("DemoLab requires fixed purge targets and isolated credentials",()=>{
  const purge=readFileSync(new URL("../../workflows/refresh-demolab.yml",import.meta.url),"utf8");
  const revision="a".repeat(40);
  const caller=["cache-contract","refresh-demolab"].map(name=>
    "    uses: tsilva/.github/.github/workflows/"+name+".yml@"+revision).join("\n");
  const resolved=demoRefresh(sites.demolab,caller);
  const trusted="1a542d746fd5040cb46967e908fb375451a2da38";
  const separate=caller.replace("refresh-demolab.yml@"+revision,"refresh-demolab.yml@"+trusted);
  assert.equal(demoRefresh(sites.demolab,separate).purge,"tsilva/.github/.github/workflows/refresh-demolab.yml@"+trusted);
  assert.throws(()=>demoRefresh(sites.demolab,separate.replace(trusted,"b".repeat(40))));
  assert.throws(()=>demoRefresh(sites.demolab,caller.replace(revision,"b".repeat(40))));
  assert.throws(()=>demoRefresh(sites.demolab,caller.split("\n")[0]));
  coverage(resolved,caller,purge);
  for(const changed of [purge.replace("demolab.tsilva.eu","assets-demolab.tsilva.eu"),
    purge.replace("{ hosts }","{ files }"),purge.replace("{ hosts }","{ purge_everything: true }")])
    assert.throws(()=>coverage(resolved,caller,changed));
  assert.doesNotMatch(purge,/actions\/checkout|\buses:|inputs\.|purge_everything|CLOUDFLARE_CACHE_RULES_READ_TOKEN/);
  assert.match(purge,/github.repository_id == '1497743468'/);
  assert.match(purge,/\.run_attempt == \$attempt/);
  assert.match(purge,/\.conclusion == "success"/);
});

test("LLAME requires its own fixed purge",()=>{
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

test("require all registered asset hosts and no-store for failed releases", async()=>{
  const {createHash}=await import("node:crypto");
  const digest=value=>createHash("sha256").update(value).digest("hex");
  const p=example();
  const current='(http.host in {"assets-aigrounds.tsilva.eu" "assets-modelarchviz.tsilva.eu" "assets-llame.tsilva.eu" "assets-minariviz.tsilva.eu" "assets-dedrive.tsilva.eu" "assets-waxon.tsilva.eu" "assets-aipit.tsilva.eu" "assets-dontflinch.tsilva.eu" "assets-demosim.tsilva.eu"} and starts_with(http.request.uri.path, "/site-assets/") and http.response.code ge 400)';
  assert.equal(digest(current),p.response[1].hash);
  p.response[1].hash=digest(current.replace(' "assets-llame.tsilva.eu"',''));
  for(const entry of Object.values(sites)){
    assert.throws(()=>checkPolicy(entry,p));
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

test("CV keeps the exact authorized publisher when its cache checks advance",()=>{
  const workflow=readFileSync(new URL("../../workflows/cv-next.yml",import.meta.url),"utf8");
  const calls=workflow.match(/^ +uses: .*next-release[.]yml.*$/gm);
  assert.deepEqual(calls,["    uses: tsilva/.github/.github/workflows/next-release.yml@f1e8a12df2d794978cba945da202128d858d5f94"]);
});

test("CV rejects unapproved contract, release and purge combinations",()=>{
  const cv=sites["curriculum-vitae"];
  const pin="a".repeat(40);
  const source=["refresh-cv","cv-next","cache-contract"].map(name=>
    "    uses: tsilva/.github/.github/workflows/"+name+".yml@"+pin).join("\n");
  assert.equal(cvRefresh(cv,source).purge,"tsilva/.github/.github/workflows/refresh-cv.yml@"+pin);
  for (const rev of ["main","b".repeat(40)]) assert.throws(()=>cvRefresh(cv,source.replace(pin,rev)));
  const isolated=source.replace(pin,"62e48784a13aab649caa93a3581aa035a0741e65");
  assert.throws(()=>cvRefresh(cv,isolated.replace(pin,"f".repeat(40))));
  assert.throws(()=>cvRefresh(site,source));
});

test("ModelViz requires a matched cache verifier and post-promotion hostname purge",()=>{
  const pin="a".repeat(40);
  const uses=name=>"    uses: tsilva/.github/.github/workflows/"+name+".yml@"+pin+"\n";
  const caller="  cache:\n"+uses("cache-contract")+"  invalidate:\n    needs: publish\n"+uses("refresh-public-pages");
  const mv=sites.modelviz;
  hostnameCoverage(mv,caller);
  assert.throws(()=>hostnameCoverage(mv,caller.replace("needs: publish","needs: stage")));
  assert.throws(()=>hostnameCoverage(mv,caller.replace(pin,"b".repeat(40))));
  const policy={...mv,purge:mv.purge.replace("same-revision",pin)};
  const purge=readFileSync(new URL("../../workflows/refresh-public-pages.yml",import.meta.url),"utf8");
  coverage(policy,caller,purge);
  assert.throws(()=>coverage(policy,caller,purge.replace('["1238743750", "modelviz"]','["1238743750", "other"]')));
});

test("EmbeddingViz requires a matched cache verifier and post-promotion hostname purge",()=>{
  const pin="a".repeat(40);
  const uses=name=>"    uses: tsilva/.github/.github/workflows/"+name+".yml@"+pin+"\n";
  const caller="  cache:\n"+uses("cache-contract")+"  invalidate:\n    needs: publish\n"+uses("refresh-public-pages");
  const mv=sites.embeddingviz;
  hostnameCoverage(mv,caller);
  assert.throws(()=>hostnameCoverage(mv,caller.replace("needs: publish","needs: stage")));
  assert.throws(()=>hostnameCoverage(mv,caller.replace(pin,"b".repeat(40))));
  const policy={...mv,purge:mv.purge.replace("same-revision",pin)};
  const purge=readFileSync(new URL("../../workflows/refresh-public-pages.yml",import.meta.url),"utf8");
  coverage(policy,caller,purge);
  assert.throws(()=>coverage(policy,caller,purge.replace('["1228841811", "embeddingviz"]','["1228841811", "other"]')));
});

test("the reviewed anonymous page expression fits the Cloudflare dashboard", async()=>{
  const {createHash}=await import("node:crypto");
  const rule=readFileSync(new URL("./anonymous-pages.txt",import.meta.url),"utf8").trimEnd();
  assert(Buffer.byteLength(rule)<=4000);
  assert.equal(createHash("sha256").update(rule).digest("hex"),hashes.request[4]);
  for(const entry of Object.values(sites)) assert(rule.includes('"'+entry.host+'"'));
  for(const header of ["origin","authorization","range","rsc","x-middleware-subrequest","x-nextjs-rewritten-query"]){
    assert(rule.includes('"'+header+'"'));
  }
  assert(rule.includes('http.host eq "aipit.tsilva.eu" and http.request.uri.path eq "/legal"'));
  assert(rule.includes('http.cookie eq ""') && rule.includes('http.request.uri.query eq ""'));
});

test("Next brokers match the cache verifier and keep their pinned purge targets",()=>{
  const pin="a".repeat(40);
  const use=(name,rev=pin)=>"    uses: tsilva/.github/.github/workflows/"+name+".yml@"+rev+"\n";
  const caller=use("cache-contract")+use("broker-next")+"      purge-homepage: true\n";
  const read=name=>readFileSync(new URL("../../workflows/"+name+".yml",import.meta.url),"utf8");
  for (const name of ["aigrounds","modelarchviz","llame"]) {
    const project=sites[name];
    const ref=nextPublisher(project,caller);
    assert.deepEqual(ref,{publisher:"broker-next",pin});
    coverage(project,caller+read(ref.publisher),read(name==="llame"?"refresh-llame":"refresh-next"));
    assert.equal(nextPublisher(project,use("cache-contract")+use("next-release","b".repeat(40))).publisher,"next-release");
    for (const bad of [caller.replace(pin,"main"),caller.replace(pin,"b".repeat(40)),
      caller+use("next-release"),caller+use("broker-next","main"),caller.replace("broker-next","other")]) {
      assert.throws(()=>nextPublisher(project,bad));
    }
  }
  assert.throws(()=>nextPublisher(sites["curriculum-vitae"],caller));
  const cv=sites["curriculum-vitae"];
  const refresh="62e48784a13aab649caa93a3581aa035a0741e65";
  const source=use("cache-contract")+use("broker-cv")+use("refresh-cv",refresh);
  assert.equal(cvRefresh(cv,source).purge,"tsilva/.github/.github/workflows/refresh-cv.yml@"+refresh);
  const isolated=source.replace(refresh,"d0659520b3a49cd14c52652eb5e9acec8b1e7a2e");
  assert.equal(cvRefresh(cv,isolated).purge,"tsilva/.github/.github/workflows/refresh-cv.yml@d0659520b3a49cd14c52652eb5e9acec8b1e7a2e");
  assert.throws(()=>cvRefresh(cv,isolated.replace("broker-cv","cv-next")));
  for (const bad of [source+use("cv-next"),source.replace(pin,"b".repeat(40)),source.replace(refresh,"main")]) {
    assert.throws(()=>cvRefresh(cv,bad));
  }
});

test("Only Fans enrollment requires the known uncached predecessor twice",async()=>{
  const url="https://onlyfans.tsilva.eu/";
  const prior={status:200,body:'<html data-dpl-id="gha-52318745346-1">',
    headers:{"content-type":"text/html","cache-control":"private, no-store","cf-cache-status":"BYPASS"}};
  let calls=0;
  assert((await onlyFansBaseline(async()=>{calls++;return prior},url)).bootstrap);
  assert.equal(calls,2);
  const aged={...prior,headers:{...prior.headers,"cf-cache-status":"BYPASS","x-vercel-cache":"HIT",age:"1760"}};
  assert((await onlyFansBaseline(async()=>aged,url)).bootstrap);
  for(const headers of [{age:"1760"},{"x-vercel-cache":"HIT",age:"-1"},
    {"x-vercel-cache":"HIT",age:"1760","cf-cache-status":"HIT"},
    {"set-cookie":"x"},{"cf-cache-status":"HIT"},{"cache-control":"public"}])
    await assert.rejects(onlyFansBaseline(async()=>({...prior,headers:{...prior.headers,...headers}}),url));
  const next={status:200,body:'<html data-dpl-id="gha-52318745347-1">',
    headers:{"content-type":"text/html","cache-control":"public, max-age=0, must-revalidate","cf-cache-status":"HIT","cf-ray":"abc-LIS"}};
  assert.equal((await onlyFansBaseline(async()=>next,url)).cache,"HIT");
  await assert.rejects(onlyFansBaseline(async()=>calls++===2?prior:next,url));
});
test("Only Fans purges one URL for the exact owner promotion, including a release reverting content",()=>{
  const entry=sites.onlyfans;
  const source=readFileSync(new URL("../../workflows/refresh-onlyfans.yml",import.meta.url),"utf8");
  assert.deepEqual(entry.routes,["/"]);
  assert.match(source,/\.name == "publish \/ promote"/);
  assert.match(source,/claims\.event_name !== "workflow_dispatch"/);
  assert.match(source,/claims\.actor_id !== "26742"/);
  assert.match(source,/claims\.run_attempt !== "1"/);
  assert.doesNotMatch(source,/actions\/checkout|inputs\.|workflow_run|purge_everything|\{ hosts \}/i);
  const caller="uses: "+entry.purge;
  coverage(entry,caller,source);
  assert.throws(()=>coverage(entry,caller,source.replace("https://onlyfans.tsilva.eu/","https://onlyfans.tsilva.eu/events")));
  const headers=[{key:"Cloudflare-CDN-Cache-Control",value:"public, max-age=86400"},{key:"Cache-Control",value:"public, max-age=0, must-revalidate"}];
  headerPolicy(entry,{headers:[{source:"/",headers}]});
  assert.throws(()=>headerPolicy(entry,{headers:[{source:"/",headers:headers.slice(0,1)}]}));
});

test("CV portfolio requires the fixed hostname purge and registered live checks",()=>{
  const cv=sites["curriculum-vitae"];
  const refresh=readFileSync(new URL("../../workflows/refresh-cv.yml",import.meta.url),"utf8");
  const source="uses: "+cv.purge;
  coverage(cv,source,refresh);
  for(const path of cv.portfolio)assert(refresh.includes("https://www.tsilva.eu"+path+"\n"));
  for(const bad of [refresh.replace('["www.tsilva.eu"]','["tsilva.eu"]'),
    refresh.replace("{ hosts }","{ files }"),refresh+"purge_everything"]){
    assert.throws(()=>coverage(cv,source,bad));
  }
});

test("CV portfolio evidence cannot substitute an origin HIT or another page",async()=>{
  const {portfolioReader,checkRedirect}=await import("./portfolio.mjs");
  const cv=sites["curriculum-vitae"];
  const home="https://www.tsilva.eu/";
  const url=home.slice(0,-1)+cv.portfolio[0];
  const body='<html data-dpl-id="gha-2-1"><link rel="canonical" href="'+url+'"><script src="'+cv.prefix+'/_next/static/a.js?dpl=gha-2-1">';
  const headers={"cf-cache-status":"DYNAMIC","x-portfolio-cache":"HIT","x-portfolio-release":"gha-2-1"};
  const read=portfolioReader(async()=>({headers,body}));
  assert.equal((await read(url)).headers["cf-cache-status"],"HIT");
  assert.equal((await read(home)).headers["cf-cache-status"],"DYNAMIC");
  await assert.rejects(read(url+"?a"));
  await assert.rejects(read(url,{cookie:"x"}));
  await assert.rejects(read(home.slice(0,-1)+cv.portfolio[1]));
  headers["x-portfolio-release"]="gha-1-1";
  await assert.rejects(read(url));
  delete headers["x-portfolio-cache"];
  headers["cf-cache-status"]="HIT";
  await assert.rejects(read(url));
  const redirect=(location,extra={})=>async target=>{
    assert.equal(target,url.slice(0,-1));
    return new Response(null,{status:308,headers:{location,"x-portfolio-cache":"REDIRECT",...extra}});
  };
  await checkRedirect(url,redirect(cv.portfolio[0]));
  await assert.rejects(checkRedirect(url,redirect(cv.portfolio[0],{"cf-mitigated":"challenge"})));
  await checkRedirect(url,redirect(url));
  await assert.rejects(checkRedirect(url,redirect(cv.portfolio[0],{"set-cookie":"fixture"})));
  await assert.rejects(checkRedirect(url,redirect(cv.portfolio[0],{"x-portfolio-cache":"HIT"})));
  await assert.rejects(checkRedirect(url,redirect("//www.tsilva.eu"+cv.portfolio[0])));
  await assert.rejects(checkRedirect(url,redirect(home)));
  await assert.rejects(checkRedirect(home,redirect(home)));
});
