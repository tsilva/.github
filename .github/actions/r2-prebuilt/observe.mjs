import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const next = new Map([
  ["tsilva/demosim",1126848827],
  ["tsilva/minariviz",1166859429],
  ["tsilva/dedrive",1172540229],
  ["tsilva/waxon",1252573192],
  ["tsilva/aipit",1176180208],
  ["tsilva/reshoot",1317499522], ["tsilva/aigrounds",1176162073], ["tsilva/llame",1174573273],["tsilva/modelarchviz",1253290016],
  ["tsilva/curriculum-vitae",751968666]]);
const projects = new Map([...next,["tsilva/scummweb",1194484994],["tsilva/yomiru",1462854175],["tsilva/riftburn",1499240245]]);

export function selectHandoff({ artifacts, total_count: total }, env) {
  const { GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: sha } = env;
  assert.ok(Array.isArray(artifacts) && artifacts.length === total, "Incomplete artifact list");
  const repositoryId = projects.get(env.GITHUB_REPOSITORY);
  assert(repositoryId && String(repositoryId) === env.GITHUB_REPOSITORY_ID);
  const fleet = next.has(env.GITHUB_REPOSITORY);
  const prefix = fleet ? `public-assets-${run}-${attempt}-` : `${env.GITHUB_REPOSITORY.split("/")[1]}-public-assets-${sha}-${attempt}-`;
  const maps = artifacts.filter(a => a.name === `sentry-maps-${run}-${attempt}.age`);
  const assets = artifacts.filter(a => a.name.startsWith(prefix));
  const required = env.EXPECT_ASSETS === "true";
  if (fleet) assert.equal(required, true, "Wrong release profile");
  assert.ok(maps.length <= 1 && assets.length <= Number(required), "Ambiguous release artifacts");
  if (!maps.length || (required && !assets.length)) return null;
  for (const artifact of [...maps, ...assets]) {
    const ref = artifact.workflow_run;
    assert.ok(ref?.repository_id === repositoryId && ref.head_repository_id === repositoryId &&
      String(ref.id) === run && ref.head_sha === sha && ref.head_branch === "main" &&
      Number.isSafeInteger(artifact.id) && artifact.id > 0 && artifact.expired === false &&
      artifact.size_in_bytes > 0 && /^sha256:[a-f0-9]{64}$/.test(artifact.digest), "Invalid release artifact");
  }
  const result = { "sentry-artifact": String(maps[0].id) };
  if (required) {
    const match = (fleet ? /^([a-f0-9]{64})$/ : /^([a-f0-9]{64})-(true|false)$/).exec(assets[0].name.slice(prefix.length));
    assert.ok(match && assets[0].id !== maps[0].id, "Invalid release manifest reference");
    result["public-assets"] = String(assets[0].id);
    result.manifest = match[1];
    if (!fleet) result.incremental = match[2];
  }
  return result;
}

export async function awaitHandoff(env, request = fetch, pause = sleep) {
  const { GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, GH_TOKEN: token } = env;
  assert.ok(projects.has(env.GITHUB_REPOSITORY) && token &&
    /^[1-9]\d*$/.test(run) && /^[1-9]\d*$/.test(attempt) && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA));
  const root = `https://api.github.com/repos/${env.GITHUB_REPOSITORY}/actions/runs/${run}/`;
  async function get(path) {
    const response = await request(root + path + "?per_page=100", {
      headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    if (response?.ok) return response.json();
    await response?.body?.cancel();
    if (response && response.status < 500 && response.status !== 429) throw new Error("Cannot read delivery evidence");
    return null;
  }

  const fleet = next.has(env.GITHUB_REPOSITORY);
  const stageName = fleet ? (env.GITHUB_REPOSITORY === "tsilva/curriculum-vitae" ?
    "Production / publish / stage / deliver" : "publish / stage / deliver") : "publish / stage / build";
  // Sync and checkout overlap the first part of the build. Back off for cold builds.
  await pause(20000);
  let completed = 0;
  let inconsistent = 0;
  for (let poll = 0; poll < 140; poll++) {
    const batch = await get("artifacts");
    // GitHub can update the artifact count and the list in separate reads
    // while an upload finishes. Never select from that partial response.
    if (Array.isArray(batch?.artifacts) && Number.isSafeInteger(batch.total_count) &&
        batch.total_count >= 0 && batch.total_count <= 100 && batch.artifacts.length <= 100 &&
        batch.total_count !== batch.artifacts.length && inconsistent < 3) {
      inconsistent++;
      await pause(1500);
      continue;
    }
    const result = batch && selectHandoff(batch, env);
    if (result) return result;
    if (completed && batch && ++completed > 6) throw new Error("Missing required release artifacts");
    if (poll % 6 === 0 || poll >= 20) {
      const status = await get(`attempts/${attempt}/jobs`);
      const stage = status?.jobs.find(job => job.name === stageName);
      if (stage?.status === "completed") {
        if (stage.conclusion !== "success") throw new Error("Staging failed");
        completed ||= 1;
      }
    }
    const interval = completed || poll < (fleet ? 65 : 20) ? 1500 :
      (fleet || poll < 32 ? 5000 : 50000);
    await pause(batch ? interval : 5000);
  }
  throw new Error("Missing artifacts for this attempt. Rerun the whole delivery.");
}

if (import.meta.main) {
  const result = await awaitHandoff(process.env);
  for (const [key, value] of Object.entries(result)) appendFileSync(process.env.GITHUB_OUTPUT, key + "=" + value + "\n");
  console.log("Matched the current attempt's release artifacts.");
}
