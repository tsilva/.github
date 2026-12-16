import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { selectHandoff } from "./observe.mjs";

const sha = "a".repeat(40);
const digest = "d".repeat(64);
const workflow = file => readFileSync(new URL("../../workflows/" + file + ".yml", import.meta.url), "utf8");
const release = workflow("next-release");
for (const [name,id] of [["curriculum-vitae",751968666],["aigrounds",1176162073],["modelarchviz",1253290016]]) {
  test(name + " binds early artifacts to this main run and rejects conflicting evidence", () => {
    const cdn = name !== "curriculum-vitae";
    const env = {GITHUB_RUN_ID:"42",GITHUB_RUN_ATTEMPT:"2",GITHUB_SHA:sha,GITHUB_REPOSITORY:"tsilva/"+name,
      GITHUB_REPOSITORY_ID:String(id),EXPECT_ASSETS:String(cdn)};
    const maps = {id:123,name:"sentry-maps-42-2.age", expired:false, digest:"sha256:"+digest,size_in_bytes:20,
      workflow_run:{repository_id:id,head_repository_id:id,id:42,head_sha:sha,head_branch:"main"}};
    const files = {...maps,id:124,name:"public-assets-42-2-"+digest};
    const match = list => selectHandoff({artifacts:list,total_count:list.length},env);
    assert.equal(match([]),null);
    assert.equal(match([maps,{...files,name:"public-assets-42-1-"+digest}])?.["sentry-artifact"],cdn?undefined:"123");
    assert.throws(() => match([maps,maps]));
    assert.throws(() => match([{...maps,expired:true},files]));
    assert.throws(() => match([{...maps,workflow_run:{...maps.workflow_run,head_sha:"other"}},files]));
    if (cdn) assert.equal(match([maps,files]).manifest,digest);
    else assert.throws(() => match([maps,files]));
  });
}
test("a missing or mismatched early handoff cannot promote", () => {
  const script=release.split("Match the early handoff")[1].split("run: |\n")[1].split("      - name:")[0];
  const env = {MAPS:"1",STAGED_MAPS:"1",FILES:"2",STAGED_FILES:"2",DIGEST:digest,STAGED_DIGEST:digest,
    GITHUB_ENV:"/dev/null",GITHUB_REPOSITORY_ID:"1176162073"};
  const result = diff => spawnSync("bash",["-ec",script],{env:{...env,...diff}}).status;
  assert.equal(result({}),0);
  for (const diff of [{STAGED_MAPS:""},{MAPS:"3"},{STAGED_FILES:"1"},{DIGEST:"wrong"},{STAGED_DIGEST:""}])
    assert.notEqual(result(diff),0);
  assert.equal(result({GITHUB_REPOSITORY_ID:"751968666",FILES:"",STAGED_FILES:"",DIGEST:"",STAGED_DIGEST:""}),0);
});
test("staging waits before any Production read and early publication cannot bypass staging", () => {
  const stage = workflow("vercel-prebuilt");
  const wait = stage.indexOf("/r2-prebuilt/wait");
  assert(wait > stage.indexOf("Install locked application dependencies"));
  assert(wait < stage.indexOf("VERCEL_TOKEN: ${{ secrets.VERCEL_TOKEN }}"));
  assert.match(release,/needs: \[stage, handoff, upload, assets\]/);
  assert.match(release,/needs.stage.result == 'success'/);
  assert.match(release,/needs.assets.result == 'success'/);
  assert.match(release,/needs.upload.result == 'success'/);
  assert.match(release,/wait-for-purge: true/);
  assert.match(workflow("release-eligibility"),/jobs.scan.outputs.verified == 'true'/);
});
