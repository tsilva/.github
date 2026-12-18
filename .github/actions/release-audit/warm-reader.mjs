import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {navigationConfig} from "./verify/pages.mjs";
import sites from "./cache-sites.json" with {type:"json"};

const local=createRequire(new URL("browser/package.json",import.meta.url));

// This runs only inside our empty test document. Treat all site content as
// bytes. No parsing as a page, following redirects, cookies or subresources.
async function download(url,limit) {
  const response=await fetch(url,{credentials:"omit",redirect:"error",mode:"same-origin",
    signal:AbortSignal.timeout(9500)});
  if(response.url!==url || response.status!==200)throw Error("Unexpected status "+response.status);
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let body="",size=0;
  for(;;){
    const {value,done}=await reader.read();
    if(done)return body+decoder.decode();
    size+=value.length;
    if(size>limit){
      await reader.cancel();
      throw Error("Oversized public document");
    }
    body+=decoder.decode(value,{stream:true});
  }
}

export async function withReader(browser,site,operation) {
  assert(Object.values(sites).includes(site),"Unregistered site");
  const {navigationGather}=await import(local.resolve("lighthouse/core/gather/navigation-runner.js"));
  const {default:desktop}=await import(local.resolve("lighthouse/core/config/desktop-config.js"));
  const origin="https://"+site.host;
  const fixture=origin+"/__release_check__";
  const context=await browser.createBrowserContext();
  try {
    const page=await context.newPage();
    await page.setBypassServiceWorker(true);
    await page.setCacheEnabled(false);
    await page.setRequestInterception(true);
    const pending=new Map();
    page.on("request",req=>{
      const url=req.url(),entry=pending.get(url);
      if(url===fixture && req.isNavigationRequest())return void req.respond({status:200,
        contentType:"text/html",body:"<!doctype html><title>HTML check</title>Public release check"});
      if(req.method()==="GET" && req.resourceType()==="fetch" && !req.redirectChain().length &&
          entry && !entry.request && req.frame()===page.mainFrame()){
        entry.request=req;
        return void req.continue();
      }
      void req.abort();
    });
    await navigationGather(page,fixture,{config:navigationConfig(desktop,true),flags:{logLevel:"error",channel:"cli"}});
    assert.equal(page.url(),fixture);
    return await operation(async(url,signal)=>{
      signal.throwIfAborted();
      const target=new URL(url);
      assert(url===origin+target.pathname && url!==fixture && !pending.has(url),"Expected a registered public document");
      const limit=site===sites.aigrounds && target.pathname==="/experimental/transformer-forward-pass.html" ? 4194304 : 2097152;
      const entry={};
      pending.set(url,entry);
      const close=()=>void context.close().catch(()=>{});
      signal.addEventListener("abort",close,{once:true});
      try {
        const body=await page.evaluate(download,url,limit);
        signal.throwIfAborted();
        const response=entry.request?.response();
        assert(response && response.url()===url && !response.fromCache() && !response.fromServiceWorker());
        const headers=response.headers();
        assert(Number(headers["content-length"]??0)<=limit,"Oversized public document");
        return {status:response.status(),headers,body};
      } finally {
        signal.removeEventListener("abort",close);
        pending.delete(url);
      }
    });
  } finally {await context.close().catch(()=>{});}
}
