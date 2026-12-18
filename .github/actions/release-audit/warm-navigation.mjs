import assert from "node:assert/strict";

// The caller validates the registered HTTPS origin and public path. A fresh
// context and a single request-stage gate isolate each anonymous document.
export async function navigate(browser,url,signal,limit) {
  signal.throwIfAborted();
  const context=await browser.createBrowserContext();
  const close=()=>context.close().catch(()=>{});
  signal.addEventListener("abort",close,{once:true});
  try {
    signal.throwIfAborted();
    const page=await context.newPage();
    await page.setJavaScriptEnabled(false);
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
      console.log("Restart classification",JSON.stringify({internal,status:r.status,
        local:!r.remoteIPAddress,exact:r.url===url && event.request.url===url,
        internalText:r.statusText==="Internal Redirect",zero:r.encodedDataLength===0}));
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
      if(!allow && resourceType==="Document")console.log("Denied document",JSON.stringify({
        sent,main:frameId===frameTree.frame.id,method:request.method,same:url===request.url,
        redirected:!!redirectedRequestId
      }));
      if(allow)sent=true;
      const action=allow ? network.send("Fetch.continueRequest",{requestId})
        : network.send("Fetch.failRequest",{requestId,errorReason:"BlockedByClient"});
      void action.catch(close);
    });
    await network.send("Fetch.enable",{patterns:[{urlPattern:"*",requestStage:"Request"}]});
    network.on("Network.dataReceived",({dataLength})=>{
      size+=dataLength;
      if(size>limit)void close();
    });
    const res=await page.goto(url,{waitUntil:"domcontentloaded",timeout:9500}).catch(error=>{
      if(!sent)throw Error("Initial document request was not observed",{cause:error});
      throw error;
    });
    assert(sent && res && res.url()===url && !res.fromCache() && !res.fromServiceWorker());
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
