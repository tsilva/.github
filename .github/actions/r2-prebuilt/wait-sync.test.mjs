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
  assert.match(workflow,/!inputs.next && steps.policy.outputs.project == 'yomiru'/);
  let position = -1;
  for (const key of ["actions/prepare-prebuilt","wait-sync.mjs","require-sync.mjs",
    "secrets.VERCEL_TOKEN","public-config.mjs","actions/build-prebuilt","submit-prebuilt.sh"]) {
    const next = workflow.indexOf(key);
    assert(next > position,key);
    position = next;
  }
});

test("ScummWEB requires the matching trusted sync step on both automatic releases and retries", async () => {
  const scumm = {...env, GITHUB_REPOSITORY:"tsilva/scummweb", GITHUB_REPOSITORY_ID:"1194484994",
    GITHUB_EVENT_NAME:"workflow_run", GITHUB_RUN_ATTEMPT:"2",
    GITHUB_WORKFLOW_REF:"tsilva/scummweb/.github/workflows/production-delivery.yml@refs/heads/main"};
  const good = {...job,name:"publish / sync / sync / deliver",workflow_name:"Production delivery",
    head_branch:"main",run_attempt:2};
  for (const event of ["workflow_run","workflow_dispatch"]) {
    const sequence = [null, response([{...good,status:"in_progress",conclusion:null}]),response([good])];
    const result = await waitForSync({...scumm,GITHUB_EVENT_NAME:event},async url=>{
      assert.match(url,/\/repos\/tsilva\/scummweb\/actions\/runs\/42\/attempts\/2\/jobs/);
      return sequence.shift();
    },pause);
    assert.equal(result.polls,3);
  }
  for(const change of [{run_id:3},{run_attempt:1},{workflow_name:"CI"},{head_branch:"not-main"},
    {head_sha:"d".repeat(40)},{steps:[]},{steps:[{...step,conclusion:"skipped"}]},{conclusion:"failure"}]) {
    await assert.rejects(waitForSync(scumm,async()=>response([{...good,...change}]),pause));
  }
  await assert.rejects(waitForSync(scumm,async()=>response([good,good]),pause));
  await assert.rejects(waitForSync(scumm,async()=>response([good],2),pause));
  await assert.rejects(waitForSync({...scumm,GITHUB_REPOSITORY_ID:"1462854175"},async()=>response([good]),pause));
});

for (const [site, id, prefix] of [["aigrounds","1176162073",""],["modelarchviz","1253290016",""],
  ["curriculum-vitae","751968666","Production / "]]) {
  test(site + " requires its own successful configuration step on this attempt", async () => {
    const context = {...env,GITHUB_REPOSITORY:"tsilva/"+site,GITHUB_REPOSITORY_ID:id,
      GITHUB_WORKFLOW_REF:"tsilva/"+site+"/.github/workflows/production-delivery.yml@refs/heads/main",
      GITHUB_EVENT_NAME:"workflow_run"};
    const active = {...job,name:prefix+"deliver / sync / deliver",head_branch:"main",workflow_name:"Production delivery"};
    const check = changes => waitForSync(context,async () => response([{...active,...changes}]),pause);
    assert.equal((await check({})).polls,1);
    for (const change of [{run_attempt:2},{conclusion:"failure"},{head_branch:"feature"},
      {steps:[]},{steps:[{...step,conclusion:"skipped"}]}]) await assert.rejects(check(change));
    await assert.rejects(waitForSync({...context,GITHUB_REPOSITORY_ID:"1"},assert.fail,pause));
  });
}

test("Riftburn requires owner dispatch and the exact successful trusted step",async()=>{
  const context={...env,GITHUB_REPOSITORY:"tsilva/riftburn",GITHUB_REPOSITORY_ID:"1499240245",
    GITHUB_WORKFLOW_REF:"tsilva/riftburn/.github/workflows/production-delivery.yml@refs/heads/main"};
  const done={...job,name:"Sync the allowlisted Production settings / deliver",
    head_branch:"main",workflow_name:"Production delivery"};
  const check=(change,edit)=>waitForSync({...context,...change},async()=>response([{...done,...edit}]),pause);
  assert.equal((await check()).polls,1);
  for(const key of ["GITHUB_ACTOR_ID","GITHUB_TRIGGERING_ACTOR","GITHUB_EVENT_NAME","GITHUB_WORKFLOW_REF"])
    await assert.rejects(check({[key]:"other"}));
  for(const patch of [{name:job.name},{run_attempt:2},{steps:[]},{conclusion:"failure"},{head_branch:"dev"}])
    await assert.rejects(check({},patch));
});
