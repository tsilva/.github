import assert from "node:assert/strict";
import {PublicAssetChallenge} from "../publish-r2-assets/assets.mjs";
import {start} from "../publish-r2-assets/observer.mjs";
import {cacheTarget,readCache} from "./monitor-client.mjs";

// A separate context for every observation prevents probes from sharing cookies
// or a browser cache. Never forward the monitor identity or execute site code.
async function documentRead({browser,navigate},{target:{url,headers},kind}) {
  const context=await browser.createBrowserContext();
  let timer;
  try {
    const page=await context.newPage();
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
    cdp.on("Network.requestWillBeSentExtraInfo",event=>{
      const fields=Object.entries(event.headers).filter(([name])=>!name.startsWith(":"));
      sent.set(event.requestId,new Headers(fields));
    });
    // Chromium may pause the same document GET twice before returning a
    // response. Permit only that navigation, never a redirect or a subresource.
    const {frameTree}=await cdp.send("Page.getFrameTree");
    const pending=Promise.withResolvers();
    timer=setTimeout(()=>pending.reject(Error("Timed out waiting for public document")),25000);
    let pauses=0;
    cdp.on("Fetch.requestPaused",event=>{
      const {requestId,request}=event;
      if(event.resourceType!=="Document" || event.frameId!==frameTree.frame.id ||
         request.method!=="GET" || request.url!==url || event.redirectedRequestId) {
        void cdp.send("Fetch.failRequest",{requestId,errorReason:"BlockedByClient"}).catch(pending.reject);
      } else if(event.responseStatusCode || event.responseErrorReason) {
        pending.resolve(event);
      } else if(++pauses<=2) {
        void cdp.send("Fetch.continueRequest",{requestId,interceptResponse:true}).catch(pending.reject);
      } else pending.reject(Error("Unexpected document restart"));
    });
    await cdp.send("Fetch.enable",{patterns:[{urlPattern:"*",requestStage:"Request"}]});
    // Lighthouse initializes on a blank page. Keep the public response paused
    // until the context closes so no scripts run and no redirect is followed.
    const response=await Promise.race([pending.promise,navigate(page,url).then(()=>null)]);
    assert(response?.responseStatusCode,"Missing public document response");
    assert.deepEqual(wireStatuses,[response.responseStatusCode],"Unexpected network response history");
    const actual=sent.get(response.networkId);
    assert(actual,"Missing browser request evidence");
    for(const [name,value] of Object.entries(headers)) {
      if(name!=="Accept")assert(actual.get(name)===value,"Missing "+name+" probe header");
    }
    for(const name of ["Cookie","Authorization","Range","Sec-Purpose"]) {
      if(!headers[name])assert(!actual.has(name),"Unexpected "+name+" header");
    }
    const result={status:response.responseStatusCode,headers:Object.fromEntries(
      response.responseHeaders.map(({name,value})=>[name.toLowerCase(),value]))};
    assert(!("cf-mitigated" in result.headers),"Cloudflare challenge on "+kind+" probe, HTTP "+result.status);
    assert(!("set-cookie" in result.headers),"Response cookie on "+kind+" probe, HTTP "+result.status);
    assert(result.status===200 || (result.status===206 && kind==="range"),"Unexpected browser status "+result.status);
    if(kind!=="prefetch" && kind!=="public")return {...result,body:""};
    const {body,base64Encoded}=await cdp.send("Fetch.getResponseBody",{requestId:response.requestId});
    const bytes=Buffer.from(body,base64Encoded?"base64":"utf8");
    assert(bytes.length>0 && bytes.length<=16*1024*1024,"Invalid document size");
    return {...result,body:bytes.toString("utf8")};
  } finally {clearTimeout(timer);await context.close()}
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
