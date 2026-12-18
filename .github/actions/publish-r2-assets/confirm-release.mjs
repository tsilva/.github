// Read-only diagnostics. These checks cannot issue verification receipts.
import assert from "node:assert/strict";
import { workflow } from "./scope.mjs";
import { projectFor } from "./projects.mjs";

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
  assert(project.allowNext || project.allowVite);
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
