// Standalone read-only Worker. Bind the reviewed merge commit at install time.
export const revision = "__REVIEWED_SHA__";
export const audience = "https://nesvibes-edge-monitor.eng-tiago-silva.workers.dev";
const issuer = "https://token.actions.githubusercontent.com";
const site = "https://nesvibes.tsilva.eu";
const assets = "https://assets-nesvibes.tsilva.eu";
const variants = {
  public: {Accept:"text/html"},
  query: {Accept:"text/html"},
  cookie: {Cookie:"cache_probe=1"},
  authorization: {Authorization:"Bearer cache-probe"},
  range: {Range:"bytes=0-242"},
  prefetch: {"Sec-Purpose":"prefetch"},
};

export function destination(url, variant) {
  if (typeof url !== "string" || url.length > 1024 || typeof variant !== "string") return;
  const u = new URL(url);
  if (url !== u.origin + u.pathname || !Object.hasOwn(variants,variant)) return;
  if (u.origin === site && /^\/(?:play\/[a-z0-9-]+)?$/.test(u.pathname)) {
    return {url:url+(variant==="query"?"?cache_probe=1":""),headers:variants[variant]};
  }
  if (variant !== "public") return;
  if (url === site+"/sitemap.xml") return {url,headers:{Accept:"application/xml"}};
  if (u.origin === assets && /^\/site-assets\/[a-f0-9]{64}\/(?:_app\/immutable\/(?:assets|entry|nodes|chunks)\/[\w.-]+\.(?:js|css|woff2?)|roms\/(?:licensed|pdroms)\/nes\/(?:catalog\.json|library\/[\w-]+\/[\w.!-]+\.(?:nes|NES|txt)))$/.test(u.pathname))
    return {url,headers:{Origin:site}};
}

const decode = value => Uint8Array.from(atob(value.replaceAll("-","+").replaceAll("_","/")), c=>c.charCodeAt(0));
const parse = part => JSON.parse(new TextDecoder().decode(decode(part)));
let keys, refreshAt=0;

export async function authorized(token,pin,request,now=Math.floor(Date.now()/1000)) {
  if (!/^[a-f0-9]{40}$/.test(pin) || token.length>12000 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return false;
  const [header,payload,signature]=token.split(".");
  const {alg,kid}=parse(header), c=parse(payload);
  const publisher=c.job_workflow_ref==="tsilva/.github/.github/workflows/nesvibes.yml@"+pin;
  const cache=c.job_workflow_ref==="tsilva/.github/.github/workflows/nesvibes-cache.yml@"+pin;
  if (alg!=="RS256" || typeof kid!=="string" || c.iss!==issuer || c.aud!==audience ||
      c.repository!=="tsilva/nesvibes" || c.repository_id!=="1185444888" || c.repository_owner_id!=="26742" ||
      c.ref!=="refs/heads/main" || c.runner_environment!=="github-hosted" ||
      c.workflow_ref!=="tsilva/nesvibes/.github/workflows/production-delivery.yml@refs/heads/main" ||
      !/^[a-f0-9]{40}$/.test(c.sha) || c.job_workflow_sha!==pin ||
      !(cache || (publisher && c.environment==="Production")) ||
      !(c.event_name==="workflow_run" || (c.event_name==="workflow_dispatch" && c.actor_id==="26742") ||
        (cache && c.event_name==="schedule")) ||
      ![c.exp,c.iat,c.nbf].every(Number.isInteger) || c.exp<=now || c.iat>now+30 || c.nbf>now+30 ||
      c.exp<=c.iat || c.exp-c.iat>900) return false;
  if (!keys || now>=refreshAt) {
    // Workers support manual redirects. Only HTTP 200 can supply a key set.
    const response=await request(issuer+"/.well-known/jwks",{redirect:"manual",signal:AbortSignal.timeout(8000)});
    if (response.status !== 200) return false;
    keys=(await response.json()).keys;
    refreshAt=now+120;
  }
  const jwk=keys.find(k=>k.kid===kid && k.kty==="RSA" && k.alg==="RS256");
  if (!jwk) return false;
  const key=await crypto.subtle.importKey("jwk",{kty:"RSA",n:jwk.n,e:jwk.e},
    {name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
  return crypto.subtle.verify("RSASSA-PKCS1-v1_5",key,decode(signature),new TextEncoder().encode(header+"."+payload));
}

const fail=status=>new Response(null,{status,headers:{"Cache-Control":"no-store"}});
const userAgent = "NESVibes-Release-Verification/1.0 (+https://github.com/tsilva/nesvibes)";
export async function observe(target,request) {
  const headers={...target.headers,"User-Agent":userAgent};
  const r=await request(target.url,{headers,redirect:"manual",signal:AbortSignal.timeout(15000)});
  const h=r.headers;
  if (r.status===403 && h.get("cf-mitigated")==="challenge") {
    await r.body?.cancel();
    return new Response(null,{status:502,headers:{"Cache-Control":"no-store","X-Observation-Failure":"challenge"}});
  }
  if (h.has("cf-mitigated") || h.has("set-cookie") ||
      !(r.status===200 || (r.status===206 && target.headers.Range) ||
        (r.status===503 && h.has("cf-speculation-refused") && target.headers["Sec-Purpose"]))) return fail(502);
  const evidence={status:r.status,headers:{}};
  for (const name of ["cf-ray","cf-cache-status","cf-speculation-refused","age","content-type","cache-control",
      "access-control-allow-origin","link"]) if (h.has(name)) evidence.headers[name]=h.get(name);
  return new Response(r.body,{headers:{"Content-Type":"application/octet-stream","Cache-Control":"no-store",
    "X-Content-Type-Options":"nosniff","X-Observation":encodeURIComponent(JSON.stringify(evidence))}});
}

export async function serve(req,pin=revision,request=fetch) {
  if (req.method!=="POST" || req.url!==audience+"/observe") return fail(404);
  const auth=req.headers.get("authorization")||"";
  try {
    if (!auth.startsWith("Bearer ") || !await authorized(auth.slice(7),pin,request)) return fail(401);
  } catch {return fail(401)}
  const size=Number(req.headers.get("content-length"));
  if (!(size>0 && size<=1600)) return fail(413);
  let target;
  try {
    const {url,variant}=await req.json();
    target=destination(url,variant);
  } catch {return fail(400)}
  if (!target) return fail(400);
  try {return await observe(target,request)} catch {return fail(502)}
}
export default {fetch(req){return serve(req)}};
