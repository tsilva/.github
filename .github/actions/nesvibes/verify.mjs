import assert from "node:assert/strict";
import {setTimeout as wait} from "node:timers/promises";
import {pathToFileURL} from "node:url";
import {origin,site,sha} from "./assets.mjs";

async function get(url,check) {
  for(let n=0;;n++){
    try {
      const r=await fetch(url,{headers:url.startsWith(origin+"/")?{Origin:site}:{Accept:"text/html"},
        redirect:"error",signal:AbortSignal.timeout(15000)});
      assert.equal(r.status,200,url);
      return await check(r);
    } catch(e) {if(n===4)throw e;await wait(800*(n+1))}
  }
}
async function each(items,fn){
  const queue=[...items];
  await Promise.all(Array.from({length:3},async()=>{while(queue.length)await fn(queue.shift())}));
}
export async function verify(release) {
  assert.match(release,/^gha-[1-9]\d*-[1-9]\d*$/);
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
  await each(assets,url=>get(url,async r=>{
    assert.equal(r.headers.get("access-control-allow-origin"),site);
    assert.match(r.headers.get("cache-control"),/max-age=31536000, immutable/);
    const data=Buffer.from(await r.arrayBuffer());
    assert(data.length);
    if(url.includes("/roms/"))assert.equal(sha(data),new URL(url).pathname.split("/")[2]);
    assert.equal(r.headers.get("cf-cache-status"),"HIT",url);
  }));
  console.log(release,routes.length,"cached pages,",assets.size,"cached assets,",roms.size,"verified games");
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)await verify(process.argv[2]);
