import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export const immutableCacheControl = "public, max-age=31536000, immutable";
export const sha256Of = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function publicReleaseAsset(path, sha256, cdn) {
  if (!/^\/[a-z\d][a-z\d._/-]*$/i.test(path) ||
      path.split("/").slice(1).some((part) => !part || part === "." || part === "..") ||
      !/^[a-f\d]{64}$/.test(sha256)) {
    throw new Error(`Invalid public release asset: ${path}`);
  }
  const key = `site-assets/${sha256}${path}`;
  return { key, url: `${cdn}/${key}?v=${sha256}` };
}

// DemoLab imports these recordings from a fixed public GitHub release path.
// The handoff contains the digest-bound manifest entry, never the large body.
export function isRecording(repository, {key, contentType}) {
  return repository === "tsilva/demolab" && contentType === "video/mp4" &&
    /^site-assets\/[a-f0-9]{64}\/hero\/[a-z0-9-]+\.recordings-\d{4}-\d{2}-\d{2}\.mp4$/.test(key);
}

export function assetLimit(repository, key, contentType) {
  if (repository === "tsilva/embeddingviz" && contentType === "application/wasm" &&
      embeddingType(key) === contentType) return 32 * 1024 * 1024;
  if (isRecording(repository, {key, contentType})) return 512_000_000;
  const large = repository === "tsilva/llame" && contentType === "application/wasm" &&
    /^site-assets\/[a-f0-9]{64}\/onnxruntime\/ort-wasm-simd-threaded\.asyncify\.wasm$/.test(key);
  return (large ? 24 : 16) * 1024 * 1024;
}

export function nextType(key, llame = false) {
  if (llame) {
    const font = /^site-assets\/next\/_next\/static\/media\/KaTeX_[\w-]{3,48}\.[\w-]{8,60}\.(woff2?|ttf)$/.exec(key);
    if (font) return "font/" + font[1];
  }
  if (!/^site-assets\/next\/_next\/static\/(?:chunks\/[\w-]{8,100}\.(?:js|css)|media\/(?:[a-f0-9]{16}-s|geist(?:_mono)?_latin_400_700|InterVariable_latin-s)(?:\.p)?\.[\w-]{8,60}\.woff2|[\w-]{8,80}\/_(?:buildManifest|clientMiddlewareManifest|ssgManifest)\.js)$/.test(key)) return null;
  return key.endsWith(".woff2") ? "font/woff2" : key.endsWith(".css") ? "text/css" : "text/javascript";
}

// Only DemoSim imports these two public images into the Next bundle.
export function demoImageType(key) {
  if (/^site-assets\/next\/_next\/static\/media\/pyramid\.[\w-]{8,60}\.png$/.test(key)) return "image/png";
  if (/^site-assets\/next\/_next\/static\/media\/sorbet\.[\w-]{8,60}\.webp$/.test(key)) return "image/webp";
  return null;
}

export function protectedNextType(key,repository) {
  if (repository === "tsilva/paperclean-web") {
    const media = /^site-assets\/next\/_next\/static\/media\/(paperclean-mark|document-cleaning-comparison|document-cleaning-(?:384|576|660|768|1024|1320|1600))\.[\w-]{8,60}\.(png|avif)$/.exec(key);
    if (media) return "image/"+media[2];
    if (/^site-assets\/next\/_next\/static\/media\/inter[-_]ui[-_]latin(?:-s)?(?:\.p)?\.[\w-]{8,60}\.woff2$/.test(key))
      return "font/woff2";
  }
  if (repository === "tsilva/reshoot" || repository === "tsilva/paperclean-web") {
    if (/^site-assets\/next\/_next\/static\/media\/[a-f0-9]{16}(?:-s)?(?:\.p)?\.[\w-]{8,60}\.woff2$/.test(key))
      return "font/woff2";
  }
  return null;
}

export function projectNextType(key, repository) {
  const extra = protectedNextType(key,repository);
  if(extra) return extra;
  return nextType(key, repository === "tsilva/llame") ??
    (repository === "tsilva/demosim" ? demoImageType(key) : null);
}

export function nextAddress(key, sha256, { deploymentId, cdn, allowNext, repository, publicBundles }) {
  const contentType = allowNext && (repository !== "tsilva/reshoot" || publicBundles) && projectNextType(key, repository);
  assert.ok(contentType && /^[a-f0-9]{64}$/.test(sha256), "Invalid Next asset");
  assert.match(deploymentId, /^gha-\d+-\d+$/);
  const query = contentType.startsWith("font/") ? "v=" + sha256 : "dpl=" + deploymentId;
  return { key, url: cdn + "/" + key + "?" + query, contentType };
}

export class PublicAssetChallenge extends Error {}

function assertUnchallenged(response, url) {
  if (response.status === 403 && response.headers.get("cf-mitigated") === "challenge") {
    throw new PublicAssetChallenge(`Cloudflare challenged verification for ${url}`);
  }
  assert(!response.headers.has("cf-mitigated"), "Unexpected mitigated response with HTTP " + response.status);
}

export function verifyHeaders({url,size,contentType},response,{site,anonymous=false,partial=false}) {
  assertUnchallenged(response, url);
  assert.equal(response.status,partial ? 206 : 200, `Expected ${partial ? 206 : 200}, received ${response.status} for ${url}`);
  if(site === "https://nesvibes.tsilva.eu") {
    assert(!response.headers.has("set-cookie"), "Cookie on public asset "+url);
    assert.equal(response.headers.get("access-control-allow-origin"),site,url);
    assert.equal(response.headers.get("cache-control"),immutableCacheControl,url);
  }
  if(!anonymous) {
    const cors=response.headers.get("access-control-allow-origin");
    assert.ok(cors===site || cors==="*", `Missing CORS access for ${url}`);
  }
  if(partial) {
    assert.equal(response.headers.get("content-range"), `bytes 0-0/${size}`, url);
    return;
  }
  assert.equal(response.headers.get("content-type")?.split(";")[0], contentType.split(";")[0], url);
  const cache = response.headers.get("cache-control")?.toLowerCase().split(",").map((part) => part.trim()) ?? [];
  assert.ok(immutableCacheControl.split(", ").every((directive) => cache.includes(directive)) &&
    cache.filter((directive) => directive.startsWith("max-age=")).length === 1 &&
    !cache.some((directive) => /^(?:private|no-store|no-cache|s-maxage)\b/.test(directive)),
  `Expected one-year immutable caching for ${url}`);
}

export async function verifyPublicReleaseAsset(asset, request, { site, range, anonymous = false }) {
  const { url, sha256, size } = asset;
  const headers = anonymous ? {} : { Origin: site };
  if(site==="https://demolab.tsilva.eu") headers["User-Agent"]="DemoLab-Release-Verification/1.0 (+https://github.com/tsilva/demolab)";
  const response = await request(url, {
    redirect: "error", headers, signal: AbortSignal.timeout(45_000),
  });
  try {
    verifyHeaders(asset,response,{site,anonymous});
    const hash = createHash("sha256");
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      assert.ok(length <= size, `Oversized response for ${url}`);
      hash.update(chunk);
    }
    assert.equal(length, size, url);
    assert.equal(hash.digest("hex"), sha256, `Incorrect bytes for ${url}`);
  } finally {
    await response.body?.cancel().catch(() => {});
  }
  if (range && size > 1) {
    const reply = await request(url, {
      redirect: "error", headers: { ...headers, Range: "bytes=0-0" }, signal: AbortSignal.timeout(15_000),
    });
    try {
      verifyHeaders(asset,reply,{site,partial:true});
    } finally {
      await reply.body?.cancel().catch(() => {});
    }
  }
  return response.headers;
}

export function viteType(key) {
  const match = /^site-assets\/vite\/[a-f0-9]{64}\/assets\/[\w.-]+-[\w-]{8,64}\.(js|css|svg|woff2)$/.exec(key);
  return match && ({js:"text/javascript", css:"text/css", svg:"image/svg+xml", woff2:"font/woff2"})[match[1]];
}

export function embeddingType(key) {
  if (/^site-assets\/vite\/[a-f0-9]{64}\/assets\/ort-wasm-simd-threaded\.asyncify-[\w-]{8,64}\.wasm$/.test(key))
    return "application/wasm";
  if (/^site-assets\/vite\/[a-f0-9]{64}\/assets\/pdf\.worker-[\w-]{8,64}\.mjs$/.test(key))
    return "text/javascript";
  return viteType(key);
}

export function viteAddress(key, sha256, {cdn, allowVite, repository}) {
  const contentType = allowVite && (repository === "tsilva/embeddingviz" ? embeddingType(key) : viteType(key));
  assert.ok(contentType && /^[a-f0-9]{64}$/.test(sha256), "Invalid Vite asset");
  return { key, url: cdn + "/" + key + "?v=" + sha256, contentType };
}
