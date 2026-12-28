import {Agent,get} from "node:https";
import {Worker,isMainThread,parentPort,workerData} from "node:worker_threads";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {setTimeout as sleep} from "node:timers/promises";
import {navigationConfig,prepareDocument,readDocument} from "./verify/pages.mjs";
import sites from "./cache-sites.json" with {type:"json"};

export function registered(env) {
  const name = env.GITHUB_REPOSITORY.split("/")[1];
  const site = sites[name];
  assert(site && env.GITHUB_REPOSITORY === "tsilva/"+name && site.id === env.GITHUB_REPOSITORY_ID, "Unregistered cache policy");
  return site;
}

export function inspectHTML({status, headers, body}, expected) {
  const cc = headers["cache-control"]?.toLowerCase().split(/,\s*/) || [];
  assert(status === 200 && /^text\/html\b/i.test(headers["content-type"]), "Invalid public HTML "+status+" "+headers["content-type"]);
  assert(!headers["cf-mitigated"] && !headers["set-cookie"], "Challenge or cookie on public HTML");
  assert(cc.includes("max-age=0") && !cc.includes("immutable") &&
    !cc.some(c => c.startsWith("max-age=") && c !== "max-age=0"), "Browser must revalidate");
  const release = body.match(/<html\b[^>]*\bdata-dpl-id="(gha-[1-9]\d*-[1-9]\d*)"/i)?.[1];
  assert(release && (!expected || release === expected), "Stale or missing release " + release);
  const pop = headers["cf-ray"]?.match(/-([A-Z]{3})$/)?.[1];
  assert(pop,"Missing Cloudflare location");
  const age = Number(headers.age ?? 0);
  assert(Number.isSafeInteger(age) && age>=0 && age<86400,"Unexpected cache age");
  return {release, pop, age, cache:headers["cf-cache-status"], at:Date.now()};
}

function checkWindow(before, after, ttl, retry=false) {
  assert.equal(before.cache,"HIT");
  assert(retry || before.release !== after.release,"Previous release survived purge");
  assert(before.at + (ttl-before.age)*1000 > after.at,"Previous entry expired during verification");
}

export function transition(before, after, ttl, retry=false) {
  assert.equal(after.cache,"HIT","Expected warm HTML");
  if (!before) return;
  assert.equal(before.pop,after.pop,"Cloudflare location changed");
  checkWindow(before,after,ttl,retry);
}

export function bypass({status,headers}) {
  assert([200,206].includes(status) && !headers["cf-mitigated"] &&
    ["BYPASS","DYNAMIC"].includes(headers["cf-cache-status"]), "Expected an uncached response, got "+status+" "+headers["cf-cache-status"]);
}

// Use the same locked desktop navigation collector as release verification.
export async function browserCheck(fn) {
  const local=createRequire(new URL("browser/package.json",import.meta.url));
  const locked=createRequire(local.resolve("lighthouse"));
  const {launch}=await import(locked.resolve("chrome-launcher"));
  const {connect}=await import(locked.resolve("puppeteer-core"));
  const chrome=await launch({chromePath:"/usr/bin/google-chrome",chromeFlags:["--headless","--no-sandbox","--disable-dev-shm-usage"]});
  try {
    const browser=await connect({browserURL:"http://127.0.0.1:"+chrome.port});

    const observeOnce=(url,extra={},contextId)=>new Promise((resolve,reject)=>{
      const worker=new Worker(new URL(import.meta.url),{workerData:{url,extra,contextId,browserURL:"http://127.0.0.1:"+chrome.port},execArgv:[]});
      worker.once("error",reject);
      worker.once("message",value=>{resolve(value);void worker.terminate()});
      worker.once("exit",()=>reject(Error("Incomplete observation")));
    });
    // Bound the hosted runner load when checking more than one route.
    const queued=[];
    let active=0;
    const read=async(url,extra,contextId)=>{
      if(active>=8)await new Promise(resolve=>queued.push(resolve));
      else active++;
      try {
        return await attempt(url,extra,contextId);
      } finally {
        if(queued.length)queued.shift()();
        else active--;
      }
    };
    const attempt=async(url,extra,contextId)=>{
      try { return await observeOnce(url,extra,contextId) }
      catch(e){
        if(!/Target closed|Session closed|Timeout|ECONNRESET/.test(e.message))throw e;
        return observeOnce(url,extra,contextId);
      }
    };
    const session=async()=>{
      const ctx=await browser.createBrowserContext();
      assert(ctx.id,"Missing observer context");
      return async url=>{
        const cookies=await ctx.cookies();
        if(cookies.length)await ctx.deleteCookie(...cookies);
        return read(url,{},ctx.id);
      };
    };
    try {return await fn(read,session)} finally {browser.disconnect()}
  } finally { await chrome.kill(); }
}

export async function warm(read,url,expected,before,ttl=86400,retry=false) {
  for(let n=0;;n++){
    try {
      const current=inspectHTML(await read(url),expected);
      console.log(url,current.cache,current.release,current.pop,current.age);
      transition(before,current,ttl,retry);
      return current;
    } catch (e) {
      if(n===3)throw e;
      console.log("Retry",url,e.message);
      await sleep([250,750,1500][n]);
    }
  }
}

// Only the last pre-cache release may have no warm object to replace.
// Never let missing cache evidence on a subsequent release reopen enrollment.
export async function onlyFansBaseline(read,url) {
  assert.equal(url,"https://onlyfans.tsilva.eu/");
  const release="gha-52318745346-1";
  for(let n=0;n<2;n++){
    const response=await read(url);
    const {status,headers,body}=response;
    if(n===0 && !body.includes('data-dpl-id="'+release+'"'))return warm(read,url);
    bypass(response);
    assert.equal(status,200);
    assert.match(headers["content-type"],/^text\/html\b/i);
    assert.equal(headers["cache-control"],"private, no-store");
    assert(!headers["set-cookie"]);
    // Vercel can supply Age on static output even when Cloudflare bypasses it.
    if(headers.age!==undefined){
      assert.equal(headers["x-vercel-cache"],"HIT");
      assert.match(headers.age,/^\d+$/);
    }
    assert.equal(body.match(/<html\b[^>]*\bdata-dpl-id="([^"]+)"/i)?.[1],release);
  }
  return {release,bootstrap:true};
}

export async function variants(read,url,framework) {
  const cases=[["?cache_probe=1",{}],["",{cookie:"cache_probe=1"}],["",{authorization:"Bearer cache-probe"}],["",{range:"bytes=0-242"}]];
  if(framework==="onlyfans")cases.push(["",{origin:"https://onlyfans.tsilva.eu"}]);
  if(framework==="next" || framework==="onlyfans")cases.push(["",{rsc:"1"}],["",{"next-router-prefetch":"1"}]);
  const values=await Promise.allSettled(cases.map(async ([suffix,headers])=>{
    try{bypass(await read(url+suffix,headers))}catch(e){throw Error(url+" "+(suffix||Object.keys(headers)[0])+" "+e.message)}
  }));
  const errors=values.filter(x=>x.status==="rejected").map(x=>x.reason.message);
  if(errors.length)throw Error(errors.join(", "));
  return cases.length;
}

// These probes validate response headers only. Keep canonical reads intact.
const playQueries = new Set(["/play/", "/play/index.html"].map(
  path => "https://dontflinch.tsilva.eu" + path + "?cache_probe=1"
));
export function needsDocument(url, extra) {
  return !Object.keys(extra).length && !playQueries.has(url);
}

async function observe({url,extra,contextId,browserURL}) {
  const local=createRequire(new URL("browser/package.json",import.meta.url));
  const locked=createRequire(local.resolve("lighthouse"));
  const {connect}=await import(locked.resolve("puppeteer-core"));
  const {navigationGather}=await import(local.resolve("lighthouse/core/gather/navigation-runner.js"));
  const {default:desktop}=await import(local.resolve("lighthouse/core/config/desktop-config.js"));
  const browser=await connect({browserURL,defaultViewport:null});
  const ctx=contextId ? browser.browserContexts().find(c=>c.id===contextId) : await browser.createBrowserContext();
  assert(ctx, 'Missing observer context');
  try{
    const page=await ctx.newPage();
    await page.setCacheEnabled(false);
    const includeBody = needsDocument(url, extra);
    if (includeBody) await prepareDocument(page,url);
    const received = new Promise(resolve=>page.on("response",response=>{
      if(response.request().resourceType()==="document" && response.frame()===page.mainFrame())resolve(response);
    }));
    const config=navigationConfig(desktop,true);
    config.settings.extraHeaders=extra;
    config.settings.blockedUrlPatterns.push("*.woff*","*.png","*.mp4","*.webp","*.js","*.css");
    // Only the main response matters. Do not wait for paint or for a
    // partial document or framework payload to become interactive.
    const navigation=navigationGather(page,url,{config,flags:{logLevel:"error",channel:"cli"}});
    const res=await Promise.race([received,navigation.then(()=>null)]);
    assert(res && res.url()===url && !res.fromCache() && !res.fromServiceWorker());
    const sent=res.request().headers();
    for(const [key,value] of Object.entries(extra))assert(sent[key]===value,"Missing "+key+" probe header");
    return {headers:res.headers(),status:res.status(),body:includeBody ? await readDocument(res) : ""};
  } finally {
    // All contexts belong to this short-lived browser. Closing one while
    // another collector attaches can abort the peer target. The parent
    // terminates Chrome after draining the complete batch.
    browser.disconnect();
  }
}
if(!isMainThread)parentPort.postMessage(await observe(workerData));

// The gate already warmed one entry per URL. Keep two additional isolated
// contexts open while the existing evidence pipe waits for promotion. Routing
// can change between requests, so only pair observations from the same PoP.
export async function prepareObservers(url,baseline,session,wire) {
  assert.equal(baseline.cache,"HIT");
  const contexts=await Promise.all([session(),session()]);
  const entries=[baseline];
  const attempts=await Promise.allSettled([
    ...contexts.map(read=>warm(read,url,baseline.release)),
    ...(wire?[warm(wire,url,baseline.release)] : [])
  ]);
  for(const item of attempts){
    if(item.status==="fulfilled") entries.push(item.value);
    else console.log("Additional warm observation unavailable",url);
  }
  return {contexts,entries,wire:wire && attempts.at(-1).status==="fulfilled" ? wire : undefined};
}

export function paired(entries, current, expected, ttl) {
  assert.equal(current.release,expected,"Wrong promoted release");
  const before=entries.find(item=>item.pop===current.pop);
  assert(before,"Missing prior HIT at this Cloudflare location");
  assert(entries.every(item=>item.release===entries[0].release),"Mixed warm evidence");
  transition(before,current,ttl);
  return before;
}

class StaleResponse extends Error {}

export async function replacement({entries,contexts,wire},url,expected,ttl,pause=sleep) {
  assert(entries.length,"Missing warm baseline");
  const locations=new Set(entries.map(entry=>entry.pop));
  const readers=wire?[...contexts,wire]:contexts;
  let consecutive=0;
  let staleError;
  for(let n=0;n<5;n++){
    let browserHit=false;
    const results=await Promise.allSettled(readers.map(async read=>{
      // The persistent socket is diagnostic. Losing it during a routing
      // change must not discard both browser observations. Validate every
      // response we do receive, including the diagnostic response.
      let response;
      try { response=await read(url); }
      catch(error){
        if(read!==wire)throw error;
        console.log("Additional HTTPS observation unavailable",url);
        return {};
      }
      const current=inspectHTML(response);
      console.log(url,current.cache,current.release,current.pop,current.age);
      if(current.release!==expected)throw new StaleResponse("Stale response at "+current.pop);
      if(read!==wire && current.cache==="HIT")browserHit=true;
      if(locations.has(current.pop))return {current,before:paired(entries,current,expected,ttl)};
      assert.equal(current.cache,"HIT","Expected warm HTML");
      for(const entry of entries){
        assert.equal(entry.release,entries[0].release,"Mixed warm evidence");
        checkWindow(entry,current,ttl);
      }
      return {current};
    }));
    const match=results.find(item=>item.status==="fulfilled" && item.value.before);
    const stale=results.find(item=>item.status==="rejected" && item.reason instanceof StaleResponse);
    if(match && !stale && browserHit)return match.value;
    // A changed route cannot prove eviction at the original location. Only
    // report freshness elsewhere after two complete, independent rounds.
    if(stale)staleError=stale.reason;
    const clean=!staleError && contexts.length>=2 && browserHit &&
      results.every(item=>item.status==="fulfilled" && !item.value.before);
    consecutive=clean ? consecutive+1 : 0;
    if(consecutive===2){
      const current=results[0].value.current;
      return {current,previousLocations:[...locations]};
    }
    if(n===4 && match && !stale)throw Error("Missing browser HIT for promoted release");
    if(n===4)throw staleError ?? results.find(item=>item.status==="rejected")?.reason ??
      Error("Insufficient fresh browser HITs after Cloudflare routing changed");
    await pause([150,300,600,1200][n]);
  }
}

// Keep the diagnostic connection on one registered homepage. No redirects.
export function wireReader(site=sites.demolab) {
  assert(site===sites.demolab || site===sites.llame || site===sites["curriculum-vitae"],"Unregistered HTTPS observer");
  const client=site===sites["curriculum-vitae"] ? "curriculum-vitae" : site===sites.llame ? "LLAME" : "DemoLab";
  return httpsReader("https://"+site.host+"/",client);
}

// Navigations normally omit Origin. Cloudflare caches an explicit Origin
// separately, so a warm navigation alone cannot prove both were replaced.
export async function verifyRiftburnOrigin(expected,open=httpsReader) {
  const origin="https://riftburn.tsilva.eu",url=origin+"/";
  const client=open(url,"Riftburn");
  try {
    return await warm(target=>client.read(target,{Origin:origin}),url,expected);
  } finally {client.close()}
}

function httpsReader(target,client) {
  const agent=new Agent({keepAlive:true,maxSockets:1,timeout:120000});
  function read(url,extra={}) {
    assert.equal(url,target);
    return new Promise((resolve,reject)=>{
      const req=get(url,{agent,signal:AbortSignal.timeout(8000),headers:{
        "User-Agent":client+"-Release-Verification/1.0 (+https://github.com/tsilva/"+client.toLowerCase()+")",...extra
      }},res=>{
        let body="";
        res.setEncoding("utf8");
        res.on("data",chunk=>{
          body+=chunk;
          if(body.length>1048576)res.destroy(Error("Oversized HTML response"));
        });
        res.on("error",reject);
        res.on("end",()=>resolve({body,headers:res.headers,status:res.statusCode}));
      });
      req.on("error",reject);
    });
  }
  return {read,close:()=>agent.destroy()};
}

// Speed Brain never warms a cold edge. Use a single connection for the
// normal GET and its prefetch, and rewarm if routing changes between them.
export async function verifyPrefetch(site,expected,open=httpsReader) {
  assert(Object.values(sites).includes(site) && site.samples?.length,"Unregistered prefetch target");
  const url="https://"+site.host+site.samples[0];
  const client=open(url,site.host.split(".")[0]);
  try {
    for(let attempt=0;attempt<3;attempt++){
      await warm(client.read,url,expected);
      const response=await client.read(url,{"Sec-Purpose":"prefetch"});
      if(response.status===503 && response.headers["cf-speculation-refused"] &&
         !response.body && attempt<2)continue;
      const hit=inspectHTML(response,expected);
      assert.equal(hit.cache,"HIT","Prefetch did not reuse cached HTML for "+url);
      return hit;
    }
  } finally {client.close()}
}

export async function wireVariants(url,open=wireReader) {
  // Desktop navigation lowercases these names. Test the original wire casing too.
  const cases=[{Authorization:"Bearer public-cache-probe"},{Range:"bytes=0-63"},
    {RSC:"1"},{"Next-Router-Prefetch":"1"}];
  await Promise.all(cases.map(async headers=>{
    const client=open();
    try { bypass(await client.read(url,headers)) }
    finally {client.close()}
  }));
  console.log("Verified mixed-case HTTP/1.1 bypasses",cases.length);
}
