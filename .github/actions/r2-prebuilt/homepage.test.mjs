import test from "node:test";
import assert from "node:assert/strict";
import {homepage} from "./protected/homepage.mjs";

const home="https://scummbench.tsilva.eu/";
const headers={"X-ScummBench-Page":"public-results-v1","Cache-Control":"public, max-age=0, must-revalidate","Content-Type":"text/html"};
test("only the anonymous results page is shared and purge replaces its release", async()=>{
  let stored, calls=0;
  const cache={
    async match(key){ assert.equal(key.url,home); return stored?.clone(); },
    async put(key,value){
      assert.equal(key.url,home);
      assert.equal(value.headers.get("cache-control"),"public, max-age=300");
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
    assert.equal(await response.text(),version);
  }
  for(const request of [
    ...["cookie","authorization","range","rsc","cf-access-jwt-assertion","x-vercel-protection-bypass"].map(key=>new Request(home,{headers:{[key]:"test"}})),
    ...["?game=foo","results.json","build-info.json","replays.html","api/results","api/live"].map(path=>new Request(home+path)),
    new Request(home,{method:"POST"}),new Request(home,{method:"HEAD"}),
  ]) assert.equal(await homepage(request,cache,async req=>req),request);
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
