const issuer = "https://token.actions.githubusercontent.com";
const audience = "https://demolab-site-asset-publisher.eng-tiago-silva.workers.dev";
const immutable = "public, max-age=31536000, immutable";
const limit = 16 * 1024 * 1024;
const recordingLimit = 512_000_000;
const recording = /^site-assets\/([a-f0-9]{64})\/hero\/([a-z0-9-]+)\.(recordings-\d{4}-\d{2}-\d{2})\.mp4$/;
const pathPattern = /^\/site-assets\/([a-f0-9]{64})\/([A-Za-z0-9._/-]+)$/;

function decode(value) {
  const standard = value.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(standard.padEnd(Math.ceil(standard.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
}
const parse = (value) => JSON.parse(new TextDecoder().decode(decode(value)));

export async function authorized(token, request = (url, options) => globalThis.fetch(url, options),
  now = Math.floor(Date.now() / 1000),
  report = (checks) => console.warn("demolab-oidc-check", checks)) {
  const deny = (checks) => {
    report(checks);
    return false;
  };
  let step = "read token";
  try {
    if (token.length > 12000 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return false;
    const [header, payload, signature] = token.split(".");
    const { alg, kid } = parse(header);
    const claims = parse(payload);
    if (alg !== "RS256" || typeof kid !== "string" || claims.iss !== issuer ||
        claims.repository_id !== "1497743468" || claims.repository_owner_id !== "26742") return false;
    const checks = {
      audience: claims.aud === audience,
      repository: claims.repository === "tsilva/demolab",
      branch: claims.ref === "refs/heads/main",
      environment: claims.environment === "Production",
      runner: claims.runner_environment === "github-hosted",
      event: claims.event_name === "workflow_run" || (claims.event_name === "workflow_dispatch" && claims.actor_id === "26742"),
      caller: claims.workflow_ref === "tsilva/demolab/.github/workflows/production-delivery.yml@refs/heads/main",
      sha: /^[a-f0-9]{40}$/.test(claims.sha) && claims.job_workflow_sha === claims.sha,
      workflow: claims.job_workflow_ref === "tsilva/demolab/.github/workflows/public-asset-publish.yml@refs/heads/main",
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

function expectedHash(key, contentType) {
  const match=validPath("/"+key);
  if (!match) return null;
  const name=match[2];
  const type = /^(app|catalog|hero)\.js$/.test(name) ? "text/javascript" :
    name==="publication.json" ? "application/json" :
    name==="style.css" ? "text/css" : name==="mark.svg" ? "image/svg+xml" :
    /^(hero|stills)\/[a-z0-9.-]+\.jpg$/.test(name) ? "image/jpeg" :
    /^hero\/[a-z0-9.-]+\.mp4$/.test(name) ? "video/mp4" :
    /^(sources|downloads)\/[a-z0-9.-]+\.zip$/.test(name) ? "application/zip" :
    /^downloads\/[a-z0-9.-]+\.(adf|bin|chd|com|gb|nes|tap|vec|z80)$/.test(name) ? "application/octet-stream" : null;
  return type && type===contentType ? match[1] : null;
}

function disposition(key) {
  if (/^site-assets\/[a-f0-9]{64}\/(downloads|sources)\//.test(key))
    return 'attachment; filename="'+key.split('/').pop()+'"';
}

function validPath(path) {
  const match = pathPattern.exec(path);
  return match && !match[2].split("/").some((part) => !part || part === "." || part === "..") ? match : null;
}

function matches(stored, sha256, size, contentType, key) {
  return stored?.size === size && stored.httpMetadata?.contentDisposition === disposition(key) && stored.httpMetadata?.contentType === contentType &&
    stored.httpMetadata?.cacheControl === immutable && stored.checksums?.sha256 &&
    hex(stored.checksums.sha256) === sha256;
}

// No listing or object reads. Report only missing positions in a bounded,
// authenticated batch. Any existing object with conflicting metadata is fatal.
async function checkBatch(request, bucket) {
  const length = Number(request.headers.get("Content-Length"));
  if (!Number.isSafeInteger(length) || length < 1 || length > 32768) return respond(413);
  const items = await request.json().catch(() => null);
  if (!Array.isArray(items) || !items.length || items.length > 32 ||
      items.some((item) => typeof item?.key !== "string" || !expectedHash(item.key, item.contentType, item.sha256) ||
        typeof item.contentType !== "string" || !Number.isSafeInteger(item.size) ||
        item.size < 0 || item.size > (recording.test(item.key) ? recordingLimit : limit))) return respond(400);
  const missing = [];
  for (let i = 0; i < items.length; i += 5) {
    const group = items.slice(i, i + 5);
    const heads = await Promise.all(group.map(({ key }) => bucket.head(key)));
    for (const [j, stored] of heads.entries()) {
      const { key, size, contentType } = group[j];
      if (!stored) missing.push(i + j);
      else if (!matches(stored, expectedHash(key, contentType, group[j].sha256), size, contentType, key)) return respond(409);
    }
  }
  return Response.json({ checked: items.length, missing }, { headers: { "Cache-Control": "no-store" } });
}

// Never forward the publisher token or accept an arbitrary source URL.
// Follow only GitHub's release redirect for this exact public repository.
async function importRecording(bucket, key, match, size, read) {
  const [, digest, slug, tag] = match;
  const options = {redirect: "manual", headers: {"User-Agent": "DemoLab-Publisher", "Accept-Encoding": "identity"}};
  const source = "https://github.com/tsilva/demolab/releases/download/" + tag + "/" + slug + ".mp4";
  try {
    const redirect = await read(source, options);
    await redirect.body?.cancel();
    if (redirect.status !== 302 || !redirect.headers.has("Location")) return respond(502);
    const url = new URL(redirect.headers.get("Location"));
    if (url.origin !== "https://release-assets.githubusercontent.com" || url.username || url.password ||
        !/^\/github-production-release-asset\/1497743468\/[a-f0-9-]+$/.test(url.pathname)) return respond(502);
    const file = await read(url.href, options);
    if (file.status !== 200 || !file.body || (file.headers.get("Content-Encoding") || "identity") !== "identity" ||
        (file.headers.has("Content-Length") && file.headers.get("Content-Length") !== String(size))) {
      await file.body?.cancel();
      return respond(502);
    }
    // R2 validates the streamed bytes against the key's SHA-256 before commit.
    if (file.headers.has("Content-Length")) {
      return await store(bucket, key, file.body, size, digest, "video/mp4");
    }
    const stream = new FixedLengthStream(size);
    const [result] = await Promise.all([store(bucket, key, stream.readable, size, digest, "video/mp4"),
      file.body.pipeTo(stream.writable)]);
    return result;
  } catch {
    // The release redirect is signed. Do not log or return upstream URLs.
    return respond(502);
  }
}

export async function serve(request, bucket, authorize = authorized, read = fetch) {
  const url = new URL(request.url);
  const key = url.pathname.slice(1);
  const path = validPath(url.pathname);
  const check = url.pathname === "/verify";
  if ((!check && !path) || url.search) return respond(404);
  if (request.method !== (check ? "POST" : "PUT")) return respond(405);
  const bearer = request.headers.get("Authorization");
  if (!bearer?.startsWith("Bearer ") || !await authorize(bearer.slice(7))) return respond(401);
  if (check) return checkBatch(request, bucket);
  const contentType = request.headers.get("Content-Type");
  if (!/^(?:video\/mp4|text\/(?:plain|css|javascript)|application\/(?:gzip|json|manifest\+json|octet-stream|zip|wasm)|image\/(?:png|webp|avif|gif|jpeg|svg\+xml|x-icon)|font\/(?:woff2?|ttf))(?:; charset=utf-8)?$/.test(contentType ?? "")) {
    return respond(415);
  }
  const match = recording.exec(key);
  if (match || request.headers.has("X-DemoLab-Import-Size")) {
    if (!match || contentType !== "video/mp4" || (request.body && request.headers.get("Content-Length") !== "0") ||
        request.headers.get("X-Asset-SHA256") !== match[1]) return respond(400);
    const size = Number(request.headers.get("X-DemoLab-Import-Size"));
    if (!Number.isSafeInteger(size) || size <= 0 || size > recordingLimit) return respond(413);
    return importRecording(bucket, key, match, size, read);
  }
  const rawLength = request.headers.get("Content-Length");
  const size = Number(rawLength);
  if (!/^\d+$/.test(rawLength ?? "") || !Number.isSafeInteger(size) || size > limit) return respond(413);
  const sha256 = expectedHash(key, contentType, request.headers.get("X-Asset-SHA256"));
  if (!sha256) return respond(400);
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength !== size || hex(await crypto.subtle.digest("SHA-256", bytes)) !== sha256) return respond(422);

  return store(bucket, key, bytes, size, sha256, contentType);
}

async function store(bucket, key, bytes, size, sha256, contentType) {
  const object = await bucket.put(key, bytes, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    sha256,
    httpMetadata: { contentType, cacheControl: immutable, contentDisposition: disposition(key) },
  });
  const stored = await bucket.head(key);
  if (!matches(stored, sha256, size, contentType, key)) return respond(409);
  return respond(object ? 201 : 204);
}

export default {
  fetch(request, env) {
    return serve(request, env.SITE_ASSETS);
  },
};
