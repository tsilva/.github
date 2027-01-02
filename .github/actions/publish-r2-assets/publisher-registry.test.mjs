import assert from "node:assert/strict";
import {test} from "node:test";
import {readFile} from "node:fs/promises";
import {workers,build,checksum} from "./build-worker.mjs";
import {render} from "./publisher.mjs";

test("shared Worker inventory reproduces only approved modules", async () => {
  for (const [worker,row] of Object.entries(workers)) {
    assert.match(worker,/^[a-z0-9-]+$/);
    const source = await build(worker);
    assert.equal(checksum(source),row.sha256,worker);
    const module = await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
    assert.equal(typeof module.default.fetch,"function");
    if (["monitor","observer","homepage"].includes(row.adapter)) {
      assert(!source.includes("SITE_ASSETS"));
      if (row.adapter === "homepage") continue;
      const path = row.adapter === "monitor" ? "/observe" : "/before/"+"0".repeat(64)+"/"+"0".repeat(36);
      const request = new Request("https://"+worker+".eng-tiago-silva.workers.dev"+path, {method:"POST"});
      const response = await module.default.fetch(request,{});
      assert.equal(response.status,401,worker);
      assert.equal(response.headers.get("Cache-Control"),"no-store");
    } else {
      assert(source.includes("SITE_ASSETS") && source.includes("If-None-Match"));
      const path = row.adapter === "nesvibes" ? "/site-assets/"+"0".repeat(64)+"/roms/licensed/nes/catalog.json" : "/verify";
      const request = new Request("https://"+worker+".eng-tiago-silva.workers.dev"+path,
        {method:row.adapter === "nesvibes" ? "PUT" : "POST"});
      const response = await module.default.fetch(request,{});
      assert.equal(response.status,401,worker);
    }
  }
  await assert.rejects(build("tubescribe-site-asset-publisher"));
  await assert.rejects(build("__proto__"));
  await assert.rejects(build("chatex-rooms"));
  await assert.rejects(render("llame","direct"));
  await assert.rejects(render("turbotoot","next","0".repeat(40)));
  await assert.rejects(render("demosim","next","main"));
});

test("standalone publisher copies remain byte-identical to their registered template", async () => {
  for (const name of ["yomiru","riftburn"]) {
    assert.equal(await render(name,"direct"),await readFile(new URL(name+"-worker.mjs",import.meta.url),"utf8"));
  }
});

test("the Chatex publisher accepts only the registered website workflow and repository", async () => {
  const name = "chatex-site-asset-publisher";
  const {revision} = workers[name];
  const old = "1f0d2cb9dfc3910f73a2607d6ccdfaf5d2f6839a";
  const source = await build(name);
  assert.notEqual(revision, old);
  assert.equal(source, (await render("chatex","protected",old)).replaceAll(old,revision));
  const service = await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
  const keys = await crypto.subtle.generateKey({
    name:"RSASSA-PKCS1-v1_5", modulusLength:2048, publicExponent:new Uint8Array([1,0,1]), hash:"SHA-256",
  },false,["sign","verify"]);
  const jwk = {...await crypto.subtle.exportKey("jwk",keys.publicKey),kid:"fixture"};
  const request = async () => Response.json({keys:[jwk]});
  const encode = obj => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const prefix = "tsilva/.github/.github/workflows/broker-sentry.yml@";
  async function allowed(overrides) {
    const claims = {
      iss:"https://token.actions.githubusercontent.com", repository_id:"1399606887", repository_owner_id:"26742",
      aud:"https://"+name+".eng-tiago-silva.workers.dev", repository:"tsilva/chatex", ref:"refs/heads/main",
      environment:"Production", runner_environment:"github-hosted", event_name:"workflow_run",
      workflow_ref:"tsilva/chatex/.github/workflows/production-delivery.yml@refs/heads/main",
      sha:"c".repeat(40), job_workflow_sha:revision, job_workflow_ref:prefix+revision,
      nbf:1000, iat:1000, exp:1300, ...overrides,
    };
    const data = encode({alg:"RS256",kid:"fixture"})+"."+encode(claims);
    const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5",keys.privateKey,Buffer.from(data));
    return service.authorized(data+"."+Buffer.from(signature).toString("base64url"),request,1100,()=>{});
  }
  assert.equal(await allowed({}),true);
  for (const change of [{repository_id:"1"},{repository:"tsilva/other"},{job_workflow_ref:prefix+old},
    {job_workflow_sha:old},{job_workflow_sha:old,job_workflow_ref:prefix+old},{workflow_ref:"other"},
    {aud:"https://chatex-rooms.eng-tiago-silva.workers.dev"},{environment:"Preview"}]) {
    assert.equal(await allowed(change),false);
  }
});
