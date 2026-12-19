// Reuse the owner-only publisher, restricted to the registered public images.
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";

export async function renderWorker() {
  const template = await readFile(new URL("yomiru-worker.mjs", import.meta.url), "utf8");
  const source = template.replaceAll("1462854175","1501986294").replaceAll("yomiru","dontflinch")
    .replace(/export function viteType[\s\S]*?\n\}/, "function viteType() { return null; }")
    .replace('return validPath("/" + key)?.[1];', `const match = validPath("/" + key);
  if (!match) return null;
  const types = new Map([
    ["publication.json","application/json"], ["favicon.ico","image/x-icon"],
    ["tarantula.webp","image/webp"], ["logo.png","image/png"], ["icon-1024.png","image/png"],
    ["apple-touch-icon.png","image/png"], ["og-image-1200x630.png","image/png"],
  ]);
  return types.get(match[2]) === contentType ? match[1] : null;`);
  assert(source.includes("claims.job_workflow_sha === claims.sha") &&
    source.includes("tsilva/dontflinch/.github/workflows/public-asset-publish.yml@refs/heads/main") &&
    source.includes("types.get(match[2])") && source.includes("function viteType()"));
  return source;
}
if (import.meta.main) process.stdout.write(await renderWorker());
