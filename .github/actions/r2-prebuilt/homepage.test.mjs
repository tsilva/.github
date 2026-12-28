import test from "node:test";
import assert from "node:assert/strict";
import {homepage} from "./protected/homepage.mjs";

const home="https://scummbench.tsilva.eu/";
const headers={"X-ScummBench-Page":"public-results-v1","Cache-Control":"public, max-age=0, must-revalidate","Content-Type":"text/html"};
test("the anonymous results page is shared and purge replaces its release", async()=>{
  let stored, calls=0;
  const cache={
    async match(key){ assert.equal(key.url,home); return stored?.clone(); },
    async put(key,value){
      assert.equal(key.url,home);
      assert.equal(value.headers.get("cache-control"),"public, max-age=86400");
      stored=value;
    }
  };
  const origin=async request=>{
    assert.equal(request.url,home);
    assert.deepEqual([...request.headers],[]);
    return new Response(String(++calls),{headers});
  };
  for (const [result,version] of [["MISS","1"],["HIT","1"],["MISS","2"]]) {
    if(version==="2") stored=undefined;
    const response=await homepage(new Request(home,{headers:{"X-Other":"ignore"}}),cache,origin);
    assert.equal(response.headers.get("x-scummbench-cache"),result);
    assert.equal(response.headers.get("cache-control"),headers["Cache-Control"]);
    assert.equal(response.headers.get("cdn-cache-control"),"no-store");
    assert.equal(response.headers.get("cloudflare-cdn-cache-control"),"no-store");
    assert.equal(await response.text(),version);
  }
  for(const request of [
    ...["cookie","authorization","range","rsc","cf-access-jwt-assertion","x-vercel-protection-bypass"].map(key=>new Request(home,{headers:{[key]:"test"}})),
    ...["?game=foo","results.json","build-info.json","replays.html/","api/results","api/live"].map(path=>new Request(home+path)),
    new Request(home,{method:"POST"}),new Request(home,{method:"HEAD"}),
  ]) assert.equal(await homepage(request,cache,async req=>req),request);
});

test("the replay shell uses its own key, release marker and anonymous origin fetch",async()=>{
  const replay=home+"replays.html";
  const stored=new Map();
  const cache={
    async match(key){ return stored.get(key.url)?.clone(); },
    async put(key,value){
      assert.equal(value.headers.get("cache-control"),"public, max-age=86400");
      stored.set(key.url,value);
    }
  };
  let version=1;
  const origin=async request=>{
    assert.deepEqual([...request.headers],[]);
    assert.equal(request.redirect,"manual");
    const marker=request.url===home ? "public-results-v1" : "public-replays-v1";
    return new Response(request.url+version,{headers:{...headers,"X-ScummBench-Page":marker}});
  };
  for (const url of [home,replay,home,replay]) {
    const expected=stored.has(url) ? "HIT" : "MISS";
    const response=await homepage(new Request(url,{headers:{"X-Other":"ignore"}}),cache,origin);
    assert.equal(response.headers.get("x-scummbench-cache"),expected);
    assert.equal(response.headers.get("cache-control"),headers["Cache-Control"]);
    assert.equal(response.headers.get("cdn-cache-control"),"no-store");
    assert.equal(response.headers.get("cloudflare-cdn-cache-control"),"no-store");
    assert.equal(await response.text(),url+version);
  }
  stored.set(replay,stored.get(home));
  assert.equal((await homepage(new Request(replay),cache,origin)).headers.get("x-scummbench-cache"),"MISS");
  stored.clear();
  version++;
  for (const url of [home,replay]) {
    assert.equal(await (await homepage(new Request(url),cache,origin)).text(),url+version);
  }
  for (const request of [
    ...["cookie","range","authorization","upgrade","rsc","next-router-state-tree","next-router-segment-prefetch",
      "next-url","next-router-prefetch","x-vercel-protection-bypass","x-vercel-set-bypass-cookie","cf-access-jwt-assertion"]
      .map(key=>new Request(replay,{headers:{[key]:"test"}})),
    ...["?live=1","?run=one","?game=foo","/extra"].map(path=>new Request(replay+path)),
    new Request(replay.replace("scummbench.","other.")),new Request(replay,{method:"POST"}),new Request(replay,{method:"HEAD"}),
  ]) assert.equal(await homepage(request,cache,async req=>req),request);
  const unmarked=new Response("old release",{headers});
  assert.equal(await homepage(new Request(replay),{match(){},put(){assert.fail();}},async()=>unmarked),unmarked);
});

test("do not cache redirects, errors, cookies, challenges, private or unmarked responses",async()=>{
  for (const init of [{status:307},{status:404},{status:500},{headers:{}},
    ...[{"set-cookie":"test=1"},{"cf-mitigated":"challenge"},{"Cache-Control":"private"},{"vary":"Cookie"},
      {"Content-Type":"application/json"}].map(extra=>({headers:{...headers,...extra}}))]) {
    let written=false;
    const response=new Response("no",{headers,...init});
    assert.equal(await homepage(new Request(home),{match(){},put(){ written=true; }},async()=>response),response);
    assert.equal(written,false);
  }
});
