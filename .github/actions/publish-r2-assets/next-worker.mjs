// Emit a single, self-contained Worker per bucket. Reuse the reviewed OIDC,
// conditional PUT and batch HEAD implementation without a runtime dependency.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { sampleType } from "./reshoot.mjs";
import { assetLimit, demoImageType, nextType } from "./assets.mjs";

export async function renderWorker(project, pin, mode = "legacy") {
  assert.ok(["legacy", "transition", "broker"].includes(mode));
  if (["demosim","minariviz","dedrive","waxon","aipit"].includes(project)) assert.equal(mode, "broker");
  const id = new Map([
    ["demosim","1126848827"],
    ["minariviz","1166859429"],
    ["dedrive","1172540229"],
    ["waxon","1252573192"],
    ["aipit","1176180208"],
    ["curriculum-vitae","751968666"], ["llame","1174573273"], ["reshoot","1317499522"], ["aigrounds","1176162073"], ["modelarchviz","1253290016"]]).get(project);
  assert.ok(id && /^[a-f0-9]{40}$/.test(pin));
  const source = await readFile(new URL("yomiru-worker.mjs", import.meta.url), "utf8");
  let worker = source.replaceAll("1462854175", id).replaceAll("yomiru", project)
    .replace('claims.event_name === "workflow_dispatch" && claims.actor_id === "26742"',
      'claims.event_name === "workflow_run" || (claims.event_name === "workflow_dispatch" && claims.actor_id === "26742")')
    .replace("claims.job_workflow_sha === claims.sha", 'claims.job_workflow_sha === "' + pin + '"')
    .replace(/claims\.job_workflow_ref === "[^"]+"/,
      'claims.job_workflow_ref === "tsilva/.github/.github/workflows/next-release.yml@' + pin + '"')
    .replace(/export function viteType[\s\S]*?\n\}/, () => "export " + nextType.toString())
    .replaceAll("viteType(", "nextType(").replace("gzip|json", "pdf|gzip|json");
  if (project === "reshoot") {
    worker = worker.replace(/export function nextType[\s\S]*?\n\}/, () => "export " + sampleType.toString())
      .replace(/function expectedHash[\s\S]*?\n\}/, () => `function expectedHash(key, contentType) {
  const match = validPath("/" + key);
  if (!match) return null;
  const expected = match[2] === "publication.json" ? "application/json" : sampleType(match[2]);
  return expected && expected === contentType ? match[1] : null;
}`)
      .replace(" || nextType(key)", "");
    assert(!worker.includes("nextType") && worker.includes("sampleType(match[2])"));
  }
  if (project === "curriculum-vitae") {
    worker = worker.replace("image\\/(?:png", "video\\/mp4|image\\/(?:png");
    assert.ok(worker.includes("video\\/mp4"));
  }
  if (project === "demosim") {
    worker = worker.replace("export function nextType(key, llame = false) {", () =>
      demoImageType.toString() + "\nexport function nextType(key, llame = false) {\n  const image = demoImageType(key);\n  if (image) return image;");
    assert.ok(worker.includes("const image = demoImageType(key)"));
  }
  if (project === "llame") {
    worker = worker.replace("const limit = 16 * 1024 * 1024;", () => assetLimit.toString())
      .replace("llame = false", "llame = true")
      .replace("item.size > limit", 'item.size > assetLimit("tsilva/llame", item.key, item.contentType)')
      .replace("size > limit", 'size > assetLimit("tsilva/llame", key, contentType)');
    assert.ok(!worker.includes("> limit") && worker.includes("llame = true"));
  }
  assert.ok(worker.includes('job_workflow_sha === "' + pin + '"') &&
    worker.includes("next-release.yml@" + pin) && !worker.includes("viteType") &&
    worker.includes('onlyIf: new Headers({ "If-None-Match": "*" })') && worker.includes("pdf|gzip"));
  if (mode === "legacy") return worker;
  const legacy = "f1e8a12df2d794978cba945da202128d858d5f94";
  const pair = (workflow, sha) =>
    `(claims.job_workflow_sha === "${sha}" && claims.job_workflow_ref === "tsilva/.github/.github/workflows/${workflow}.yml@${sha}")`;
  const allowed = [pair("broker-next", pin)];
  if (mode === "transition") allowed.push(pair("next-release", legacy));
  const result = worker.replace(' && claims.job_workflow_sha === "' + pin + '"', "")
    .replace(/claims\.job_workflow_ref === "[^"]+"/, () => allowed.join(" || "));
  assert.ok(result.includes("workflow: " + allowed.join(" || ") + ","));
  assert.equal(result.match(/claims\.job_workflow_sha ===/g).length, allowed.length);
  return result;
}
if (import.meta.main) process.stdout.write(await renderWorker(...process.argv.slice(2)));
