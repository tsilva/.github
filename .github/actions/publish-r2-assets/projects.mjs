import assert from "node:assert/strict";

// Each origin pair must own an isolated site-assets/ namespace. The Worker
// independently verifies the signed repository, environment, caller and job.
const projects = new Map([
  ["1194484994", {
    repository: "tsilva/scummweb",
    publisher: "https://scummweb-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://scummweb.tsilva.eu",
    cdn: "https://games.scummweb.tsilva.eu",
    allowNext: true,
    minObjects: 2,
    receiptWorkflow: "public-asset-receipt.yml",
  }],
]);

export function projectFor(env) {
  const project = projects.get(env.GITHUB_REPOSITORY_ID);
  assert.ok(project && env.GITHUB_REPOSITORY === project.repository &&
    env.GITHUB_REF === "refs/heads/main" &&
    env.GITHUB_WORKFLOW_REF === project.repository + "/.github/workflows/production-delivery.yml@refs/heads/main" &&
    ["workflow_run", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME) &&
    /^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID) && /^[1-9][0-9]*$/.test(env.GITHUB_RUN_ATTEMPT) &&
    /^[0-9a-f]{40}$/.test(env.GITHUB_SHA), "Unapproved R2 publication context");
  return { ...project, deploymentId: "gha-" + env.GITHUB_RUN_ID + "-" + env.GITHUB_RUN_ATTEMPT };
}
