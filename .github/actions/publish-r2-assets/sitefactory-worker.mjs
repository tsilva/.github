import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

function expectedHash(key, contentType) {
  const match = /^site-assets\/([a-f0-9]{64})\/(?:file\.(js|css|woff2|webp|avif|jpg|mp4|pdf|txt)|publication\.json)$/.exec(key);
  if (!match) return null;
  const type = {js:"text/javascript", css:"text/css", woff2:"font/woff2",
    webp:"image/webp", avif:"image/avif", jpg:"image/jpeg", mp4:"video/mp4",
    pdf:"application/pdf", txt:"text/plain", json:"application/json"}[match[2] || "json"];
  return type === contentType ? match[1] : null;
}

// Retain the shared issuer, signature, authenticated batch checks and
// create-only writes. Only this bucket needs a 32 MiB film allowance.
export async function renderSiteFactory(pin) {
  assert.match(pin, /^[a-f0-9]{40}$/);
  const template = await readFile(new URL("yomiru-worker.mjs", import.meta.url), "utf8");
  const source = template.replaceAll("1462854175","1501042727")
    .replace("yomiru-site-asset-publisher","sitefactory-preview-publisher")
    .replaceAll("yomiru","sitefactory")
    .replace("16 * 1024 * 1024","32 * 1024 * 1024")
    .replace("claims.job_workflow_sha === claims.sha", 'claims.run_attempt === "1" && claims.job_workflow_sha === "' + pin + '"')
    .replace(/claims\.job_workflow_ref === "[^"]+"/,
      'claims.job_workflow_ref === "tsilva/.github/.github/workflows/sitefactory.yml@' + pin + '"')
    .replace(/export function viteType[\s\S]*?function validPath/, () => expectedHash.toString() + "\n\nfunction validPath")
    .replace(" || viteType(key)", "")
    .replace("application\\/(?:gzip", "video\\/mp4|application\\/(?:pdf|gzip")
    .replace("item.size > limit", 'item.size > (item.contentType === "video/mp4" ? limit : limit / 2)')
    .replace("size > limit", 'size > (contentType === "video/mp4" ? limit : limit / 2)');
  assert.ok(source.includes('sitefactory.yml@' + pin) && source.includes('claims.job_workflow_sha === "' + pin + '"'));
  assert.ok(source.includes('video\\/mp4') && !source.includes("viteType") && !source.includes("yomiru"));
  return source;
}
if (import.meta.main) process.stdout.write(await renderSiteFactory(process.argv[2]));
