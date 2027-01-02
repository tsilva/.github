import assert from "node:assert/strict";

// Each origin pair must own an isolated site-assets/ namespace. The Worker
// independently verifies the signed repository, environment, caller and job.
import {onlyFans,protectedSites} from "./unfinished/policy.mjs";
const projects = new Map([
  ...protectedSites,
  ["1520966559", {
    repository: "tsilva/turbotoot",
    publisher: "https://turbotoot-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://turbotoot.tsilva.eu",
    cdn: "https://assets-turbotoot.tsilva.eu",
    allowVite: true,
    minObjects: 6,
  }],
  ["1514899483", onlyFans],
  ["1126848827", {
    repository: "tsilva/demosim",
    publisher: "https://demosim-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://demosim.tsilva.eu",
    cdn: "https://assets-demosim.tsilva.eu",
    allowNext: true,
    minObjects: 3,
  }],
  ["1166859429", {
    repository: "tsilva/minariviz",
    publisher: "https://minariviz-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://minariviz.tsilva.eu",
    cdn: "https://assets-minariviz.tsilva.eu",
    allowNext: true,
    minObjects: 3,
  }],
  ["1172540229", {
    repository: "tsilva/dedrive",
    publisher: "https://dedrive-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://dedrive.tsilva.eu",
    cdn: "https://assets-dedrive.tsilva.eu",
    allowNext: true,
    minObjects: 3,
  }],
  ["1252573192", {
    repository: "tsilva/waxon",
    publisher: "https://waxon-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://waxon.tsilva.eu",
    cdn: "https://assets-waxon.tsilva.eu",
    allowNext: true,
    minObjects: 3,
  }],
  ["1176180208", {
    repository: "tsilva/aipit",
    publisher: "https://aipit-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://aipit.tsilva.eu",
    cdn: "https://assets-aipit.tsilva.eu",
    allowNext: true,
    minObjects: 3,
  }],
  ["1501986294", {
    repository: "tsilva/dontflinch",
    publisher: "https://dontflinch-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://dontflinch.tsilva.eu",
    cdn: "https://assets-dontflinch.tsilva.eu",
    minObjects: 6,
  }],
  ["751968666", {
    repository: "tsilva/curriculum-vitae",
    publisher: "https://curriculum-vitae-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://www.tsilva.eu",
    cdn: "https://curriculum-vitae-r2.tsilva.eu",
    allowNext: true,
    minObjects: 4,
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
    minObjects: 3,
  }],
  ["1174573273", {
    repository: "tsilva/llame",
    publisher: "https://llame-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://llame.tsilva.eu",
    cdn: "https://assets-llame.tsilva.eu",
    allowNext: true,
    minObjects: 3,
  }],
  ["1317499522", {
    repository: "tsilva/reshoot",
    publisher: "https://reshoot-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://reshoot.tsilva.eu",
    cdn: "https://assets-reshoot.tsilva.eu",
    allowNext: true,
    publicBundles: true,
    minObjects: 117,
  }],
  ["1176162073", {
    repository: "tsilva/aigrounds",
    publisher: "https://aigrounds-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://aigrounds.tsilva.eu",
    cdn: "https://assets-aigrounds.tsilva.eu",
    allowNext: true,
    minObjects: 3,
  }],
  ["1462854175", {
    repository: "tsilva/yomiru",
    publisher: "https://yomiru-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://yomiru.tsilva.eu",
    cdn: "https://assets-yomiru.tsilva.eu",
    allowVite: true,
    minObjects: 4,
  }],
  ["1228841811", {
    repository: "tsilva/embeddingviz",
    publisher: "https://embeddingviz-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://embeddingviz.tsilva.eu",
    cdn: "https://assets-embeddingviz.tsilva.eu",
    allowVite: true,
    minObjects: 8,
  }],
  ["1238743750", {
    repository: "tsilva/modelviz",
    publisher: "https://modelviz-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://modelviz.tsilva.eu",
    cdn: "https://assets-modelviz.tsilva.eu",
    allowVite: true,
    minObjects: 8,
  }],
  ["1499240245", {
    repository: "tsilva/riftburn",
    publisher: "https://riftburn-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://riftburn.tsilva.eu",
    cdn: "https://assets-riftburn.tsilva.eu",
    allowVite: true,
    minObjects: 3,
  }],
  ["1194484994", {
    repository: "tsilva/scummweb",
    publisher: "https://scummweb-site-asset-publisher.eng-tiago-silva.workers.dev",
    site: "https://scummweb.tsilva.eu",
    cdn: "https://games.scummweb.tsilva.eu",
    allowNext: true,
    minObjects: 2,
  }],
]);

export function projectFor(env) {
  const project = projects.get(env.GITHUB_REPOSITORY_ID);
  if (project === onlyFans || env.GITHUB_REPOSITORY_ID === "1520966559") {
    assert(env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_ACTOR_ID === "26742" &&
      env.GITHUB_TRIGGERING_ACTOR === "tsilva" && env.GITHUB_RUN_ATTEMPT === "1");
  }
  assert.ok(project && ((!project.allowVite && project.repository !== "tsilva/dontflinch") ||
    (["tsilva/modelviz","tsilva/embeddingviz"].includes(project.repository) && env.GITHUB_EVENT_NAME === "workflow_run") ||
    (env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    env.GITHUB_ACTOR_ID === "26742" && env.GITHUB_TRIGGERING_ACTOR === "tsilva")) && env.GITHUB_REPOSITORY === project.repository &&
    env.GITHUB_REF === "refs/heads/main" &&
    env.GITHUB_WORKFLOW_REF === project.repository + "/.github/workflows/production-delivery.yml@refs/heads/main" &&
    ["workflow_run", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME) &&
    /^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID) && /^[1-9][0-9]*$/.test(env.GITHUB_RUN_ATTEMPT) &&
    /^[0-9a-f]{40}$/.test(env.GITHUB_SHA), "Unapproved R2 publication context");
  return { ...project, deploymentId: "gha-" + env.GITHUB_RUN_ID + "-" + env.GITHUB_RUN_ATTEMPT };
}

// Worker generation only. SiteFactory has a separate preview delivery path.
export function registeredPublisher(name) {
  const rows = [...projects, ["1501042727", {
    repository:"tsilva/sitefactory", publisher:"https://sitefactory-preview-publisher.eng-tiago-silva.workers.dev",
  }]].filter(([,p]) => p.repository === "tsilva/" + name);
  assert.equal(rows.length, 1, "Unknown or ambiguous publisher");
  const [[id,project]] = rows;
  const worker = new URL(project.publisher).hostname.split(".")[0];
  assert.equal(project.publisher, "https://" + worker + ".eng-tiago-silva.workers.dev");
  return {id,worker,project};
}
