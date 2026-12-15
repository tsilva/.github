import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const policy = JSON.parse(readFileSync(new URL("./projects.json", import.meta.url)))["1194484994"];
const runtime = "b".repeat(64), assets = "c".repeat(64), sha = "a".repeat(40);
const env = {
  GITHUB_REPOSITORY: policy.repository, GITHUB_REPOSITORY_ID: "1194484994", GITHUB_REF: "refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_run", GITHUB_SHA: sha, GITHUB_RUN_ID: "421", GITHUB_RUN_ATTEMPT: "2",
  GITHUB_WORKFLOW_REF: policy.repository + "/.github/workflows/production-delivery.yml@refs/heads/main",
  PROMOTE: "true", VERCEL_TOKEN: "fixture", DEPLOYMENT_ID: "dpl_examplerelease",
  DEPLOYMENT_URL: "https://scummweb-test-tsilvas-projects.vercel.app",
  PUBLIC_MANIFEST: assets, RUNTIME_MANIFEST: runtime,
};
const staged = {
  id: env.DEPLOYMENT_ID, url: new URL(env.DEPLOYMENT_URL).host, alias: [], target: "production",
  readyState: "READY", prebuilt: true, projectId: policy.projectId,
  meta: { prebuiltCommit: sha, prebuiltRun: "421", prebuiltRunAttempt: "2", prebuiltAttempt: "2",
    scummwebBuildCommit: sha, scummwebBuildRun: "421", scummwebRuntimeManifest: runtime,
    scummwebPublicManifest: assets },
};
test("verification accepts only the registered main attempt, unaliased metadata and exact function constraints", t => {
  const cwd = mkdtempSync(join(tmpdir(), "verify-r2-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  writeFileSync(join(cwd, "curl"), '#!/bin/bash\ncat >/dev/null\ncase "$*" in *"/files?"*) cat files ;; *) cat deployment ;; esac\n', { mode: 0o700 });
  const check = (extra = {}, fields = {}, functions = policy.required) => {
    writeFileSync(join(cwd, "deployment"), JSON.stringify({ ...staged, ...fields }));
    writeFileSync(join(cwd, "files"), JSON.stringify([{ name: "out", children:
      functions.map(path => ({ name: path.slice(4), type: "lambda" })) }]));
    execFileSync("bash", [join(import.meta.dirname, "verify/verify.sh")], {
      env: { PATH: cwd + ":" + process.env.PATH, ...env, ...extra }, cwd, stdio: "pipe",
    });
  };
  check();
  for (const extra of [{ GITHUB_REPOSITORY_ID: "1" }, { GITHUB_REPOSITORY: "tsilva/other" },
    { GITHUB_RUN_ATTEMPT: "3" }, { PUBLIC_MANIFEST: runtime }, { RUNTIME_MANIFEST: "" },
    { GITHUB_WORKFLOW_REF: "other.yml" }, { GITHUB_REF: "refs/heads/topic" }]) assert.throws(() => check(extra));
  for (const change of [{ alias: ["live"] }, { prebuilt: false }, { projectId: "other" },
    { readyState: "ERROR" }, { checksConclusion: "failed" }]) assert.throws(() => check({}, change));
  assert.throws(() => check({}, {}, []));
  for (const name of ["out/index", "out/compatibility.rsc", "out/beneath-a-steel-sky/page", "out/[gameSlug]/play"]) {
    assert.throws(() => check({}, {}, [...policy.required, name]));
  }
});
