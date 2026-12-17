import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { sameRun } from "../../publish-r2-assets/scope.mjs";
import { sha256Of } from "../../publish-r2-assets/assets.mjs";
import { checkProtection } from "./check.mjs";

export function challenge(batch, run) {
  if (batch.total_count !== batch.artifacts.length) return;
  const prefix = "sso-v1-" + run.id + "-" + run.run_attempt + "-";
  const matches = batch.artifacts.filter(a => a.name.startsWith(prefix));
  if (!matches.length) return;
  assert.equal(matches.length, 1);
  const [a] = matches;
  assert(sameRun(a, run) && Number.isSafeInteger(a.id) && a.size_in_bytes <= 8192);
  const digest = a.name.slice(prefix.length);
  assert.match(digest, /^[a-f0-9]{64}$/);
  return {a, digest};
}

// Read only the bounded URL inventory. Never unpack or execute caller files.
export async function confirmProtection({api, run, current, artifacts, gh}) {
  assert.equal(run.repository.full_name, "tsilva/reshoot");
  const start = Date.now();
  while (Date.now() - start < 420000) {
    const state = api("actions/runs/" + run.id);
    if (state.status === "completed" || state.run_attempt !== run.run_attempt) return;
    const match = challenge(artifacts(), run);
    if (!match) { await sleep(4000); continue; }
    current();
    const {a, digest} = match;
    const zip = api("actions/artifacts/" + a.id + "/zip", true);
    assert.equal("sha256:" + sha256Of(zip), a.digest);
    const data = execFileSync("python3", ["-I", "-c",
      'import io,sys,zipfile\nz=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\n' +
      'assert z.namelist()==["protected-paths.json"] and z.infolist()[0].file_size<2048\nsys.stdout.buffer.write(z.read("protected-paths.json"))'],
      {input:zip, timeout:5000, maxBuffer:2048});
    assert.equal(sha256Of(data), digest);
    const {deployment, paths} = JSON.parse(data);
    assert.equal(deployment, "gha-" + run.id + "-" + run.run_attempt);
    assert(await checkProtection(paths, deployment));
    current();
    assert.equal(challenge(artifacts(), run)?.digest, digest);
    console.log(gh("workflow","run","public-asset-receipt.yml","--repo","tsilva/reshoot","--ref","main",
      "-f","run_id="+run.id,"-f","attempt="+run.run_attempt,"-f","manifest="+digest,"-f","protection=true"));
    return;
  }
  throw Error("Timed out checking for a protected release challenge");
}
