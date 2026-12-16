import test from "node:test";
import assert from "node:assert/strict";
import {handoff} from "./ready.mjs";

const id={run:12,attempt:2,sha:"a".repeat(40)};
const job={name:"publish / prepare / prepare",run_id:12,run_attempt:2,head_sha:id.sha,status:"completed",conclusion:"success"};
const file={id:345,name:"gallery-assets-12-2-"+"b".repeat(64),size_in_bytes:1000,expired:false,digest:"sha256:"+"c".repeat(64),
  workflow_run:{id:12,head_sha:id.sha,head_branch:"main",repository_id:1497743468,head_repository_id:1497743468}};
function check(jobs,artifacts=[file],count=jobs.length){
  return handoff(id,path=>path.startsWith("attempts/2/jobs?")?{total_count:count,jobs}:{total_count:artifacts.length,artifacts});
}
test("publisher waits through queued jobs and incomplete or stale results",()=>{
  assert.equal(check([]),undefined);
  assert.equal(check([job],[file],2),undefined);
  assert.equal(check([{...job,status:"queued"}]),undefined);
  assert.equal(check([job],[{...file,name:file.name.replace("-2-","-1-")}]),undefined);
  assert.deepEqual(check([job]),{artifact:345,manifest:"b".repeat(64)});
});
test("reject failed, ambiguous or mismatched preparations and archives",()=>{
  for(const bad of [{conclusion:"failure"},{conclusion:"skipped"},{run_attempt:1},{head_sha:"old"},{run_id:11}])
    assert.throws(()=>check([{...job,...bad}]));
  assert.throws(()=>check([job,job]));
  assert.throws(()=>check([job],[file,file]));
  for(const bad of [{expired:true},{digest:null},{name:file.name+"abc"},{id:0},{size_in_bytes:0},
    ...[{id:11},{head_sha:"old"},{repository_id:9},{head_repository_id:3},{head_branch:"test"}].map(change=>({workflow_run:{...file.workflow_run,...change}}))])
    assert.throws(()=>check([job],[{...file,...bad}]));
});
