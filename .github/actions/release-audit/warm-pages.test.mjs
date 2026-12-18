import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import sites from "./cache-sites.json" with {type:"json"};
import games from "./scummweb-pages.json" with {type:"json"};
import {publicPaths,warmPages,checkHint,readDocument} from "./warm-pages.mjs";
import {release} from "./warm-release.mjs";

const version="gha-11-1";
const xml=(site,paths)=>paths.map(path=>"<loc>https://"+site.host+path+"</loc>").join("");
const doc=(site,body="",cache="HIT")=>({
  status:200,body:'<html data-dpl-id="'+version+'">'+body,
  headers:{"cf-cache-status":cache,"cf-ray":"test-LIS","content-type":"text/html",
    "cache-control":"public, max-age=0",link:"<"+new URL(site.prefix).origin+">; rel=preconnect"}
});

test("verify the final Link even when the edge omits an interim response",()=>{
  for(const site of Object.values(sites)){
    const {link}=doc(site).headers;
    checkHint(site,"</main.css>; rel=preload, "+link+"; crossorigin");
    for(const bad of [undefined,link.replace("preconnect","prefetch"),link.replace(">","/other>")])
      assert.throws(()=>checkHint(site,bad));
  }
});

test("only registered sitemap families are eligible",()=>{
  const site=sites.llame;
  for(const path of ["@invalid/chat/a/b","/chat/a/..","/chat/x/%2f","/chat/a/b?c","/chat/a/b#c","/api","//host","/login"]){
    assert.throws(()=>publicPaths(site,xml(site,[path])));
  }
  assert.throws(()=>publicPaths({...site},""));
  assert.throws(()=>publicPaths(sites.modelarchviz,xml(sites.modelarchviz,
    Array.from({length:129},(_,i)=>"/models/m"+i))));
  assert.deepEqual(publicPaths(site,xml(site,["","/chat/org/m.1","/chat/org/m.1"])),["/chat/org/m.1","/chat"]);
  assert.deepEqual(publicPaths(sites.aigrounds,xml(sites.aigrounds,["/playgrounds/demo"])),
    ["/playgrounds/demo","/experimental/transformer-forward-pass.html"]);
  assert.deepEqual(publicPaths(sites.scummweb,xml(sites.scummweb,["/compatibility","/unselected",...games])),games);
  assert.equal(games.length,50);
  assert.deepEqual(publicPaths(sites.scummweb,xml(sites.scummweb,[games[1],"/unselected"])),[games[1]]);
});

test("start at the promoted homepage, cap concurrency and retry cold entries",async()=>{
  const site=sites.modelarchviz;
  const paths=Array.from({length:7},(_,i)=>"/models/test"+i);
  let peak=0,active=0,cold=true;
  const result=await warmPages(site,version,async url=>{
    const path=new URL(url).pathname;
    if(path==="/")return doc(site);
    if(path==="/sitemap.xml")return {...doc(site),body:xml(site,paths)};
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
    if(cold){cold=false;return doc(site,"","MISS")}
    if(path===paths[5])return {...doc(site),body:"stale"};
    if(path===paths[6])return {status:302,headers:{location:"https://other.invalid"}};
    return doc(site);
  });
  assert.equal(peak,3);
  assert.deepEqual(result.failures.sort(),paths.slice(5));
  assert.equal(result.hits,6);
  assert.equal(result.total,8);
  await assert.rejects(warmPages(site,"gha-12-1",async()=>doc(site)),/Stale/);
  await assert.rejects(warmPages(site,version,async()=>({...doc(site),headers:{...doc(site).headers,"set-cookie":"x"}})));
});

test("catalog paths are bounded and homepage-only registrations issue one request",async()=>{
  const demo=sites.demolab;
  const verify=paths=>warmPages(demo,version,async()=>doc(demo,'<meta name="demo-paths" content="'+paths+'">'));
  assert.equal((await verify("/one/gb /two/dos /two/dos")).hits,3);
  await assert.rejects(verify("/one/gb //evil.invalid"));
  for(const site of [sites.yomiru,sites.riftburn,sites["curriculum-vitae"]]){
    const calls=[];
    await warmPages(site,version,async url=>{calls.push(url);return doc(site)});
    assert.deepEqual(calls,["https://"+site.host+"/"]);
  }
});

test("no checkout, caller-controlled targets, or warming without a verified delivery",async()=>{
  const source=readFileSync(new URL("../../workflows/warm-public-pages.yml",import.meta.url),"utf8");
  assert.doesNotMatch(source,/checkout|inputs:|id-token|write|secrets/);
  assert.match(source,/actions: read/);
  const event={action:"completed",workflow_run:{conclusion:"success",path:".github/workflows/production-delivery.yml",
    head_branch:"main",head_repository:{full_name:process.env.GITHUB_REPOSITORY,id:Number(sites.demolab.id)},
    head_sha:"a".repeat(40),id:11,run_attempt:1,event:"workflow_run"}};
  const get=async()=>({total_count:0,jobs:[]});
  assert.equal(await release(sites.demolab,event,get),undefined);
  await assert.rejects(release(sites.demolab,{...event,action:"requested"},get));
  await assert.rejects(release(sites.llame,event,get));
});


test("a noncanonical URL is rejected before starting a browser context",async()=>{
  for(const url of ["https://other.invalid/", "https://aigrounds.tsilva.eu/?variant=1",
    "https://aigrounds.tsilva.eu/path#fragment","http://aigrounds.tsilva.eu/"]){
    await assert.rejects(readDocument(null,sites.aigrounds,url,AbortSignal.timeout(10000)),/registered/);
  }
});

test("superseded release skips all network access",async()=>{
  const site=sites.demolab;
  const event={action:"completed",workflow_run:{conclusion:"success",path:".github/workflows/production-delivery.yml",
    head_branch:"main",head_repository:{full_name:process.env.GITHUB_REPOSITORY,id:Number(site.id)},
    head_sha:"a".repeat(40),id:11,run_attempt:1,event:"workflow_run"}};
  const old=process.env.GITHUB_SHA;
  try {
    process.env.GITHUB_SHA="b".repeat(40);
    assert.equal(await release(site,event,()=>assert.fail("superseded")),undefined);
  } finally {
    if(old===undefined)delete process.env.GITHUB_SHA;
    else process.env.GITHUB_SHA=old;
  }
});
