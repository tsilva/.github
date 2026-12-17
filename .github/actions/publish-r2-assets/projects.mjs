import assert from "node:assert/strict";

// Each origin pair must own an isolated site-assets/ namespace. The Worker
// independently verifies the signed repository, environment, caller and job.
const projects = new Map([
  ["751968666", {
    repository: "tsilva/curriculum-vitae",
    publisher: "https://curriculum-vitae-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://www.tsilva.eu",
    cdn: "https://curriculum-vitae-r2.tsilva.eu",
    allowNext: true,
    ownerReceipt: true,
    minObjects: 4,
    receiptWorkflow: "public-asset-receipt.yml",
  }],
  ["1497743468", {
    repository: "tsilva/demolab",
    publisher: "https://demolab-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://demolab.tsilva.eu",
    cdn: "https://assets-demolab.tsilva.eu",
    minObjects: 5,
  }],
  ["1253290016", {
    repository: "tsilva/modelarchviz",
    publisher: "https://modelarchviz-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://modelarchviz.tsilva.eu",
    cdn: "https://assets-modelarchviz.tsilva.eu",
    allowNext: true,
    ownerReceipt: true,
    minObjects: 3,
    receiptWorkflow: "public-asset-receipt.yml",
  }],
  ["1174573273", {
    repository: "tsilva/llame",
    publisher: "https://llame-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://llame.tsilva.eu",
    cdn: "https://assets-llame.tsilva.eu",
    allowNext: true,
    ownerReceipt: true,
    minObjects: 3,
    receiptWorkflow: "public-asset-receipt.yml",
  }],
  ["1317499522", {
    repository: "tsilva/reshoot",
    publisher: "https://reshoot-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://reshoot.tsilva.eu",
    cdn: "https://assets-reshoot.tsilva.eu",
    allowNext: true,
    ownerReceipt: true,
    minObjects: 117,
    receiptWorkflow: "public-asset-receipt.yml",
  }],
  ["1176162073", {
    repository: "tsilva/aigrounds",
    publisher: "https://aigrounds-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://aigrounds.tsilva.eu",
    cdn: "https://assets-aigrounds.tsilva.eu",
    allowNext: true,
    ownerReceipt: true,
    minObjects: 3,
    receiptWorkflow: "public-asset-receipt.yml",
  }],
  ["1462854175", {
    repository: "tsilva/yomiru",
    publisher: "https://yomiru-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://yomiru.tsilva.eu",
    cdn: "https://assets-yomiru.tsilva.eu",
    allowVite: true,
    receiptWorkflow: "public-asset-receipt.yml",
    minObjects: 4,
  }],
  ["1499240245", {
    repository: "tsilva/riftburn",
    publisher: "https://riftburn-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://riftburn.tsilva.eu",
    cdn: "https://assets-riftburn.tsilva.eu",
    allowVite: true,
    receiptWorkflow: "public-asset-receipt.yml",
    minObjects: 3,
  }],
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
  assert.ok(project && (!project.allowVite || (env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    env.GITHUB_ACTOR_ID === "26742" && env.GITHUB_TRIGGERING_ACTOR === "tsilva")) && env.GITHUB_REPOSITORY === project.repository &&
    env.GITHUB_REF === "refs/heads/main" &&
    env.GITHUB_WORKFLOW_REF === project.repository + "/.github/workflows/production-delivery.yml@refs/heads/main" &&
    ["workflow_run", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME) &&
    /^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID) && /^[1-9][0-9]*$/.test(env.GITHUB_RUN_ATTEMPT) &&
    /^[0-9a-f]{40}$/.test(env.GITHUB_SHA), "Unapproved R2 publication context");
  return { ...project, deploymentId: "gha-" + env.GITHUB_RUN_ID + "-" + env.GITHUB_RUN_ATTEMPT };
}
