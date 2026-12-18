import {test} from "node:test";
import assert from "node:assert/strict";
import {site,origin,sha} from "./assets.mjs";
import {audience,destination,observe,serve} from "./monitor.mjs";
const allowed=url=>destination(url,"public");
import {PublicAssetChallenge} from "../publish-r2-assets/assets.mjs";
import {checkManifest,checkLiveAsset} from "./verify.mjs";

const data=Buffer.from([0,255,1,128]);
const key="site-assets/"+sha(data)+"/roms/licensed/nes/library/demo/game.nes";
const url=origin+"/"+key;
const release="gha-11-1";
const file={key,size:data.length,sha256:sha(data),type:"application/octet-stream"};
const headers={"access-control-allow-origin":site,"cache-control":"public, max-age=31536000, immutable",
  "cf-cache-status":"HIT","content-type":file.type};
const manifest=Buffer.from(JSON.stringify({release,files:[file]}));
const response=()=>new Response(data,{headers});

test("confine anonymous reads to canonical public documents and registered assets",()=>{
  for(const u of [site+"/",site+"/play/wavy",site+"/sitemap.xml",url])assert(allowed(u));
  for(const u of [site+"/admin",site+"/play/../",site+"/play/demo?q",url+"?",url+"#",url+"?x",
    url.replace("https://","https://user@"),url.replace(origin,site),origin+"/site-assets/config.json",
    url.replace(".nes",".js"),"https://other.invalid/"])assert(!allowed(u),u);
});

test("reject challenges, cookies, redirects, stale responses and incorrect bytes",async()=>{
  for(const change of [{status:302},{status:403},{headers:{"cf-mitigated":"challenge"}},{headers:{"set-cookie":"sample=x"}}])
    assert.equal((await observe(destination(url,"public"),async()=>new Response(data,change))).status,502);
  const read=async()=>response();
  await checkManifest(read,release,manifest,sha(manifest));
  await assert.rejects(checkManifest(read,release,manifest,sha("other")));
  await assert.rejects(checkManifest(read,"gha-12-1",manifest,sha(manifest)));
});

test("fixed probes cannot forward visitor headers or choose arbitrary destinations",async()=>{
  for(const v of ["query","authorization","cookie","range","prefetch"]){
    assert(!destination(url,v));
    assert(!destination(site+"/sitemap.xml",v));
    assert(destination(site+"/play/wavy",v));
  }
  assert(!destination(site+"/","constructor"));
  assert.equal(destination(site+"/","query").url,site+"/?cache_probe=1");
  assert.deepEqual(destination(site+"/","authorization").headers,{Authorization:"Bearer cache-probe"});
  assert.equal((await serve(new Request(audience+"/observe",{method:"POST"}))).status,401);
  assert.equal((await serve(new Request(audience+"/observe"))).status,404);
});

test("only exact monitored workflows can request isolated public observations",async()=>{
  const pin="b".repeat(40);
  const algorithm={name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"};
  const pair=await crypto.subtle.generateKey(algorithm,true,["sign","verify"]);
  const jwk=await crypto.subtle.exportKey("jwk",pair.publicKey);
  const enc=obj=>Buffer.from(JSON.stringify(obj)).toString("base64url");
  const now=Math.floor(Date.now()/1000);
  const claims={iss:"https://token.actions.githubusercontent.com",repository_id:"1185444888",repository_owner_id:"26742",
    aud:audience,repository:"tsilva/nesvibes",ref:"refs/heads/main",runner_environment:"github-hosted",
    event_name:"workflow_run",workflow_ref:"tsilva/nesvibes/.github/workflows/production-delivery.yml@refs/heads/main",
    sha:"a".repeat(40),job_workflow_ref:"tsilva/.github/.github/workflows/nesvibes-cache.yml@"+pin,
    job_workflow_sha:pin,iat:now,nbf:now,exp:now+300};
  let reads=0,parsed=0;
  async function check(overrides,body={url,variant:"public"},issuerStatus=200) {
    const payload=enc({alg:"RS256",kid:"1"})+"."+enc({...claims,...overrides});
    const sig=await crypto.subtle.sign(algorithm,pair.privateKey,Buffer.from(payload));
    const token=payload+"."+Buffer.from(sig).toString("base64url");
    const content=JSON.stringify(body);
    const req=new Request(audience+"/observe",{method:"POST",body:content,headers:{
      Authorization:"Bearer "+token,"Content-Length":String(content.length),Cookie:"sample=1"}});
    return serve(req,pin,async (target,options)=>{
      if(target===claims.iss+"/.well-known/jwks") {
        assert.equal(options.redirect,"manual");
        const response=Response.json({keys:[{...jwk,kid:"1"}]},{status:issuerStatus});
        const parse=response.json.bind(response);
        response.json=()=>{parsed++;return parse()};
        return response;
      }
      assert.equal(target,url);
      assert.equal(options.redirect,"manual");
      assert.equal(options.headers.Origin,site);
      assert.match(options.headers["User-Agent"],/^NESVibes-Release-Verification\//);
      assert.deepEqual(Object.keys(options.headers).sort(),["Origin","User-Agent"]);
      reads++;
      return response();
    });
  }
  // Even a valid key set must not be read or cached from a non-200 response.
  for(const status of [302,307,403,503,201,206]) {
    assert.equal((await check({},undefined,status)).status,401);
    assert.equal(parsed,0);
  }
  assert.equal(reads,0);
  const r=await check({});
  assert.equal(parsed,1);
  assert.equal(r.status,200);
  assert.equal(r.headers.get("cache-control"),"no-store");
  assert.equal(JSON.parse(decodeURIComponent(r.headers.get("x-observation"))).headers["cf-cache-status"],"HIT");
  assert.deepEqual(Buffer.from(await r.arrayBuffer()),data);
  const publish={job_workflow_ref:claims.job_workflow_ref.replace("nesvibes-cache","nesvibes")};
  assert.equal((await check({...publish,environment:"Production"})).status,200);
  assert.equal((await check({event_name:"schedule"})).status,200);
  assert.equal((await check({event_name:"workflow_dispatch",actor_id:"26742"})).status,200);
  for(const change of [publish,{...publish,environment:"Production",event_name:"schedule"},{event_name:"pull_request"},
    {repository_id:"1"},{job_workflow_sha:"a".repeat(40)},{exp:now-1},{aud:origin},{ref:"refs/heads/other"},
    {job_workflow_ref:"untrusted"},{workflow_ref:"other"},{event_name:"workflow_dispatch",actor_id:"1"}])
    assert.equal((await check(change)).status,401);
  assert.equal((await check({},{url:"https://other.invalid/",variant:"public"})).status,400);
  assert.equal(reads,4);
});

test("the client preserves the independent edge metadata and uses fixed probes",async t=>{
  const {readCache,readPublic}=await import("./monitor-client.mjs");
  const saved={...process.env};
  t.after(()=>{
    for(const k of ["ACTIONS_ID_TOKEN_REQUEST_URL","ACTIONS_ID_TOKEN_REQUEST_TOKEN"]){
      if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k];
    }
  });
  process.env.ACTIONS_ID_TOKEN_REQUEST_URL="https://identity.invalid/token";
  process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN="synthetic";
  const variants=[];
  const challenge=()=>new Response("blocked",{status:403,headers:{"cf-mitigated":"challenge"}});
  let upstream=response, direct=response, publicReads=0;
  t.mock.method(globalThis,"fetch",async (address,options)=>{
    if(new URL(address).origin==="https://identity.invalid"){
      assert.equal(new URL(address).searchParams.get("audience"),audience);
      return Response.json({value:"fixture"});
    }
    if(address===url){
      publicReads++;
      assert.equal(options.redirect,"manual");
      assert.deepEqual(Object.keys(options.headers).sort(),["Origin","User-Agent"]);
      assert.equal(options.headers.Origin,site);
      return direct();
    }
    assert.equal(address,audience+"/observe");
    assert.equal(options.headers.Authorization,"Bearer fixture");
    assert.equal(options.redirect,"error");
    const {url:addressed,variant}=JSON.parse(options.body);
    variants.push(variant);
    return observe(destination(addressed,variant),upstream);
  });
  await checkLiveAsset(url,assert.fail,addr=>readPublic(addr));
  for(const [suffix,extra] of [["?cache_probe=1",{}],["",{authorization:"Bearer cache-probe"}],["",{cookie:"cache_probe=1"}],
    ["",{range:"bytes=0-242"}],["",{"Sec-Purpose":"prefetch"}]]){
    const row=await readCache(site+"/"+suffix,extra);
    assert.equal(row.headers["cf-cache-status"],"HIT");
    assert.equal(row.status,200);
  }
  await assert.rejects(readCache(site+"/",{cookie:"other"}));
  assert.deepEqual(variants,["public","query","authorization","cookie","range","prefetch"]);
  for(const status of [302,401,403,502]){
    upstream=()=>new Response(null,{status});
    await assert.rejects(readPublic(url),/Observation failed/);
  }
  assert.equal(publicReads,0);
  upstream=challenge;
  const verify=()=>checkLiveAsset(url,assert.fail,addr=>readPublic(addr));
  await verify();
  assert.equal(publicReads,1);
  direct=()=>new Response("wrong bytes",{headers});
  await assert.rejects(verify());
  direct=()=>new Response(data,{headers:{...headers,"set-cookie":"sample=x"}});
  await assert.rejects(verify(),/Observation failed/);
  direct=challenge;
  await assert.rejects(verify(),PublicAssetChallenge);
});
