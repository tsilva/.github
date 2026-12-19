import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {basename} from "node:path";
import {files} from "./package.mjs";

// Render a standalone Worker from the same create-only Vite publisher.
// The reviewed workflow SHA is the only provisioning input.
export async function renderWorker(pin) {
  assert.match(pin,/^[a-f0-9]{40}$/);
  const template=await readFile(new URL("../publish-r2-assets/riftburn-worker.mjs",import.meta.url),"utf8");
  const allowed=JSON.stringify(["publication.json",...files.map(name=>basename(name))]);
  const workflow="tsilva/.github/.github/workflows/modelviz.yml@"+pin;
  const source=template.replaceAll("riftburn","modelviz").replaceAll("1499240245","1238743750")
    .replace('event: claims.event_name === "workflow_dispatch" && claims.actor_id === "26742",',
      'event: claims.event_name === "workflow_run" || (claims.event_name === "workflow_dispatch" && claims.actor_id === "26742"),')
    .replace('claims.job_workflow_sha === claims.sha','claims.job_workflow_sha === "'+pin+'"')
    .replace('tsilva/modelviz/.github/workflows/public-asset-publish.yml@refs/heads/main',workflow)
    .replace('return match && !match[2].split', 'return match && '+allowed+'.includes(match[2]) && !match[2].split');
  assert(source.includes(workflow) && source.includes('job_workflow_sha === "'+pin+'"') &&
    source.includes(allowed) && source.includes('event: claims.event_name === "workflow_run"') &&
    !source.includes("riftburn") && !source.includes("1499240245"));
  return source;
}
if(import.meta.main)process.stdout.write(await renderWorker(process.argv[2]));
