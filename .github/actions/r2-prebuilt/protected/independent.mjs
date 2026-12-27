import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {pathToFileURL} from "node:url";
import {getIdentity} from "../../publish-r2-assets/publish.mjs";

export const endpoint = "https://scummbench-release-observer.eng-tiago-silva.workers.dev";

export async function confirm(env, request = fetch) {
  const {SCUMMBENCH_PHASE:phase, SCUMMBENCH_MANIFEST:manifest, GITHUB_SHA:sha,
    GITHUB_RUN_ID:run, GITHUB_RUN_ATTEMPT:attempt} = env;
  assert.equal(env.GITHUB_REPOSITORY, "tsilva/scummbench");
  assert.equal(env.GITHUB_REPOSITORY_ID, "1453828526");
  assert(["before","after"].includes(phase) && /^[0-9a-f]{64}$/.test(manifest));
  assert(/^[a-f0-9]{40}$/.test(sha) && /^[1-9]\d*$/.test(run) && attempt === "1");
  const nonce = randomUUID();
  const url = endpoint + "/" + phase + "/" + manifest + "/" + nonce;
  const token = await getIdentity(request, url, env);
  const response = await request(url, {method:"POST", redirect:"error", signal:AbortSignal.timeout(60000),
    headers:{Authorization:"Bearer " + token}});
  assert.equal(response.status, 200, "Independent observation failed");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert(!response.headers.has("cf-mitigated"));
  const {checkedAt, ...receipt} = await response.json();
  assert(Number.isSafeInteger(checkedAt) && Math.abs(Date.now()-checkedAt) < 60000);
  assert.deepEqual(receipt, {phase, manifest, sha, run, attempt, nonce, checks:phase === "after" ? 13 : 11});
  console.log("Verified public route checks independently", phase, sha, run, attempt, manifest);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await confirm(process.env);
}
