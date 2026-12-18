import assert from "node:assert/strict";
import {audience,destination} from "./monitor.mjs";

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
  assert(destination(url,variant),"Unregistered public observation");
  if (!credential || (await credential).until<=Date.now()) credential=token();
  const r=await fetch(audience+"/observe",{method:"POST",redirect:"error",signal:AbortSignal.timeout(25000),
    headers:{Authorization:"Bearer "+(await credential).value,"Content-Type":"application/json"},
    body:JSON.stringify({url,variant})});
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

export async function readCache(url,extra={}) {
  const query=url.endsWith("?cache_probe=1");
  const variants={"{}":"public",'{"cookie":"cache_probe=1"}':"cookie",
    '{"authorization":"Bearer cache-probe"}':"authorization",'{"range":"bytes=0-242"}':"range",
    '{"Sec-Purpose":"prefetch"}':"prefetch"};
  const variant=variants[JSON.stringify(extra)];
  assert(variant && (!query || variant==="public"));
  const r=await readPublic(query?url.split("?")[0]:url,query?"query":variant);
  return {status:r.status,headers:Object.fromEntries(r.headers),body:await r.text()};
}
