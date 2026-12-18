import assert from "node:assert/strict";
import {setTimeout as wait} from "node:timers/promises";
import {pathToFileURL} from "node:url";
import {readFile} from "node:fs/promises";
import {assetType} from "./worker.mjs";
import {destination} from "./monitor.mjs";
import {readPublic} from "./monitor-client.mjs";
import {origin,site,sha} from "./assets.mjs";

async function get(read,url,check) {
  for(let n=0;;n++){
    try {
      const r=await read(url);
      assert.equal(r.status,200,url);
      return await check(r);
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
export async function checkAsset(r,url,expected) {
  assert(destination(url,"public") && url.startsWith(origin+"/"));
  const type=assetType(new URL(url).pathname);
  assert.equal(r.headers.get("access-control-allow-origin"),site);
  assert.equal(r.headers.get("content-type")?.split(";")[0],type.type);
  assert.equal(r.headers.get("cache-control"),"public, max-age=31536000, immutable");
  const data=Buffer.from(await r.arrayBuffer());
  assert(data.length);
  if(type.digest)assert.equal(sha(data),type.digest);
  if(expected){
    assert.equal(type.type,expected.type);
    assert.equal(data.length,expected.size);
    assert.equal(sha(data),expected.sha256);
  } else assert.equal(r.headers.get("cf-cache-status"),"HIT",url);
}

export async function checkManifest(read,release,bytes,digest) {
  assert.equal(sha(bytes),digest);
  const manifest=JSON.parse(bytes);
  assert.equal(manifest.release,release);
  assert(manifest.files.length>0 && manifest.files.length<=512);
  await each(manifest.files,async file=>{
    const url=origin+"/"+file.key;
    assert(destination(url,"public"));
    await get(read,url,r=>checkAsset(r,url,file));
  });
  console.log("Verified",manifest.files.length,"objects for",release);
}

export async function checkPages(read,release) {
  assert.match(release,/^gha-[1-9]\d*-[1-9]\d*$/);
  const routes=await get(read,site+"/sitemap.xml",async r=>[...(await r.text()).matchAll(/<loc>(.*?)<\/loc>/g)].map(m=>m[1]));
  assert(routes.includes(site+"/") && routes.length>=46 && routes.length<=200 && new Set(routes).size===routes.length);
  const assets=new Set(), graphs=new Set(), roms=new Set();
  await each(routes,async url=>{
    assert.match(url,/^https:\/\/nesvibes\.tsilva\.eu\/(?:play\/[a-z0-9-]+)?$/);
    const html=await get(read,url,async r=>{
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
  await each(assets,url=>get(read,url,r=>checkAsset(r,url)));
  console.log(release,routes.length,"cached pages,",assets.size,"cached assets,",roms.size,"verified games");
}
export function verify(release) {
  return checkPages(readPublic,release);
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const [release,path,digest]=process.argv.slice(2);
  if(path){
    const bytes=await readFile(path);
    await checkManifest(readPublic,release,bytes,digest);
  } else await verify(release);
}
