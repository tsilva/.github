import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {setTimeout as sleep} from "node:timers/promises";
import sites from "./cache-sites.json" with {type:"json"};

export function registered(env) {
  const name = env.GITHUB_REPOSITORY.split("/")[1];
  const site = sites[name];
  assert(site && env.GITHUB_REPOSITORY === "tsilva/"+name && site.id === env.GITHUB_REPOSITORY_ID, "Unregistered cache policy");
  return site;
}

export function inspectHTML({status, headers, body}, expected) {
  const cc = headers["cache-control"]?.toLowerCase().split(/,\s*/) || [];
  assert(status === 200 && /^text\/html\b/i.test(headers["content-type"]), "Invalid public HTML");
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

// Isolated navigation contexts keep cookies, browser cache and challenge state
// separate. Only retrieve the document. The release collector checks bundles.
export async function browserCheck(fn) {
  const local=createRequire(new URL("browser/package.json",import.meta.url));
  const locked=createRequire(local.resolve("lighthouse"));
  const {launch}=await import(locked.resolve("chrome-launcher"));
  const {connect}=await import(locked.resolve("puppeteer-core"));
  const chrome=await launch({chromePath:"/usr/bin/google-chrome",chromeFlags:["--headless","--no-sandbox","--disable-dev-shm-usage"]});
  try {
    const browser=await connect({browserURL:"http://127.0.0.1:"+chrome.port});
    async function read(url, extra={}) {
      const ctx=await browser.createBrowserContext();
      try {
        const page=await ctx.newPage();
        await page.setJavaScriptEnabled(false);
        await page.setExtraHTTPHeaders(extra);
        await page.setRequestInterception(true);
        page.on("request", r=> r.isNavigationRequest() && r.url()===url ? r.continue() : r.abort());
        const res=await page.goto(url,{waitUntil:"domcontentloaded",timeout:10000});
        assert(res && res.url()===url && !res.fromCache() && !res.fromServiceWorker());
        const headers=res.headers();
        return {headers,status:res.status(),body:Object.keys(extra).length?"":await res.text()};
      } finally { await ctx.close(); }
    }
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
  for(let i=0;i<cases.length;i+=3)await Promise.all(cases.slice(i,i+3).map(async ([suffix,headers])=>{
    try{bypass(await read(url+suffix,headers))}catch(e){throw Error(url+" "+(suffix||Object.keys(headers)[0])+" "+e.message)}
  }));
  return cases.length;
}
