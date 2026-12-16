import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { waitForSync } from "./wait-sync.mjs";

const env = { GITHUB_REPOSITORY: "tsilva/yomiru", GITHUB_REPOSITORY_ID: "1462854175",
  GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main", GITHUB_ACTOR_ID: "26742",
  GITHUB_TRIGGERING_ACTOR: "tsilva", GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "1",
  GITHUB_WORKFLOW_REF: "tsilva/yomiru/.github/workflows/production-delivery.yml@refs/heads/main",
  GITHUB_SHA: "a".repeat(40), GH_TOKEN: "fixture" };
const ok = { status: "completed", conclusion: "success" };
const step = { ...ok, name: "Fetch the caller's allowlisted secrets and sync Production" };
const job = { ...ok, name: "Sync Yomiru configuration to Production / sync / deliver",
  run_id: 42, run_attempt: 1, head_sha: env.GITHUB_SHA, steps: [step] };
const response = (jobs, total_count = jobs.length) => Response.json({ jobs, total_count });
const pause = async () => {};

test("parallel preparation waits for complete evidence in this exact attempt", async () => {
  const sequence = [new Response(null, {status:503}), response([]),
    response([{...job,status:"in_progress"}]), response([job],2), response([job])];
  const result = await waitForSync(env, async (url, options) => {
    assert.match(url, /\/runs\/42\/attempts\/1\/jobs\?per_page=100$/);
    assert.equal(options.redirect, "error");
    return sequence.shift();
  }, pause);
  assert.equal(result.polls, 5);
});

test("wrong attempt, missing, ambiguous or unsuccessful sync never releases staging", async () => {
  for (const jobs of [[job,job],[],...[{run_id:3},{run_attempt:2},{head_sha:"b".repeat(40)},
    {conclusion:"failure"},{conclusion:"cancelled"},{conclusion:"skipped"},
    {steps:[]},{steps:[step,step]},{steps:[{...step,conclusion:"skipped"}]}].map(edit=>[{...job,...edit}])]) {
    await assert.rejects(waitForSync(env,async()=>response(jobs),pause));
  }
  for (const edit of [{GITHUB_ACTOR_ID:"1"},{GITHUB_TRIGGERING_ACTOR:"other"},
    {GITHUB_RUN_ATTEMPT:"2"},{GITHUB_REPOSITORY:"tsilva/scummweb"},{GITHUB_REF:"refs/heads/dev"}]) {
    await assert.rejects(waitForSync({...env,...edit},async()=>response([job]),pause), /Unexpected staging/);
  }
  await assert.rejects(waitForSync(env,async()=>new Response(null,{status:403}),pause), /Cannot read/);
});

test("opt-in preparation leaves the original sync gate ahead of all Production reads", () => {
  const workflow = readFileSync(new URL("../../workflows/r2-prebuilt.yml",import.meta.url),"utf8");
  assert.match(workflow,/parallel-preparation:\n[^]+?type: boolean\n        default: false/);
  assert.match(workflow,/if: inputs.parallel-preparation/);
  assert.match(workflow,/inputs.promote && !inputs.next && steps.policy.outputs.project == 'yomiru'/);
  let position = -1;
  for (const key of ["actions/prepare-prebuilt","wait-sync.mjs","require-sync.mjs",
    "secrets.VERCEL_TOKEN","public-config.mjs","actions/build-prebuilt","submit-prebuilt.sh"]) {
    const next = workflow.indexOf(key);
    assert(next > position,key);
    position = next;
  }
});
