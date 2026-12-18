const issuer = "https://token.actions.githubusercontent.com";
const audience = "https://nesvibes-site-asset-publisher.eng-tiago-silva.workers.dev";
const immutable = "public, max-age=31536000, immutable";
const limit = 16 * 1024 * 1024;
function decode(value) {
  const standard = value.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(standard.padEnd(Math.ceil(standard.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
}
const parse = (value) => JSON.parse(new TextDecoder().decode(decode(value)));

export async function authorized(token, revision, request = (url, options) => globalThis.fetch(url, options),
  now = Math.floor(Date.now() / 1000),
  report = (checks) => console.warn("nesvibes-oidc-check", checks)) {
  const deny = (checks) => {
    report(checks);
    return false;
  };
  let step = "read token";
  try {
    if (!/^[a-f0-9]{40}$/.test(revision) || token.length > 12000 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return false;
    const [header, payload, signature] = token.split(".");
    const { alg, kid } = parse(header);
    const claims = parse(payload);
    if (alg !== "RS256" || typeof kid !== "string" || claims.iss !== issuer ||
        claims.repository_id !== "1185444888" || claims.repository_owner_id !== "26742") return false;
    const checks = {
      audience: claims.aud === audience,
      repository: claims.repository === "tsilva/nesvibes",
      branch: claims.ref === "refs/heads/main",
      environment: claims.environment === "Production",
      runner: claims.runner_environment === "github-hosted",
      event: claims.event_name === "workflow_run" || (claims.event_name === "workflow_dispatch" && claims.actor_id === "26742"),
      caller: claims.workflow_ref === "tsilva/nesvibes/.github/workflows/production-delivery.yml@refs/heads/main",
      sha: /^[a-f0-9]{40}$/.test(claims.sha) && claims.job_workflow_sha === revision,
      workflow: claims.job_workflow_ref === "tsilva/.github/.github/workflows/nesvibes.yml@" + revision,
      lifetime: Number.isInteger(claims.exp) && Number.isInteger(claims.iat) && Number.isInteger(claims.nbf) &&
        claims.exp > now && claims.iat <= now + 30 && claims.nbf <= now + 30 && claims.exp - claims.iat <= 900,
    };
    const failed = Object.keys(checks).filter((check) => !checks[check]);
    if (failed.length) return deny(failed.join(","));
    step = "fetch issuer keys";
    const response = await request(`${issuer}/.well-known/jwks`, {
      redirect: "manual", signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return deny("JWKS unavailable");
    step = "read issuer keys";
    const { keys } = await response.json();
    const jwk = keys.find((key) => key.kid === kid && key.kty === "RSA" && key.alg === "RS256");
    if (!jwk) return deny("issuer key unavailable");
    step = "import signing key";
    const key = await crypto.subtle.importKey("jwk", {
      kty: jwk.kty, alg: jwk.alg, n: jwk.n, e: jwk.e,
    }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    step = "verify signature";
    const verified = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, decode(signature),
      new TextEncoder().encode(`${header}.${payload}`));
    return verified || deny("signature");
  } catch {
    return deny(step);
  }
}

const respond = (status) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });
const hex = (bytes) => Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");

export function assetType(path) {
  const match=/^\/site-assets\/([a-f0-9]{64})\/(?:_app\/immutable\/(?:assets|entry|nodes|chunks)\/[\w.-]+\.(js|css|woff2?)|roms\/(?:licensed|pdroms)\/nes\/(?:catalog\.(json)|library\/[\w-]+\/[\w.!-]+\.(nes|NES|txt)))$/.exec(path);
  if (!match) return null;
  const type=({js:"text/javascript",css:"text/css",woff:"font/woff",woff2:"font/woff2",
    nes:"application/octet-stream",txt:"text/plain",json:"application/json"})[(match[2]||match[3]||match[4]).toLowerCase()];
  return {type,digest:match[2]?null:match[1]};
}

export async function serve(request,env,authorize=authorized) {
  const {pathname,search}=new URL(request.url);
  const item=assetType(pathname);
  if(!item||search)return respond(404);
  if(request.method!=="PUT")return respond(405);
  const bearer=request.headers.get("Authorization");
  if(!bearer?.startsWith("Bearer ")||!await authorize(bearer.slice(7),env.REVISION))return respond(401);
  const sha256=request.headers.get("X-Asset-SHA256");
  if(!/^[a-f0-9]{64}$/.test(sha256)||item.digest && item.digest!==sha256)return respond(400);
  const size=Number(request.headers.get("Content-Length"));
  if(!Number.isSafeInteger(size)||size<=0||size>limit)return respond(413);
  if(request.headers.get("Content-Type")!==item.type)return respond(415);
  const bytes=await request.arrayBuffer();
  if(bytes.byteLength!==size||hex(await crypto.subtle.digest("SHA-256",bytes))!==sha256)return respond(422);
  const key=pathname.slice(1);
  const valid=obj=>obj?.size===size && obj.httpMetadata?.contentType===item.type &&
    obj.httpMetadata.cacheControl===immutable && obj.checksums?.sha256 && hex(obj.checksums.sha256)===sha256;
  const existing=await env.SITE_ASSETS.head(key);
  if(existing)return respond(valid(existing)?204:409);
  const stored=await env.SITE_ASSETS.put(key,bytes,{onlyIf:new Headers({"If-None-Match":"*"}),sha256,
    httpMetadata:{contentType:item.type,cacheControl:immutable}});
  return respond(valid(stored || await env.SITE_ASSETS.head(key))?(stored?201:204):409);
}
export default {fetch(request,env){return serve(request,env)}};
