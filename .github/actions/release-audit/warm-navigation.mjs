import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {navigationConfig} from "./verify/pages.mjs";

const local=createRequire(new URL("browser/package.json",import.meta.url));

// The caller validates the registered HTTPS origin and public path. A fresh
// context and a single request-stage gate isolate each anonymous document.
export async function navigate(browser,url,signal,limit) {
  signal.throwIfAborted();
  const context=await browser.createBrowserContext();
  const close=()=>context.close().catch(()=>{});
  signal.addEventListener("abort",close,{once:true});
  try {
    signal.throwIfAborted();
    const {navigationGather}=await import(local.resolve("lighthouse/core/gather/navigation-runner.js"));
    const {default:desktop}=await import(local.resolve("lighthouse/core/config/desktop-config.js"));
    const page=await context.newPage();
    await page.setBypassServiceWorker(true);
    await page.setCacheEnabled(false);
    const network=await page.createCDPSession();
    const {frameTree}=await network.send("Page.getFrameTree");
    let sent=false;
    let restarted=false;
    let size=0;
    await network.send("Network.enable");
    network.on("Network.requestWillBeSent",event=>{
      const r=event.redirectResponse;
      if(!r)return;
      const internal=r.status===307 && r.statusText==="Internal Redirect" && !r.remoteIPAddress;
      // Chromium can restart the exact same navigation for client hints.
      // No response from a remote server may reopen the request gate.
      if(internal && r.url===url && event.request.url===url && sent && !restarted &&
        event.frameId===frameTree.frame.id && event.type==="Document"){
        restarted=true;
        sent=false;
      }
    });
    network.on("Fetch.requestPaused",event=>{
      const {requestId,request,resourceType,frameId,redirectedRequestId}=event;
      const allow=!sent && resourceType==="Document" && frameId===frameTree.frame.id &&
        request.method==="GET" && request.url===url && !redirectedRequestId;
      if(allow)sent=true;
      // Lighthouse initializes its debugger on the blank page. Disable
      // scripts before permitting the first external request to leave.
      const action=allow ? page.setJavaScriptEnabled(false).then(()=>
        network.send("Fetch.continueRequest",{requestId}))
        : network.send("Fetch.failRequest",{requestId,errorReason:"BlockedByClient"});
      void action.catch(close);
    });
    await network.send("Fetch.enable",{patterns:[{urlPattern:"*",requestStage:"Request"}]});
    network.on("Network.dataReceived",({dataLength})=>{
      size+=dataLength;
      if(size>limit)void close();
    });
    const received=page.waitForResponse(res=>res.url()===url &&
      res.request().resourceType()==="document" && res.frame()===page.mainFrame(),{timeout:9500});
    const config=navigationConfig(desktop,true);
    const navigation=navigationGather(page,url,{config,flags:{logLevel:"error",channel:"cli"}});
    const res=await Promise.race([received,navigation.then(()=>null)]);
    assert(sent && res && res.url()===url && !res.fromCache() && !res.fromServiceWorker());
    assert.equal(res.status(),200,"Unexpected public document status "+res.status());
    const headers=res.headers();
    assert(size<=limit && Number(headers["content-length"]??0)<=limit,"Oversized public document");
    const bytes=await res.content();
    assert(bytes.length<=limit,"Oversized public document");
    return {status:res.status(),headers,body:Buffer.from(bytes).toString()};
  } finally {
    signal.removeEventListener("abort",close);
    await close();
  }
}
