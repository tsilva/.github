// Run from a reviewed shared revision only. No caller checkout, secrets or persistent service.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { apiFor, digestFor, readProof, workflow } from "./scope.mjs";
import { projectFor } from "./projects.mjs";
import { verifyIndex } from "./confirm-next.mjs";

export function active(run, repo, id, attempt, sha) {
  assert(run.id===Number(id) && run.run_attempt===Number(attempt) && run.head_branch==="main" &&
    run.head_sha===sha && run.path===workflow && run.repository.full_name===repo &&
    run.head_repository.full_name===repo && run.repository.id===run.head_repository.id &&
    run.status==="in_progress" && (run.event==="workflow_run" ||
      (run.event==="workflow_dispatch" && run.actor.id===26742 && run.triggering_actor.id===26742)) &&
    run.display_title===(repo==="tsilva/yomiru" ? "Release Yomiru "+sha : "Production delivery"));
  const project = projectFor({
    GITHUB_REPOSITORY:repo, GITHUB_REPOSITORY_ID:String(run.repository.id), GITHUB_SHA:sha,
    GITHUB_RUN_ID:id, GITHUB_RUN_ATTEMPT:attempt, GITHUB_EVENT_NAME:run.event,
    GITHUB_ACTOR_ID:String(run.actor.id), GITHUB_TRIGGERING_ACTOR:run.triggering_actor.login,
    GITHUB_REF:"refs/heads/main", GITHUB_WORKFLOW_REF:repo+"/"+workflow+"@refs/heads/main",
  });
  assert(project.receiptWorkflow);
  return project;
}

export function ready(run, {jobs,total_count}) {
  if (jobs.length!==total_count) return false;
  const name = run.repository.id===751968666 ? "Production / publish / assets" :
    [1462854175,1499240245,1194484994].includes(run.repository.id) ? "publish / publish-assets / publish" : "publish / assets";
  const publishers = jobs.filter(j=>j.name===name);
  assert(publishers.length<=1);
  const [job] = publishers;
  if (!job) return false;
  assert(job.run_id===run.id && job.run_attempt===run.run_attempt && job.head_sha===run.head_sha);
  if (job.status==="completed") return null;
  const status = (name, state) => job.steps.filter(s=>s.name===name &&
    (s.conclusion || s.status)===state).length===1;
  return job.status==="in_progress" && status("Publish and verify immutable storage","success") &&
    status("Verify the exact public manifest and files","in_progress");
}

if (import.meta.main) {
  const [repo,id,attempt,sha] = process.argv.slice(2);
  assert(/^tsilva\/(reshoot|aigrounds|modelarchviz|curriculum-vitae|llame|scummweb|yomiru|riftburn)$/.test(repo) &&
    [id,attempt].every(s=>/^[1-9]\d*$/.test(s)) && /^[a-f0-9]{40}$/.test(sha));
  const gh = (...args)=>execFileSync("gh",args,{timeout:20000,encoding:"utf8"}).trim();
  assert.equal(gh("api","user","--jq",".id"),"26742");
  const api = apiFor(repo);
  const root = "actions/runs/"+id;
  const current = () => {
    assert.equal(api("git/ref/heads/main").object.sha,sha,"Superseded release");
    const run = api(root);
    return {project:active(run,repo,id,attempt,sha),run};
  };
  const jobs = () => api(root+"/attempts/"+attempt+"/jobs?per_page=100");
  const artifacts = () => api(root+"/artifacts?per_page=100");
  const {project,run} = current();
  const start = Date.now();
  for (let poll=0; poll<100 && Date.now()-start<420000; poll++) {
    const gate = ready(run,jobs());
    if (gate===null) break;
    if (!gate) {
      if (poll%6===5 && api(root).status==="completed") break;
      await sleep(poll<6 ? 6000 : 4000);
      continue;
    }
    const batch = artifacts();
    if (batch.artifacts.length!==batch.total_count) { await sleep(2000); continue; }
    const digest = digestFor(batch,run);
    let mask;
    try {
      mask = readProof(batch,run,api).mask;
    } catch {
      console.log("No usable scope. Checking the entire manifest.");
    }
    assert.deepEqual(current().project,project);
    const result = await verifyIndex(project,digest,fetch,mask);
    console.log(JSON.stringify({id,attempt,digest,...result}));
    if (!ready(run,jobs())) break;
    assert.equal(digestFor(artifacts(),run),digest);
    assert.deepEqual(current().project,project);
    console.log(gh("workflow","run",project.receiptWorkflow,"--repo",repo,"--ref","main",
      "-f","run_id="+id,"-f","attempt="+attempt,"-f","manifest="+digest));
    break;
  }
  if (repo === "tsilva/reshoot") {
    const {confirmProtection} = await import("../r2-prebuilt/protected/confirm.mjs");
    await confirmProtection({api,run,current,artifacts,gh});
  }
}
