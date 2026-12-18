import test from "node:test";
import assert from "node:assert/strict";
import {withObserver} from "./observer.mjs";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

const site="https://reshoot.tsilva.eu",cdn="https://assets-reshoot.tsilva.eu";
test("no browser launches for successful direct observations or unrelated destinations",async()=>{
  await withObserver({site,cdn},async read=>{
    for(const url of [site+"/",cdn+"/private",cdn+".example/site-assets/a","https://user@assets-reshoot.tsilva.eu/site-assets/a"]) {
      await assert.rejects(read(url,{redirect:"error",headers:{}}));
    }
    await assert.rejects(read(cdn+"/site-assets/a",{redirect:"error",headers:{Origin:"https://other.invalid"}}));
  },assert.fail);
});
test("the browser process receives release identifiers but no credentials",t=>{
  const dir=mkdtempSync(join(tmpdir(),"observer-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,"node"),"#!/bin/sh\nenv | cut -d= -f1\n",{mode:0o700});
  const env={PATH:dir+":"+process.env.PATH,HOME:dir,RUNNER_TEMP:dir,GH_TOKEN:"fake",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN:"fake",VERCEL_TOKEN:"fake",NODE_OPTIONS:"fake"};
  for(const name of ["REPOSITORY","REPOSITORY_ID","SHA","REF","RUN_ID","RUN_ATTEMPT","EVENT_NAME","WORKFLOW_REF","ACTOR_ID","TRIGGERING_ACTOR","OUTPUT","STEP_SUMMARY"]) env["GITHUB_"+name]="fixture";
  for(const key of ["DIGEST","FILE","STORED","PROTECTED_PATHS"]) env[key]="fixture";
  for(const mode of ["assets","protected"]) {
    const run=spawnSync("bash",[fileURLToPath(new URL("isolated.sh",import.meta.url)),mode],{env,encoding:"utf8"});
    assert.equal(run.status,0,run.stderr);
    assert.match(run.stdout,/GITHUB_RUN_ATTEMPT/);
    assert.doesNotMatch(run.stdout,/TOKEN|NODE_OPTIONS/);
    assert.equal(run.stdout.includes("PROTECTED_PATHS"),mode==="protected");
    assert.equal(run.stdout.includes("STORED"),mode==="assets");
  }
});
