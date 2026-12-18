import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";
import {pathToFileURL} from "node:url";
import {readFile} from "node:fs/promises";
import {verifyDelivery,retryRequest} from "../publish-r2-assets/delivery.mjs";
import {withObserver} from "../publish-r2-assets/observer.mjs";
import {verifyHeaders} from "../publish-r2-assets/assets.mjs";
import {assetType} from "./worker.mjs";
import {allowed} from "./browser.mjs";
import {readPublic} from "./monitor-client.mjs";
import {origin,site,sha} from "./assets.mjs";

async function retry(url,check) {
  for(let n=0;;n++){
    try {
      return await check();
    } catch(e) {if(n===4)throw new Error("Cannot verify "+url,{cause:e});await wait(800*(n+1))}
  }
}
async function each(items,fn){
  const queue=[...items];
  await Promise.all(Array.from({length:2},async()=>{
    while(queue.length){
      await fn(queue.shift());
      if(queue.length)await wait(200);
    }
  }));
}
function publicAsset(url) {
  assert(allowed(url) && url.startsWith(origin+"/"));
  const {type,digest}=assetType(new URL(url).pathname);
  return {url,contentType:type,digest};
}

export async function checkManifest(request,release,bytes,digest,observe=withObserver) {
  assert.equal(sha(bytes),digest);
  const manifest=JSON.parse(bytes);
  assert.equal(manifest.release,release);
  assert(manifest.files.length>0 && manifest.files.length<=512);
  const assets=manifest.files.map(({key,size,type,sha256})=>{
    const asset=publicAsset(origin+"/"+key);
    assert.equal(asset.contentType,type);
    assert(Number.isSafeInteger(size) && size>0 && size<=16*1024*1024);
    assert.match(sha256,/^[a-f0-9]{64}$/);
    if(asset.digest)assert.equal(sha256,asset.digest);
    return {...asset,key,size,sha256};
  });
  const read=(url,options)=>retryRequest(request,url,options);
  const challenged=await observe({site,cdn:origin},observer=>verifyDelivery(assets,read,observer,site));
  console.log("Verified",assets.length,"objects for",release,"including",challenged,"browser checks");
}

// The live page graph has no manifest sizes. Check its cache hits and ROM
// digests directly, using the isolated page reader only for a confirmed challenge.
export async function checkLiveAsset(url,read,request=fetch) {
  const asset=publicAsset(url);
  const options={headers:{Origin:site},redirect:"error",signal:AbortSignal.timeout(18000)};
  let response=await request(url,options);
  if(response.status===403 && response.headers.get("cf-mitigated")==="challenge") {
    await response.body?.cancel();
    response=await read(url);
  }
  try {
    verifyHeaders(asset,response,{site});
    assert.equal(response.headers.get("cf-cache-status"),"HIT",url);
    const hash=createHash("sha256");
    let size=0;
    for await(const chunk of response.body) {
      size+=chunk.length;
      assert(size<=16*1024*1024);
      hash.update(chunk);
    }
    assert(size>0);
    if(asset.digest)assert.equal(hash.digest("hex"),asset.digest);
  } finally {
    await response.body?.cancel().catch(()=>{});
  }
}

export async function checkPages(read,release) {
  assert.match(release,/^gha-[1-9]\d*-[1-9]\d*$/);
  const get=(url,check)=>retry(url,async()=>{
    const r=await read(url);
    assert.equal(r.status,200,url);
    return check(r);
  });
  const routes=await get(site+"/sitemap.xml",async r=>[...(await r.text()).matchAll(/<loc>(.*?)<\/loc>/g)].map(m=>m[1]));
  assert(routes.includes(site+"/") && routes.length>=46 && routes.length<=200 && new Set(routes).size===routes.length);
  const assets=new Set(), graphs=new Set(), roms=new Set();
  await each(routes,async url=>{
    assert.match(url,/^https:\/\/nesvibes\.tsilva\.eu\/(?:play\/[a-z0-9-]+)?$/);
    const html=await get(url,async r=>{
      const body=await r.text();
      assert(body.includes('data-dpl-id="'+release+'"'),url);
      assert.equal(r.headers.get("cf-cache-status"),"HIT",url);
      assert(!r.headers.has("set-cookie"));
      assert.match(r.headers.get("cache-control"),/max-age=0/);
      assert(r.headers.get("link")?.includes("<"+origin+">; rel=preconnect; crossorigin"));
      return body;
    });
    const list=[...html.matchAll(/"https:\/\/assets-nesvibes\.tsilva\.eu\/site-assets\/([a-f0-9]{64})\/(_app\/immutable\/[\w./-]+|roms\/[\w.!/-]+)"/g)];
    assert(list.some(m=>m[2].startsWith("_app/immutable/entry/start.")));
    assert(list.some(m=>m[2].endsWith(".css")));
    for(const [quoted,digest,path] of list) {
      assert(!path.includes(".."));
      if(path.startsWith("_app/")) graphs.add(digest);
      if(/\.nes$/i.test(path))roms.add(path);
      assets.add(quoted.slice(1,-1));
    }
  });
  assert.equal(graphs.size,1);
  assert.equal(roms.size,routes.length-1);
  await each(assets,url=>retry(url,()=>checkLiveAsset(url,read,address=>read(address))));
  console.log(release,routes.length,"cached pages,",assets.size,"cached assets,",roms.size,"verified games");
}
export function verify(release) {
  return checkPages(readPublic,release);
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const [release,path,digest]=process.argv.slice(2);
  if(path){
    const bytes=await readFile(path);
    await checkManifest(address=>readPublic(address),release,bytes,digest);
  } else await verify(release);
}
