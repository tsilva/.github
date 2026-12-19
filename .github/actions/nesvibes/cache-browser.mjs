import assert from "node:assert/strict";
import {PublicAssetChallenge} from "../publish-r2-assets/assets.mjs";
import {start} from "../publish-r2-assets/observer.mjs";
import {cacheTarget,readCache} from "./monitor-client.mjs";

// A separate context for every observation prevents probes from sharing cookies
// or a browser cache. Never forward the monitor identity or execute site code.
async function documentRead({browser,navigate},{target:{url,headers},kind}) {
  const context=await browser.createBrowserContext();
  try {
    const page=await context.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setCacheEnabled(false);
    await page.setBypassServiceWorker(true);
    if(kind==="cookie") {
      await context.setCookie({name:"cache_probe",value:"1",domain:new URL(url).hostname,path:"/",secure:true});
    } else if(!headers.Accept) await page.setExtraHTTPHeaders(headers);

    const cdp=await page.createCDPSession();
    await cdp.send("Network.enable");
    const sent=new Map(),wireStatuses=[];
    cdp.on("Network.responseReceivedExtraInfo",event=>{
      if(event.statusCode>=200)wireStatuses.push(event.statusCode);
    });
    let documentId;
    cdp.on("Network.requestWillBeSent",event=>{
      if(event.type==="Document" && event.request.url===url)documentId=event.requestId;
    });
    cdp.on("Network.requestWillBeSentExtraInfo",event=>{
      const fields=Object.entries(event.headers).filter(([name])=>!name.startsWith(":"));
      sent.set(event.requestId,new Headers(fields));
    });
    // Chromium may pause the same document GET twice before returning a
    // response. Permit only that navigation, never a redirect or a subresource.
    const {frameTree}=await cdp.send("Page.getFrameTree");
    let pauses=0,received=false;
    cdp.on("Network.responseReceived",event=>{
      if(event.type==="Document" && event.response.url===url)received=true;
    });
    cdp.on("Fetch.requestPaused",event=>{
      const {requestId,request}=event;
      if(!received && event.resourceType==="Document" && event.frameId===frameTree.frame.id &&
         request.method==="GET" && request.url===url && !event.redirectedRequestId && ++pauses<=2) {
        return cdp.send("Fetch.continueRequest",{requestId});
      }
      return cdp.send("Fetch.failRequest",{requestId,errorReason:"BlockedByClient"});
    });
    await cdp.send("Fetch.enable",{patterns:[{urlPattern:"*",requestStage:"Request"}]});
    // Use the same locked desktop navigation and network gatherer as the
    // release asset checks. A partial response need not finish rendering.
    const firstResponse=page.waitForResponse(r=>r.url()===url && r.frame()===page.mainFrame() &&
      r.request().resourceType()==="document" && r.statusText()!=="Internal Redirect",{timeout:18000});
    const response=await Promise.race([firstResponse,navigate(page,url).then(()=>null)]);
    assert(response && response.frame()===page.mainFrame() && response.url()===url,"Unexpected main document");
    assert(!response.fromCache() && !response.fromServiceWorker(),"Expected an edge response");
    // A Chrome-internal same-URL restart is not an HTTP redirect. Insist on
    // exactly one on-wire response and reject any actual redirect status.
    assert.deepEqual(wireStatuses,[response.status()],"Unexpected network response history");
    for(const prior of response.request().redirectChain()){
      assert(prior.url()===url && prior.response()?.statusText()==="Internal Redirect","Unexpected redirect");
    }
    const actual=sent.get(documentId);
    assert(actual,"Missing browser request evidence");
    for(const [name,value] of Object.entries(headers)) {
      if(name!=="Accept")assert(actual.get(name)===value,"Missing "+name+" probe header");
    }
    for(const name of ["Cookie","Authorization","Range","Sec-Purpose"]) {
      if(!headers[name])assert(!actual.has(name),"Unexpected "+name+" header");
    }
    const result={status:response.status(),headers:response.headers()};
    assert(!("cf-mitigated" in result.headers),"Cloudflare challenge on "+kind+" probe, HTTP "+result.status);
    assert(!("set-cookie" in result.headers),"Response cookie on "+kind+" probe, HTTP "+result.status);
    assert(result.status===200 || (result.status===206 && kind==="range"),"Unexpected browser status "+result.status);
    if(kind!=="prefetch" && kind!=="public")return {...result,body:""};
    const bytes=await response.buffer();
    assert(bytes.length>0 && bytes.length<=16*1024*1024,"Invalid document size");
    return {...result,body:bytes.toString("utf8")};
  } finally {await context.close()}
}

export async function withCacheReader(operation,primary=readCache,launch=start) {
  let runtime;
  const read=async(url,extra)=>{
    try {return await primary(url,extra)}
    catch(error) {
      if(!(error instanceof PublicAssetChallenge))throw error;
      const probe=cacheTarget(url,extra);
      runtime??=launch();
      return documentRead(await runtime,probe);
    }
  };
  try {return await operation(read,async()=>read)}
  finally {if(runtime)await (await runtime).close()}
}
