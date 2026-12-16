import {Worker,isMainThread,parentPort,workerData} from "node:worker_threads";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {setTimeout as sleep} from "node:timers/promises";
import {navigationConfig} from "./verify/pages.mjs";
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

export function transition(before, after, ttl, retry=false) {
  assert.equal(after.cache,"HIT","Expected warm HTML");
  if (!before) return;
  assert.equal(before.cache,"HIT");
  assert.equal(before.pop,after.pop,"Cloudflare location changed");
  assert(retry || before.release !== after.release,"Previous release survived purge");
  assert(before.at + (ttl-before.age)*1000 > after.at,"Previous entry expired during verification");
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

    const observeOnce=(url,extra={})=>new Promise((resolve,reject)=>{
      const worker=new Worker(new URL(import.meta.url),{workerData:{url,extra,browserURL:"http://127.0.0.1:"+chrome.port},execArgv:[]});
      worker.once("error",reject);
      worker.once("message",value=>{resolve(value);void worker.terminate()});
      worker.once("exit",()=>reject(Error("Incomplete observation")));
    });
    const read=async(url,extra)=>{
      try { return await observeOnce(url,extra) }
      catch(e){
        if(!/Target closed|Session closed|Timeout|ECONNRESET/.test(e.message))throw e;
        return observeOnce(url,extra);
      }
    };
    try {return await fn(read)} finally {browser.disconnect()}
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

export async function variants(read,url,framework) {
  const cases=[["?cache_probe=1",{}],["",{cookie:"cache_probe=1"}],["",{authorization:"Bearer cache-probe"}],["",{range:"bytes=0-242"}]];
  if(framework==="next")cases.push(["",{rsc:"1"}],["",{"next-router-prefetch":"1"}]);
  const values=await Promise.allSettled(cases.map(async ([suffix,headers])=>{
    try{bypass(await read(url+suffix,headers))}catch(e){throw Error(url+" "+(suffix||Object.keys(headers)[0])+" "+e.message)}
  }));
  const errors=values.filter(x=>x.status==="rejected").map(x=>x.reason.message);
  if(errors.length)throw Error(errors.join(", "));
  return cases.length;
}

async function observe({url,extra,browserURL}) {
  const local=createRequire(new URL("browser/package.json",import.meta.url));
  const locked=createRequire(local.resolve("lighthouse"));
  const {connect}=await import(locked.resolve("puppeteer-core"));
  const {navigationGather}=await import(local.resolve("lighthouse/core/gather/navigation-runner.js"));
  const {default:desktop}=await import(local.resolve("lighthouse/core/config/desktop-config.js"));
  const browser=await connect({browserURL,defaultViewport:null});
  const ctx=await browser.createBrowserContext();
  try{
    const page=await ctx.newPage();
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
    return {headers:res.headers(),status:res.status(),body:Object.keys(extra).length?"":await res.text()};
  } finally {
    // All contexts belong to this short-lived browser. Closing one while
    // another collector attaches can abort the peer target. The parent
    // terminates Chrome after draining the complete batch.
    browser.disconnect();
  }
}
if(!isMainThread)parentPort.postMessage(await observe(workerData));
