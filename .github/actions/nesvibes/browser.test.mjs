import {test} from "node:test";
import assert from "node:assert/strict";
import {verifyMeasured} from "../publish-r2-assets/observer.mjs";
import {site,origin,sha} from "./assets.mjs";
import {allowed,checkedResponse,withPublicReader} from "./browser.mjs";
import {checkManifest,checkLiveAsset} from "./verify.mjs";

const data=Buffer.from([0,255,1,128]);
const key="site-assets/"+sha(data)+"/roms/licensed/nes/library/demo/game.nes";
const url=origin+"/"+key;
const release="gha-11-1";
const file={key,size:data.length,sha256:sha(data),type:"application/octet-stream"};
const headers={"access-control-allow-origin":site,"cache-control":"public, max-age=31536000, immutable",
  "cf-cache-status":"HIT","content-type":file.type};
const manifest=Buffer.from(JSON.stringify({release,files:[file]}));
const response={url:()=>url,status:()=>200,headers:()=>headers,fromCache:()=>false,fromServiceWorker:()=>false};

test("confine anonymous reads to canonical public documents and registered assets",()=>{
  for(const u of [site+"/",site+"/play/wavy",site+"/sitemap.xml",url])assert(allowed(u));
  for(const u of [site+"/admin",site+"/play/../",site+"/play/demo?q",url+"?",url+"#",url+"?x",
    url.replace("https://","https://user@"),url.replace(origin,site),origin+"/site-assets/config.json",
    url.replace(".nes",".js"),"https://other.invalid/"])assert(!allowed(u),u);
});

test("reject challenges, cookies, redirects, stale responses and incorrect bytes",async()=>{
  for(const change of [{status:()=>302},{status:()=>403},{fromCache:()=>true},{fromServiceWorker:()=>true},
    {url:()=>site+"/"},{headers:()=>({"cf-mitigated":"challenge"})},{headers:()=>({"set-cookie":"sample=x"})}])
    assert.throws(()=>checkedResponse(url,{...response,...change},data));
  const direct=request=>checkLiveAsset(url,assert.fail,request);
  for(const change of [{"access-control-allow-origin":"*"},{"content-type":"text/plain"},
    {"cache-control":"no-store"},{"cf-cache-status":"MISS"},{"set-cookie":"sample=x"}])
    await assert.rejects(direct(()=>new Response(data,{headers:{...headers,...change}})));
  await assert.rejects(direct(()=>new Response("oops",{headers})));
  await direct(()=>checkedResponse(url,response,data));
  const read=async()=>checkedResponse(url,response,data);
  await checkManifest(read,release,manifest,sha(manifest));
  await assert.rejects(checkManifest(read,release,manifest,sha("other")));
  await assert.rejects(checkManifest(read,"gha-12-1",manifest,sha(manifest)));
});

test("only an explicit Cloudflare challenge reaches the independent observer",async()=>{
  const challenge=()=>new Response(null,{status:403,headers:{"cf-mitigated":"challenge"}});
  let batches=0;
  const observe=async(config,run)=>{
    assert.deepEqual(config,{site,cdn:origin});
    return run({batch:async checks=>{
      batches++;
      assert.deepEqual(checks.map(c=>c.asset.url),[url]);
      verifyMeasured(checks,[{url,size:data.length,sha256:sha(data)}],
        new Map([[url,[{status:200,headers:new Headers(headers)}]]]),site);
    }});
  };
  const verify=request=>checkManifest(request,release,manifest,sha(manifest),observe);
  await verify((address,options)=>{
    assert.equal(address,url);
    assert.deepEqual(options.headers,{Origin:site});
    assert.equal(options.redirect,"error");
    return challenge();
  });
  assert.equal(batches,1);
  await verify(()=>new Response(data,{headers}));
  for(const status of [302,403,404])await assert.rejects(verify(()=>new Response(null,{status})));
  for(const change of [{"access-control-allow-origin":"*"},{"set-cookie":"x"},{"cf-mitigated":"challenge"}])
    await assert.rejects(verify(()=>new Response(data,{headers:{...headers,...change}})));
  await assert.rejects(verify(()=>new Response("oops",{headers})));
  assert.equal(batches,1);
  await checkLiveAsset(url,()=>new Response(data,{headers}),challenge);
  await assert.rejects(checkLiveAsset(url,challenge,challenge));
  await assert.rejects(checkLiveAsset(url,()=>new Response("oops",{headers}),challenge));
  await assert.rejects(checkManifest(challenge,release,manifest,sha(manifest),
    (_,run)=>run({batch:async()=>{throw Error("Independent check failed")}})),/Independent check failed/);
});

test("exercise the locked hosted browser with isolated document and binary responses",
  {skip:process.env.GITHUB_ACTIONS!=="true"},async()=>{
    const seen=[];
    await withPublicReader(async read=>{
      await checkManifest(read,release,manifest,sha(manifest));
      assert.equal(await (await read(site+"/")).text(),"<p>Example</p>");
      await assert.rejects(read(site+"/play/redirect"));
      await assert.rejects(read(site+"/play/challenge"));
      await assert.rejects(read(site+"/private"));
    },request=>{
      seen.push(request.url());
      if(request.url()===url){
        assert.equal(request.headers().origin,site);
        return request.respond({status:200,headers,body:data});
      }
      if(request.url()===site+"/play/redirect")
        return request.respond({status:302,headers:{location:site+"/play/other"}});
      if(request.url()===site+"/play/challenge")
        return request.respond({status:200,headers:{"cf-mitigated":"challenge"},body:"challenge"});
      return request.respond({status:200,contentType:"text/html",body:"<p>Example</p>"});
    });
    assert.deepEqual(seen,[url,site+"/",site+"/play/redirect",site+"/play/challenge"]);
  });
