import {requireEdgeHits} from "./delivery.mjs";
import {verifyHeaders} from "./assets.mjs";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createRequire} from "node:module";
import {fileURLToPath,pathToFileURL} from "node:url";
import {protectedSites} from "./unfinished/policy.mjs";
import {navigationConfig} from "../release-audit/verify/pages.mjs";

export async function start() {
  const pkg = new URL("../release-audit/browser/package.json",import.meta.url);
  const local = createRequire(pkg);
  const env = {PATH:process.env.PATH,HOME:process.env.HOME,CI:"true"};
  execFileSync("corepack",["pnpm","install","--frozen-lockfile","--ignore-scripts","--prefer-offline"],{
    cwd:fileURLToPath(new URL(".",pkg)),env,timeout:90000,stdio:"inherit",
  });
  const deps = createRequire(local.resolve("lighthouse"));
  const load = (resolver,id) => import(pathToFileURL(resolver.resolve(id)).href);
  const [{launch},{connect},{navigationGather},{default:desktop}] = await Promise.all([
    load(deps,"chrome-launcher"),load(deps,"puppeteer-core"),
    load(local,"lighthouse/core/gather/navigation-runner.js"),load(local,"lighthouse/core/config/desktop-config.js"),
  ]);
  const chrome = await launch({chromePath:"/usr/bin/google-chrome",env,
    chromeFlags:["--headless","--no-sandbox","--disable-dev-shm-usage"]});
  try {
    const browser = await connect({browserURL:"http://localhost:"+chrome.port,defaultViewport:null});
    return {browser,close:()=>chrome.kill(),navigate:(page,url)=>navigationGather(page,url,
      {config:navigationConfig(desktop,true),flags:{logLevel:"error",channel:"cli"}})};
  } catch(error) { await chrome.kill(); throw error; }
}

// The browser has no Vercel session. Observe the first response without
// visiting the destination of a sign-in redirect or loading other resources.
async function protectedRead({browser,navigate},url) {
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    let reply;
    page.on("response",response=>{
      if(!reply && response.url()===url && response.statusText()!=="Internal Redirect") reply=response;
    });
    await page.setRequestInterception(true);
    page.on("request",r=>void (r.url()===url || r.url()==="about:blank" ? r.continue() : r.abort()));
    try { await navigate(page,url); }
    catch(error) { if(reply?.status()!==302) throw error; }
    assert(reply && !reply.fromCache() && !reply.fromServiceWorker(),"Missing live protected response");
    return new Response(null,{status:reply.status(),headers:reply.headers()});
  } finally {await context.close()}
}

// Execute only this fixed test harness in a new browser context. Never
// execute downloaded scripts or give the page the expected digests.
async function measure(jobs) {
  const results = [];
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const index = next++;
      const {url, range, size} = jobs[index];
      const read = async partial => {
        const response = await fetch(url,{credentials:"omit",redirect:"error",signal:AbortSignal.timeout(45000),
          headers:partial ? {Range:"bytes=0-0"} : {}});
        if(response.status !== (partial ? 206 : 200) || response.url!==url) throw Error("Unexpected public response");
        const reader = response.body.getReader();
        const bytes = new Uint8Array(partial ? 1 : size);
        let offset = 0;
        for(;;) {
          const {value,done} = await reader.read();
          if(done) break;
          bytes.set(value,offset);
          offset+=value.length;
        }
        if(offset!==bytes.length) throw Error("Wrong response size");
        return bytes;
      };
      const bytes=await read(false);
      const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
      if(range && (await read(true))[0]!==bytes[0]) throw Error("Wrong range byte");
      results[index]={url,size:bytes.length,sha256:Array.from(digest,n=>n.toString(16).padStart(2,"0")).join("")};
    }
  }
  await Promise.all(Array.from({length:Math.min(6,jobs.length)},worker));
  return results;
}

export function verifyMeasured(checks,results,responses,site) {
  assert.equal(results.length,checks.length);
  for(const [i,{asset,anonymous,range}] of checks.entries()) {
    const {url,size,sha256}=asset;
    assert.deepEqual(results[i],{url,size,sha256},"Incorrect browser bytes for "+url);
    const replies=responses.get(url);
    assert.equal(replies?.length,range ? 2 : 1,"Missing or duplicate response for "+url);
    verifyHeaders(asset,replies[0],{site,anonymous});
    if(range) verifyHeaders(asset,replies[1],{site,partial:true});
  }
}

async function observeBatch({browser,navigate},checks,site,cdn,anonymous) {
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    const fixture = (anonymous ? cdn : site)+"/__release_check__";
    const jobs=checks.map(({asset:{url,size},range})=>({url,size,range}));
    const allowed=new Set(jobs.map(j=>j.url));
    assert.equal(allowed.size,jobs.length);
    const data=JSON.stringify(jobs).replaceAll("<","\\u003c");
    const body="<html><title>Asset check</title><body>Release check<script>window.checks=("+measure.toString()+")("+data+")</script></body></html>";
    const responses=new Map();
    await page.setCacheEnabled(false);
    await page.setRequestInterception(true);
    page.on("request",r=>{
      if(r.url()===fixture) return void r.respond({status:200,contentType:"text/html",body});
      if(r.url()==="about:blank" || (r.method()==="GET" && allowed.has(r.url()) && !r.redirectChain().length))
        return void r.continue();
      void r.abort();
    });
    page.on("response",r=>{
      if(!allowed.has(r.url()) || r.statusText()==="Internal Redirect") return;
      const list=responses.get(r.url())??[];
      list.push({status:r.fromCache()||r.fromServiceWorker() ? 0 : r.status(),headers:new Headers(r.headers())});
      responses.set(r.url(),list);
    });
    await navigate(page,fixture);
    assert.equal(page.url(),fixture);
    verifyMeasured(checks,await page.evaluate(()=>window.checks),responses,site);
    return new Map([...responses].map(([url,replies])=>[url,replies[0].headers]));
  } finally {await context.close()}
}

export async function withObserver({site,cdn},operation,open=start) {
  let runtime, queue=Promise.resolve(), probes=0;
  const read=async(url,options)=>{
    const dest=new URL(url);
    assert(!cdn && (site==="https://reshoot.tsilva.eu" || ([...protectedSites.values()].some(p=>p.site===site) && dest.href===site+"/")) && dest.origin===site &&
      options.redirect==="manual" && !dest.username && !dest.password && !dest.hash);
    probes++;
    runtime ??=open();
    const task=queue.then(async()=>protectedRead(await runtime,url));
    queue=task.catch(()=>{});
    return task;
  };
  read.batch=async checks=>{
    for(const {asset} of checks) {
      const dest=new URL(asset.url);
      assert(cdn && dest.origin===cdn && dest.pathname.startsWith("/site-assets/") &&
        !dest.username && !dest.password && !dest.hash && dest.href===asset.url);
    }
    probes+=checks.length;
    runtime ??=open();
    for(const anonymous of [false,true]) {
      const group=checks.filter(check=>check.anonymous===anonymous);
      for(let i=0;i<group.length;i+=48) {
        await requireEdgeHits(group.slice(i,i+48),async pending=>
          observeBatch(await runtime,pending,site,cdn,anonymous));
      }
    }
  };
  try {return await operation(read)}
  finally {
    if(runtime) {
      await queue;
      await (await runtime).close();
      console.log("Hosted browser observations:",probes);
    }
  }
}
