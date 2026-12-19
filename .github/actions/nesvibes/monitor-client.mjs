import assert from "node:assert/strict";
import {PublicAssetChallenge} from "../publish-r2-assets/assets.mjs";
import {audience,destination,observe} from "./monitor.mjs";

let credential;
async function token() {
  const url=new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set("audience",audience);
  const r=await fetch(url,{headers:{Authorization:"Bearer "+process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN},
    redirect:"error",signal:AbortSignal.timeout(12000)});
  assert.equal(r.status,200,"Monitor identity request failed");
  const {value}=await r.json();
  assert(value && typeof value==="string");
  return {value,until:Date.now()+120000};
}

export async function readPublic(url,variant="public") {
  const target=destination(url,variant);
  assert(target,"Unregistered public observation");
  if (!credential || (await credential).until<=Date.now()) credential=token();
  let r=await fetch(audience+"/observe",{method:"POST",redirect:"error",signal:AbortSignal.timeout(25000),
    headers:{Authorization:"Bearer "+(await credential).value,"Content-Type":"application/json"},
    body:JSON.stringify({url,variant})});
  // Rebuild the public request from the allowlist. Never forward the monitor's identity.
  if(r.status===502 && r.headers.get("x-observation-failure")==="challenge") {
    await r.body?.cancel();
    r=await observe(target,fetch);
    if(r.status===502 && r.headers.get("x-observation-failure")==="challenge")
      throw new PublicAssetChallenge("Both public observations challenged for "+url);
  }
  assert.equal(r.status,200,"Observation failed for "+url+" ("+variant+", HTTP "+r.status+")");
  const {status,headers}=JSON.parse(decodeURIComponent(r.headers.get("x-observation")));
  assert([200,206,503].includes(status) && !headers["cf-mitigated"] && !headers["set-cookie"]);
  const chunks=[];
  let size=0;
  for await (const chunk of r.body) {
    size+=chunk.length;
    assert(size<=16*1024*1024,"Oversized public object");
    chunks.push(chunk);
  }
  return new Response(Buffer.concat(chunks),{status,headers});
}

export function cacheTarget(url,extra={}) {
  const query=url.endsWith("?cache_probe=1");
  const variants={"{}":"public",'{"cookie":"cache_probe=1"}':"cookie",
    '{"authorization":"Bearer cache-probe"}':"authorization",'{"range":"bytes=0-242"}':"range",
    '{"Sec-Purpose":"prefetch"}':"prefetch"};
  const variant=variants[JSON.stringify(extra)];
  assert(variant && (!query || variant==="public"));
  const address=query?url.slice(0,-"?cache_probe=1".length):url;
  const kind=query?"query":variant;
  const target=destination(address,kind);
  assert(target && target.url===url && /^https:\/\/nesvibes\.tsilva\.eu\/(?:play\/[a-z0-9-]+)?$/.test(address),
    "Unregistered cache probe");
  return {address,kind,target};
}

export async function readCache(url,extra) {
  const {address,kind}=cacheTarget(url,extra);
  const r=await readPublic(address,kind);
  return {status:r.status,headers:Object.fromEntries(r.headers),body:await r.text()};
}
