import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {sha} from "./assets.mjs";
import {hostnameCoverage} from "../release-audit/cache-policy.mjs";

const read=path=>readFileSync(new URL(path,import.meta.url),"utf8");
const caller=read("../../fixtures/nesvibes/production-delivery.yml.txt");
const workflow=read("../../workflows/nesvibes-cache.yml");

function permissions(source,job) {
  const block=source.split("\n  "+job+":\n")[1]?.split(/\n  \S/)[0];
  const lines=block?.match(/^    permissions:\n((?:      [\w-]+: \w+\n)+)/m);
  assert(lines,"Missing explicit permissions for "+job);
  return Object.fromEntries(lines[1].trim().split(/\n +/).map(line=>line.split(": ")));
}

// GitHub checks every nested job before evaluating verify-only or audit.
function check(source) {
  const grants={contents:"read",actions:"read","id-token":"write"};
  for(const job of ["cache","verify-pages"]){
    const access=permissions(source,job);
    for(const nested of ["rules","probe","pages"]){
      for(const [key,value] of Object.entries(permissions(workflow,nested)))
        assert.equal(access[key],value,job+" must allow "+nested+" to request "+key);
    }
    assert.deepEqual(access,grants);
  }
  assert.deepEqual(permissions(workflow,"pages"),{contents:"read","id-token":"write"});
}

test("the normalized registered NESVibes caller covers both cache workflow calls",()=>{
  const site=JSON.parse(read("../release-audit/cache-sites.json")).nesvibes;
  const registry=JSON.parse(read("../production-delivery/fleet-releases.json"));
  assert.equal(sha(caller),registry[site.id].digest);
  hostnameCoverage(site,caller.replaceAll("@PIN","@"+"a".repeat(40)));
  check(caller);
  for(const job of ["cache","verify-pages"]){
    const start=caller.indexOf("\n  "+job+":\n");
    const broken=caller.slice(0,start)+caller.slice(start).replace("      actions: read\n","");
    assert.throws(()=>check(broken),/must allow probe to request actions/);
  }
});
