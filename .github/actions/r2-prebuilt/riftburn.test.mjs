import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";
import {join} from "node:path";
import test from "node:test";
import {projectFor} from "../publish-r2-assets/projects.mjs";
import {serve} from "../publish-r2-assets/riftburn-worker.mjs";

const env = {
  GITHUB_REPOSITORY:"tsilva/riftburn", GITHUB_REPOSITORY_ID:"1499240245",
  GITHUB_ACTOR_ID:"26742", GITHUB_TRIGGERING_ACTOR:"tsilva",
  GITHUB_SHA:"a".repeat(40), GITHUB_RUN_ID:"12", GITHUB_RUN_ATTEMPT:"2",
  GITHUB_REF:"refs/heads/main", GITHUB_EVENT_NAME:"workflow_dispatch",
  GITHUB_WORKFLOW_REF:"tsilva/riftburn/.github/workflows/production-delivery.yml@refs/heads/main",
};
const policy = vars => JSON.parse(execFileSync("bash", [join(import.meta.dirname,"identity.sh")],
  {env:{PATH:process.env.PATH,...vars},stdio:"pipe"}));

test("Riftburn staging and publication require the same owner dispatch", () => {
  assert.equal(policy(env).projectId, "prj_8whtWXvfV3jIGbxgntsMwIFUrqmK");
  assert.equal(projectFor(env).cdn, "https://assets-riftburn.tsilva.eu");
  for (const change of [{GITHUB_ACTOR_ID:"1"}, {GITHUB_TRIGGERING_ACTOR:"other"},
    {GITHUB_REPOSITORY_ID:"1462854175"}, {GITHUB_REPOSITORY:"tsilva/yomiru"},
    {GITHUB_EVENT_NAME:"workflow_run"}, {GITHUB_REF:"refs/heads/test"},
    {GITHUB_WORKFLOW_REF:"other.yml"}]) {
    assert.throws(() => policy({...env,...change}));
    assert.throws(() => projectFor({...env,...change}));
  }
});

test("Riftburn publisher denies unauthorized writes, reads and deletes", async () => {
  const url = projectFor(env).publisher + "/site-assets/" + "a".repeat(64) + "/cover.png";
  for (const [method,status] of [["PUT",401],["GET",405],["DELETE",405]]) {
    assert.equal((await serve(new Request(url,{method}),{})).status,status);
  }
});
