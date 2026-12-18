import assert from "node:assert/strict";
import {test} from "node:test";
import {renderWorker} from "./next-worker.mjs";

const broker = "b".repeat(40);
const projects = [
  ["aigrounds", "1176162073"], ["modelarchviz", "1253290016"],
  ["llame", "1174573273"], ["reshoot", "1317499522"], ["curriculum-vitae", "751968666"],
];

test("publisher trust pairs a workflow path with its exact revision", async () => {
  const keys = await crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]), hash: "SHA-256",
  }, false, ["sign", "verify"]);
  const jwk = {...await crypto.subtle.exportKey("jwk", keys.publicKey), kid:"test"};
  const request = async () => Response.json({keys:[jwk]});
  const encode = obj => Buffer.from(JSON.stringify(obj)).toString("base64url");
  for (const [name,id] of projects) {
    const legacy = "f1e8a12df2d794978cba945da202128d858d5f94";
    const original = await renderWorker(name,legacy);
    for (const mode of ["transition","broker"]) {
      const source = await renderWorker(name,broker,mode);
      const withoutTrust = text => text.replace(/^      (sha|workflow): .*$/gm,"");
      assert.equal(withoutTrust(source),withoutTrust(original));
      const worker = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
      async function accepted(workflow,pin,overrides = {}) {
        const claims = {
          iss:"https://token.actions.githubusercontent.com", repository_id:id, repository_owner_id:"26742",
          aud:"https://"+name+"-site-asset-publisher.eng-tiago-silva.workers.dev", repository:"tsilva/"+name,
          ref:"refs/heads/main", environment:"Production", runner_environment:"github-hosted", event_name:"workflow_run",
          workflow_ref:"tsilva/"+name+"/.github/workflows/production-delivery.yml@refs/heads/main",
          sha:"c".repeat(40), job_workflow_sha:pin, nbf:1000, iat:1000, exp:1300,
          job_workflow_ref:"tsilva/.github/.github/workflows/"+workflow+".yml@"+pin, ...overrides,
        };
        const data = encode({alg:"RS256",kid:"test"})+"."+encode(claims);
        const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5",keys.privateKey,Buffer.from(data));
        return worker.authorized(data+"."+Buffer.from(signature).toString("base64url"),request,1100,()=>{});
      }
      assert.equal(await accepted("broker-next",broker),true);
      assert.equal(await accepted("next-release",legacy),mode==="transition");
      assert.equal(await accepted("broker-next",legacy),false);
      assert.equal(await accepted("next-release",broker),false);
      for (const changed of [{repository_id:"1"},{environment:"Preview"},{workflow_ref:"other"},
        {job_workflow_sha:legacy},{ref:"refs/heads/other"},{event_name:"workflow_dispatch",actor_id:"1"}]) {
        assert.equal(await accepted("broker-next",broker,changed),false);
      }
    }
  }
  await assert.rejects(renderWorker("other",broker,"broker"));
  await assert.rejects(renderWorker("llame","main","broker"));
  await assert.rejects(renderWorker("llame",broker,"all"));
});
