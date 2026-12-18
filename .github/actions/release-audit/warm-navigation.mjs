import assert from "node:assert/strict";
import {Worker,isMainThread,parentPort,workerData} from "node:worker_threads";
import {createRequire} from "node:module";
import {navigationConfig} from "./verify/pages.mjs";

const local=createRequire(new URL("browser/package.json",import.meta.url));

// The caller validates the registered HTTPS origin and public path. A fresh
// context and a single request-stage gate isolate each anonymous document.
export async function navigate(browser,url,signal,limit) {
  signal.throwIfAborted();
  const context=await browser.createBrowserContext();
  // Keep the collector's timers inside the same short-lived worker model
  // as the release check. Always dispose of the isolated context.
  let worker;
  let abort;
  try {
    signal.throwIfAborted();
    worker=new Worker(new URL(import.meta.url),{execArgv:[],workerData:{
      endpoint:browser.wsEndpoint(),id:context.id,url,limit
    }});
    return await new Promise((resolve,reject)=>{
      abort=()=>reject(signal.reason);
      signal.addEventListener("abort",abort,{once:true});
      worker.once("error",reject);
      worker.once("exit",()=>reject(Error("Incomplete release navigation")));
      worker.once("message",resolve);
    });
  } finally {
    if(abort)signal.removeEventListener("abort",abort);
    try { await context.close(); } finally { await worker?.terminate(); }
  }
}

async function collect({endpoint,id,url,limit}){
  const locked=createRequire(local.resolve("lighthouse"));
  const {connect}=await import(locked.resolve("puppeteer-core"));
  const browser=await connect({browserWSEndpoint:endpoint,defaultViewport:null});
  const context=browser.browserContexts().find(c=>c.id===id);
  assert(context,"Missing isolated browser context");
  // The parent closes the context before terminating this worker. Detaching
  // this session first could inadvertently resume a paused request.
  {
    const {navigationGather}=await import(local.resolve("lighthouse/core/gather/navigation-runner.js"));
    const {default:desktop}=await import(local.resolve("lighthouse/core/config/desktop-config.js"));
    const page=await context.newPage();
    await page.setBypassServiceWorker(true);
    await page.setCacheEnabled(false);
    const network=await page.createCDPSession();
    const {frameTree}=await network.send("Page.getFrameTree");
    let sent=false;
    let restarted=false;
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
    const received=new Promise((resolve,reject)=>{
      network.on("Fetch.requestPaused",event=>{
        const {requestId,request,resourceType,frameId,redirectedRequestId}=event;
        const document=resourceType==="Document" && frameId===frameTree.frame.id &&
          request.method==="GET" && request.url===url && !redirectedRequestId;
        if(document && sent && event.responseStatusCode){
          // Keep the response paused until the owning context closes.
          // Chromium never receives a body to render or a redirect to follow.
          resolve(readResponse(network,event,limit));
          return;
        }
        const allow=document && !sent && !event.responseStatusCode && !event.responseErrorReason;
        if(allow)sent=true;
        const action=allow ? network.send("Fetch.continueRequest",{requestId,interceptResponse:true})
          : network.send("Fetch.failRequest",{requestId,errorReason:"BlockedByClient"});
        void action.catch(reject);
      });
    });
    await network.send("Fetch.enable",{patterns:[{urlPattern:"*",requestStage:"Request"}]});
    const config=navigationConfig(desktop,true);
    const navigation=navigationGather(page,url,{config,flags:{logLevel:"error",channel:"cli"}});
    return await Promise.race([received,navigation.then(()=>{throw Error("Missing public response")})]);
  }
}

async function readResponse(network,event,limit){
  const {requestId,responseStatusCode:status,responseHeaders}=event;
  assert.equal(status,200,"Unexpected public document status "+status);
  const headers=Object.create(null);
  for(const {name,value} of responseHeaders){
    const key=name.toLowerCase();
    headers[key]=headers[key]===undefined ? value : headers[key]+", "+value;
  }
  assert(Number(headers["content-length"]??0)<=limit,"Oversized public document");
  const {stream}=await network.send("Fetch.takeResponseBodyAsStream",{requestId});
  const chunks=[];
  let size=0;
  while(true){
    const {data,base64Encoded,eof}=await network.send("IO.read",{handle:stream,size:65536});
    const bytes=Buffer.from(data,base64Encoded?"base64":"utf8");
    size+=bytes.length;
    assert(size<=limit,"Oversized public document");
    chunks.push(bytes);
    if(eof)break;
  }
  return {status,headers,body:Buffer.concat(chunks).toString()};
}

if(!isMainThread)parentPort.postMessage(await collect(workerData));
