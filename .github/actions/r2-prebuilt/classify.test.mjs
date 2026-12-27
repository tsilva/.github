import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
const script = readFileSync(new URL("./changes/classify.sh", import.meta.url), "utf8");
const changes = { name: "Check for documentation or test changes" };
const base = "a".repeat(40);
const skipped = "b".repeat(40);
const secondSkip = "d".repeat(40);
const head = "c".repeat(40);
const suite = { filename: "test/a.test.mjs", status: "modified" };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "scummweb-delivery-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const json = (file, value) => writeFileSync(join(root, file), JSON.stringify(value));
  json("runs", { workflow_runs: [
    { id: 2, run_attempt: 1, run_number: 2, head_sha: skipped },
    { id: 1, run_attempt: 2, run_number: 1, head_sha: base },
  ] });
  json("skip", { total_count: 1, jobs: [{ name: changes.name, conclusion: "success",
    run_id: 2, run_attempt: 1, head_sha: skipped, steps: [
      { name: "Record intentional delivery skip", conclusion: "success" },
    ] }] });
  json("release", { total_count: 1, jobs: [{ name: "publish / promote", conclusion: "success",
    run_id: 1, run_attempt: 2, head_sha: base }] });
  writeFileSync(join(root, "gh"), `#!/bin/bash
case "$2" in
  */workflows/production-delivery.yml/runs*) cat runs ;;
  */runs/50/attempts/2/jobs*) cat scan ;;
  */runs/3/attempts/1/jobs*) cat second ;;
  */runs/2/attempts/1/jobs*) cat skip ;;
  */runs/1/attempts/2/jobs*) cat release ;;
  */runs/[4-9]/attempts/1/jobs*) cat "$(echo "$2" | cut -d/ -f6)" ;;
  */compare/${base}...${head}) cat diff ;;
  */compare/*) touch compared-skip; exit 1 ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  const execute = (script, extra) => {
    const output = join(root, "output");
    writeFileSync(output, "");
    execFileSync("bash", ["-eo", "pipefail", "-c", script], { cwd: root, stdio: "pipe", env: {
      PATH: root + ":" + process.env.PATH, GITHUB_REPOSITORY: "tsilva/scummweb",
      GITHUB_EVENT_NAME: "workflow_run", GITHUB_RUN_NUMBER: "3", GITHUB_SHA: head,
      FULL_CHECK_PATTERN: "^web-shell/", EXTRA_TEST_PATTERN: "^(agent-backbone/test/[^/]+[.]test[.]js|scripts/test/[^/]+[.]test[.]mjs)$",
      RUNNER_TEMP: root, GITHUB_OUTPUT: output, ...extra,
    } });
    return Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").filter(Boolean).map(s => s.split("=")));
  };
  return {
    root, json,
    compare(files, extra) {
      json("diff", { status: "ahead", merge_base_commit: { sha: base }, files });
      return execute(script, extra);
    },
  };
}

test("only a complete test or documentation diff from the last promotion skips automatic delivery", t => {
  const { compare } = fixture(t);
  const docs = { filename: "docs/guide.md", status: "added" };
  assert.deepEqual(compare([suite, docs, { filename: "agent-backbone/test/sample.test.js", status: "removed" },
    { filename: "scripts/test/check.test.mjs", status: "added" }]), { base, skip_delivery: "true" });
  for (const file of [
    { ...suite, filename: "app/page.js" }, { ...suite, filename: "test/helpers/input.mjs" },
    { ...suite, status: "renamed", previous_filename: "lib/production.mjs" },
    { ...suite, status: "renamed" }, { ...suite, filename: "test/a.test.mjs\n" },
  ]) assert.equal(compare([suite, file]).skip_delivery, undefined);
  assert.deepEqual(compare([suite, { ...suite, filename: "package.json" }]), { base });
  assert.deepEqual(compare(Array(300).fill(suite)), {});
  assert.deepEqual(compare([suite], { GITHUB_EVENT_NAME: "workflow_dispatch" }), {});
});

test("documentation-only callers keep tests, mixed changes and manual releases", t => {
  const { compare, json } = fixture(t);
  const mode = { DOCS_ONLY: "true" };
  const doc = { filename: "docs/setup.md", status: "added" };
  json("skip", { total_count: 1, jobs: [{ name: "Check for documentation-only changes",
    conclusion: "success", run_id: 2, run_attempt: 1, head_sha: skipped,
    steps: [{ name: "Record intentional delivery skip", conclusion: "success" }] }] });
  assert.deepEqual(compare([doc], mode), { base, skip_delivery: "true" });
  for (const file of [suite, { ...suite, filename: "scripts/test/check.test.mjs" },
    { ...doc, status: "renamed", previous_filename: "lib/runtime.js" },
    { ...doc, status: "renamed" }, { ...doc, filename: "app.js" }]) {
    assert.deepEqual(compare([doc, file], mode), { base });
  }
  assert.deepEqual(compare([doc], { ...mode, GITHUB_EVENT_NAME: "workflow_dispatch" }), {});
  assert.deepEqual(compare(Array(300).fill(doc), mode), {});
  assert.deepEqual(compare([], mode), {});
  json("release", { total_count: 1, jobs: [] });
  assert.deepEqual(compare([doc], mode), {});
});

test("missing job evidence forces full publication", t => {
  const { compare, json } = fixture(t);
  json("skip", { total_count: 1, jobs: [] });
  assert.deepEqual(compare([suite]), {});
});

test("consecutive skips retain the promoted R2 index and cannot hide a delivery change", t => {
  const { compare, json } = fixture(t);
  json("runs", { workflow_runs: [
    { id: 3, run_attempt: 1, run_number: 3, head_sha: secondSkip },
    { id: 2, run_attempt: 1, run_number: 2, head_sha: skipped },
    { id: 1, run_attempt: 2, run_number: 1, head_sha: base },
  ] });
  json("second", { total_count: 1, jobs: [{ name: changes.name, conclusion: "success",
    run_id: 3, run_attempt: 1, head_sha: secondSkip, steps: [
      { name: "Record intentional delivery skip", conclusion: "success" },
    ] }] });
  const next = { GITHUB_RUN_NUMBER: "4" };
  assert.deepEqual(compare([suite], next), { base, skip_delivery: "true" });
  assert.deepEqual(compare([suite, { ...suite, filename: "app/page.js" }], next), { base, storage_only: "true" });
  assert.deepEqual(compare([suite, { ...suite, filename: ".github/staging/asset-handoff.mjs" }], next), { base });
});

test("parallel snapshot evidence must match the CI run, attempt and exact SHA", t => {
  const { compare, json } = fixture(t);
  const event = { CI_RUN: "50", CI_ATTEMPT: "2" };
  const scan = { name: "Production snapshot / Scan committed secrets", run_id: 50, run_attempt: 2,
    head_sha: head, status: "completed", conclusion: "success" };
  json("scan", { total_count: 1, jobs: [scan] });
  assert.equal(compare([suite], event).verified, "true");
  for (const batch of [{total_count: 2, jobs: [scan]}, {total_count: 2, jobs: [scan, scan]}]) {
    json("scan", batch);
    assert.equal(compare([suite], event).verified, undefined);
  }
  for (const change of [{ run_id: 49 }, { run_attempt: 1 }, { head_sha: skipped }, { conclusion: "failure" }]) {
    json("scan", { total_count: 1, jobs: [{ ...scan, ...change }] });
    assert.equal(compare([suite], event).verified, undefined);
  }
});

test("early publication without promotion cannot supply a release base", t => {
  const { compare, json } = fixture(t);
  const jobs = ["publish / handoff", "publish / upload / upload", "publish / publish-assets / publish"]
    .map(name => ({ name, conclusion: "success", run_id: 2, run_attempt: 1, head_sha: skipped }));
  json("skip", { total_count: jobs.length, jobs });
  assert.deepEqual(compare([suite]), {});
});

test("unconfigured projects default to full checks and both sides of renames count", t => {
  const { compare } = fixture(t);
  const regular = { filename: "app/page.js", status: "modified" };
  assert.deepEqual(compare([regular], { FULL_CHECK_PATTERN: "" }), { base });
  for (const previous_filename of ["web-shell/a", ".github/actions/build-prebuilt/action.yml", "next.config.js"]) {
    assert.deepEqual(compare([{ ...regular, status: "renamed", previous_filename }]), { base });
  }
});

test("only reserved read-only audits can be ignored without a delivery receipt", t => {
  const { compare, json } = fixture(t);
  const title = "Audit public HTML cache";
  const run = {id: 3, run_attempt: 1, run_number: 3, head_sha: secondSkip, display_title: title};
  const release = {id: 1, run_attempt: 2, run_number: 1, head_sha: base};
  for (const event of ["schedule", "workflow_dispatch", "workflow_run"]) {
    json("runs", {workflow_runs:[{...run,event},release]});
    const result = compare([{ ...suite, filename: "app/page.js" }], {GITHUB_RUN_NUMBER:"4"});
    assert.deepEqual(result, event === "workflow_run" ? {} : {base,storage_only:"true"});
  }
  json("runs", {workflow_runs:[{...run,event:"workflow_dispatch",display_title:"Production delivery"},release]});
  assert.deepEqual(compare([suite], {GITHUB_RUN_NUMBER:"4"}), {});
});

test("owner Riftburn dispatch can reuse a promoted index without skipping a release", t => {
  const {compare,json}=fixture(t);
  const vars={GITHUB_EVENT_NAME:"workflow_dispatch",GITHUB_REPOSITORY:"tsilva/riftburn",
    GITHUB_REPOSITORY_ID:"1499240245",GITHUB_REF:"refs/heads/main",GITHUB_RUN_ATTEMPT:"1",
    GITHUB_ACTOR_ID:"26742",GITHUB_TRIGGERING_ACTOR:"tsilva"};
  assert.deepEqual(compare([suite],vars),{base});
  for (const key of Object.keys(vars).filter(k=>k!=="GITHUB_EVENT_NAME"))
    assert.deepEqual(compare([suite],{...vars,[key]:"other"}),{});
  json("release",{total_count:1,jobs:[]});
  assert.deepEqual(compare([suite],vars),{});
});

test("a long sequence of explicit skips compares exactly once against the promotion", t => {
  const { root, compare, json } = fixture(t);
  const runs = [9, 8, 7, 6, 5, 4].map(id => ({
    id, run_number: id, run_attempt: 1, head_sha: String(id).repeat(40),
  }));
  for (const run of runs) {
    json(String(run.id), { total_count: 1, jobs: [{
      run_id: run.id, run_attempt: 1, head_sha: run.head_sha, conclusion: "success",
      name: "eligibility / Check for documentation or test changes",
      steps: [{ name: "Record intentional delivery skip", conclusion: "success" }],
    }] });
  }
  json("runs", { workflow_runs: [...runs, { id: 1, run_attempt: 2, run_number: 1, head_sha: base }] });
  const next = { GITHUB_RUN_NUMBER: "10" };
  assert.deepEqual(compare([suite], next), { base, skip_delivery: "true" });
  assert.equal(existsSync(join(root, "compared-skip")), false);
  assert.equal(compare([suite, { ...suite, filename: "src/app.ts" }], next).skip_delivery, undefined);
  json("6", { total_count: 1, jobs: [] });
  assert.deepEqual(compare([suite], next), {});
});

test("only the registered ScummBench broker and direct unit tests qualify", t => {
  const { compare, json } = fixture(t);
  const env = { GITHUB_REPOSITORY: "tsilva/scummbench", GITHUB_REPOSITORY_ID: "1453828526" };
  const file = { filename: "test/replay.test.js", status: "added" };
  assert.deepEqual(compare([file], env), {});
  assert.equal(compare([file]).skip_delivery, undefined);
  json("release", { total_count: 1, jobs: [{
    name: "Build, stage and promote the exact CI commit / promote / broker",
    run_id: 1, run_attempt: 2, head_sha: base, conclusion: "success",
  }] });
  assert.deepEqual(compare([file], env), { base, skip_delivery: "true" });
  assert.deepEqual(compare([file], { ...env, GITHUB_REPOSITORY_ID: "1" }), {});
  assert.deepEqual(compare([file], { ...env, GITHUB_EVENT_NAME: "workflow_dispatch" }), {});
  assert.deepEqual(compare([file], { ...env, DOCS_ONLY: "true" }), { base });
  for (const filename of ["test/fixtures/replay.test.js", "web/app.js", "test/sim.js", "test/replay.test.jsx"]) {
    assert.equal(compare([file, { ...file, filename }], env).skip_delivery, undefined);
    assert.equal(compare([{ ...file, status: "renamed", previous_filename: filename }], env).skip_delivery, undefined);
  }
});
