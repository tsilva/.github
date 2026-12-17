import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

// Match the exact, registered job hierarchy. Vite sites also require a local owner check.
const operation = "Fetch the caller's allowlisted secrets and sync Production";

export async function waitForSync(env, request = fetch, pause = sleep) {
  const { GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: sha, GH_TOKEN: token } = env;
  const repo = env.GITHUB_REPOSITORY;
  const next = new Map([
    ["tsilva/reshoot","1317499522"], ["tsilva/aigrounds","1176162073"], ["tsilva/llame","1174573273"], ["tsilva/modelarchviz","1253290016"],
    ["tsilva/curriculum-vitae","751968666"],
  ]);
  const registered = next.has(repo) && next.get(repo) === env.GITHUB_REPOSITORY_ID &&
    ["workflow_dispatch", "workflow_run"].includes(env.GITHUB_EVENT_NAME);
  const scummweb = repo === "tsilva/scummweb" && env.GITHUB_REPOSITORY_ID === "1194484994" &&
    ["workflow_dispatch", "workflow_run"].includes(env.GITHUB_EVENT_NAME);
  const yomiru = repo === "tsilva/yomiru" && env.GITHUB_REPOSITORY_ID === "1462854175" &&
    env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_ACTOR_ID === "26742" &&
    env.GITHUB_TRIGGERING_ACTOR === "tsilva" && attempt === "1";
  const riftburn = repo === "tsilva/riftburn" && env.GITHUB_REPOSITORY_ID === "1499240245" &&
    env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_ACTOR_ID === "26742" &&
    env.GITHUB_TRIGGERING_ACTOR === "tsilva";
  assert((scummweb || yomiru || registered || riftburn) && env.GITHUB_REF === "refs/heads/main" &&
    env.GITHUB_WORKFLOW_REF === repo + "/.github/workflows/production-delivery.yml@refs/heads/main" &&
    /^[1-9]\d*$/.test(run) && /^[1-9]\d*$/.test(attempt) && /^[a-f0-9]{40}$/.test(sha) && token,
    "Unexpected staging context");
  const sync = riftburn ? "Sync the allowlisted Production settings / deliver" : registered ? (repo === "tsilva/curriculum-vitae" ?
    "Production / deliver / sync / deliver" : "deliver / sync / deliver") : scummweb ? "publish / sync / sync / deliver" : "Sync Yomiru configuration to Production / sync / deliver";
  const url = `https://api.github.com/repos/${repo}/actions/runs/${run}/attempts/${attempt}/jobs?per_page=100`;
  const start = Date.now();
  for (let poll = 1; poll <= 48; poll++) {
    const response = await request(url, {
      headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(8000),
    }).catch(() => null);
    if (response?.ok) {
      const { jobs, total_count: total } = await response.json();
      assert(Array.isArray(jobs) && total <= 100, "Invalid release job list");
      const matches = jobs.filter(j => j.name === sync);
      assert(matches.length <= 1, "Ambiguous configuration job");
      const job = matches[0];
      if (job) {
        assert(job.run_id === Number(run) && job.run_attempt === Number(attempt) && job.head_sha === sha &&
          (yomiru || (job.workflow_name === "Production delivery" && job.head_branch === "main")),
          "Configuration job does not match release");
        if (job.status === "completed") {
          assert.equal(job.conclusion, "success", "Configuration job failed");
          if (jobs.length === total) {
            const steps = job.steps.filter(s => s.name === operation);
            assert(steps.length === 1 && steps[0].status === "completed" &&
              steps[0].conclusion === "success", "Missing successful configuration step");
            return { polls: poll, elapsedMs: Date.now() - start };
          }
        }
      }
    } else {
      await response?.body?.cancel();
      if (response && response.status < 500 && response.status !== 429) throw Error("Cannot read sync evidence");
    }
    await pause(poll < 10 ? 1500 : scummweb ? 5800 : 5000);
  }
  throw Error("No successful configuration sync in this attempt");
}

if (import.meta.main) console.log("Configuration wait", await waitForSync(process.env));
