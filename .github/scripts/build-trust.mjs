import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { renderWorker as next } from "../actions/publish-r2-assets/next-worker.mjs";
import { renderWorker as model } from "../actions/modelviz/worker.mjs";
import { renderWorker as embedding } from "../actions/embeddingviz/worker.mjs";

const previous = "49a12c42579682db8ed2978388d6a6cb8c3405f5";
const reviewed = "e71116ed5867caa6f424a642af8f25838f486767";
const sources = new Map();
for (const site of ["demosim", "minariviz", "dedrive", "waxon", "aipit"]) {
  sources.set(site, await next(site, previous, "broker"));
}
sources.set("modelviz", await model(previous));
sources.set("embeddingviz", await embedding(previous));
const nes = name => readFile(new URL("../actions/nesvibes/" + name + ".mjs", import.meta.url), "utf8");
sources.set("nesvibes", await nes("worker"));
sources.set("monitor", (await nes("monitor")).replace("__REVIEWED_SHA__", previous));

function selectRevision(sha, fallback) {
  return sha === "e71116ed5867caa6f424a642af8f25838f486767" ? sha : fallback;
}
for (const sha of [reviewed, previous, "f".repeat(40), "", null]) {
  const pin = selectRevision(sha, previous);
  for (const ref of [reviewed, previous, "f".repeat(40)]) {
    assert.equal(sha === pin && ref === pin, sha === ref && [previous, reviewed].includes(sha));
  }
}

await mkdir("publishers");
for (const [site, original] of sources) {
  const monitor = site === "monitor";
  const variable = monitor ? "pin" : site === "nesvibes" ? "revision" : "trustedPin";
  const marker = monitor ? "const {alg,kid}=parse(header), c=parse(payload);" : "const claims = parse(payload);";
  const sha = monitor ? "c.job_workflow_sha" : "claims.job_workflow_sha";
  const literal = '"' + previous + '"';
  const embedded = variable === "trustedPin";
  let source = original;
  if (embedded) {
    assert.equal(original.split(previous).length, 3);
    source = source.replace("claims.job_workflow_sha === " + literal, "claims.job_workflow_sha === trustedPin")
      .replace("@" + previous + '"', '@" + trustedPin');
    assert(!source.includes(previous));
  }
  assert.equal(source.split(marker).length, 2);
  const statement = (embedded ? "const " : "") + variable + " = selectRevision(" + sha + ", " +
    (embedded ? literal : variable) + ");";
  source = selectRevision.toString() + "\n" + source.replace(marker, marker + "\n" + (monitor ? "  " : "    ") + statement);
  assert(source.includes(reviewed) && source.includes("job_workflow_ref") && source.includes("job_workflow_sha"));
  assert(source.includes(monitor ? "c.job_workflow_sha!==pin" : "claims.job_workflow_sha === " + variable));
  assert(source.includes(monitor ? '@"+pin' : '@" + ' + variable));
  await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  await writeFile("publishers/" + site + ".mjs", source);
  await writeFile("publishers/" + site + ".base.mjs", original);
}
