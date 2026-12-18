import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";
import {inspectHTML} from "./edge.mjs";
import sites from "./cache-sites.json" with {type:"json"};
import games from "./scummweb-pages.json" with {type:"json"};

const embed="/experimental/transformer-forward-pass.html";
const families=new Map([
  [sites.scummweb, /^\/[a-z0-9][a-z0-9-]*$/],
  [sites.aigrounds, /^\/(?:playgrounds\/[a-z0-9-]+|experimental\/transformer-forward-pass)$/],
  [sites.modelarchviz, /^\/models\/[a-z0-9-]+$/],
  [sites.llame, /^\/chat(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*)?$/],
]);

// A 103 is opportunistic. The final HTML response must consistently expose
// the registered origin, including when a cache HIT beats the hints lookup.
export function checkHint(site,link) {
  const origin=new URL(site.prefix).origin;
  assert(link?.split(",").some(entry=>{
    const [target,...params]=entry.trim().split(/\s*;\s*/);
    return (target==="<"+origin+">" || target==="<"+origin+"/>") &&
      params.some(p=>/^rel=(?:preconnect|"preconnect")$/i.test(p));
  }),"Missing preconnect Link for "+origin);
}

// Use the sitemap only as an inventory. Never follow URLs supplied by a page.
export function publicPaths(site,xml) {
  const allowed=families.get(site);
  assert(allowed,"Unknown warming policy");
  const prefix="https://"+site.host;
  const paths=new Set();
  for(const [,url] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)){
    if(url===prefix || url===prefix+"/")continue;
    const path=url.slice(prefix.length);
    assert(url.startsWith(prefix+"/") && path.length<=256 && allowed.test(path),
      "Unexpected public sitemap entry");
    paths.add(path);
    assert(paths.size<=1000,"Review sitemap growth");
  }
  assert(paths.size,"Missing public sitemap entries");
  if(site===sites.scummweb){
    assert(games.length===50 && new Set(games).size===50);
    return games.filter(path=>paths.has(path));
  }
  if(site===sites.llame)paths.add("/chat");
  if(site===sites.aigrounds)paths.add(embed);
  assert(paths.size<=128,"Register a curated set before warming a larger catalog");
  return [...paths];
}

// A fresh context prevents a response (or cookie) from one document
// influencing any other. Never execute site code or follow a redirect.
export async function readDocument(browser,site,url,signal) {
  const target=new URL(url);
  assert(Object.values(sites).includes(site) && target.origin==="https://"+site.host &&
    url===target.origin+target.pathname,"Expected a registered public document");
  const limit=site===sites.aigrounds && target.pathname===embed ? 4*1024*1024 : 2*1024*1024;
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
    await page.setRequestInterception(true);
    let sent=false;
    page.on("request",req=>{
      const allow=!sent && req.isNavigationRequest() && req.frame()===page.mainFrame() &&
        req.method()==="GET" && req.url()===url && !req.redirectChain().length;
      if(allow)sent=true;
      void (allow ? req.continue() : req.abort()).catch(()=>{});
    });
    const network=await page.createCDPSession();
    let size=0;
    await network.send("Network.enable");
    network.on("Network.dataReceived",({dataLength})=>{
      size+=dataLength;
      if(size>limit)void close();
    });
    const res=await page.goto(url,{waitUntil:"domcontentloaded",timeout:9500});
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

async function warmPage(site,path,expected,read,signal) {
  for(let n=0;n<3;n++){
    if(n)await sleep(200*n,undefined,{signal});
    const response=await read("https://"+site.host+path,signal);
    const {status,headers,body}=response;
    if(path===embed){
      // This static iframe is self-contained and has no deployment marker.
      assert(status===200 && /^text\/html\b/i.test(headers["content-type"]) &&
        body.includes("Transformer forward pass") && !headers["set-cookie"] &&
        !headers["cf-mitigated"] && /\bmax-age=0\b/.test(headers["cache-control"]));
    }else{
      inspectHTML(response,expected);
      checkHint(site,headers.link);
    }
    if(headers["cf-cache-status"]==="HIT")return;
    assert(["MISS","EXPIRED","REVALIDATED"].includes(headers["cf-cache-status"]),"Expected cacheable HTML");
  }
  throw Error("No warm HIT");
}

// The existing gate proves replacement. Check the current page before
// issuing any follow-up traffic, since a newer deployment can overtake us.
export async function warmPages(site,expected,read) {
  assert(Object.values(sites).includes(site) && /^gha-[1-9]\d*-[1-9]\d*$/.test(expected));
  const deadline=AbortSignal.timeout(90000);
  const get=url=>read(url,AbortSignal.any([deadline,AbortSignal.timeout(10000)]));
  const base="https://"+site.host;
  let home;
  await warmPage(site,"/",expected,async url=>(home=await get(url)),deadline);
  let selected=[];
  if(families.has(site)){
    const map=await get(base+"/sitemap.xml");
    assert(map.status===200 && !map.headers["set-cookie"] && !map.headers["cf-mitigated"]);
    selected=publicPaths(site,map.body);
  }else if(site===sites.demolab){
    const paths=home.body.match(/<meta name="demo-paths" content="([^"]+)">/)?.[1].split(" ");
    assert(paths?.length && paths.length<=128 && paths.every(p=>
      p.length<=256 && /^\/[a-z0-9-]+(?:\/[a-z0-9-]+){1,2}$/.test(p)),"Unexpected demo inventory");
    selected=paths;
  }else{
    assert(!site.pageSources && !site.samples,"Register public page inventory");
  }
  const excluded=new Set(["/","/sitemap.xml","/robots.txt"]);
  const queue=[...new Set([...site.routes,...selected])].filter(path=>!excluded.has(path));
  const total=1+queue.length;
  const failures=[];
  async function worker(){
    while(queue.length && !deadline.aborted){
      const path=queue.shift();
      try { await warmPage(site,path,expected,get,deadline) }
      catch { failures.push(path) }
    }
  }
  await Promise.all(Array.from({length:3},worker));
  failures.push(...queue);
  return {total,hits:total-failures.length,failures,
    retired:site===sites.scummweb?games.length-selected.length:0};
}
