// Retain the shared owner-dispatch identity verification and create-only R2 writes.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

export async function renderWorker() {
  const parent = await readFile(new URL("yomiru-worker.mjs", import.meta.url), "utf8");
  const source = parent.replaceAll("1462854175","1520966559").replaceAll("yomiru","turbotoot")
    .replace('claims.actor_id === "26742"', 'claims.actor_id === "26742" && claims.run_attempt === "1"')
    .replace(/export function viteType[\s\S]*?\n\}/, "function viteType() { return null; }")
    .replace('return validPath("/" + key)?.[1];', `const match = validPath("/" + key);
  if (!match) return null;
  const types = new Map([
    ["publication.json","application/json"], ["game.js","text/javascript"], ["game.css","text/css"],
    ["nunito.woff2","font/woff2"], ["lilita-one.woff2","font/woff2"],
    ["race.mp3","audio/mpeg"], ["farts.wav","audio/wav"],
  ]);
  return types.get(match[2]) === contentType ? match[1] : null;`)
    .replace("text\\/(?:plain|css|javascript)", "audio\\/(?:mpeg|wav)|text\\/(?:plain|css|javascript)");
  for (const marker of ['claims.repository_id !== "1520966559"', 'claims.job_workflow_sha === claims.sha',
    'claims.run_attempt === "1"', 'tsilva/turbotoot/.github/workflows/public-asset-publish.yml@refs/heads/main',
    'function viteType() { return null; }', 'audio\\/(?:mpeg|wav)', 'types.get(match[2])', '"If-None-Match": "*"']) {
    assert(source.includes(marker), "Review the shared worker change");
  }
  return source;
}
if (import.meta.main) process.stdout.write(await renderWorker());
