import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("publisher selects the newest complete compatible hosted runtime or falls back", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "publisher-node-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "path");
  const output = join(dir, "output");
  function run(environment = "github-hosted", major = "24") {
    writeFileSync(path, "");
    writeFileSync(output, "");
    execFileSync("bash", ["../hosted-node/runner-node.sh", major], { cwd: import.meta.dirname, env: {
      PATH: process.env.PATH, RUNNER_TOOL_CACHE: dir, RUNNER_OS: "Linux",
      RUNNER_ARCH: "X64", RUNNER_ENVIRONMENT: environment, GITHUB_PATH: path, GITHUB_OUTPUT: output,
    } });
    return [readFileSync(path, "utf8").trim(), readFileSync(output, "utf8").trim()];
  }
  function install(version, reported = version, complete = true) {
    const root = join(dir, "node", version, "x64");
    mkdirSync(join(root, "bin"), { recursive: true });
    if (complete) writeFileSync(root + ".complete", "");
    writeFileSync(join(root, "bin/node"), "#!/bin/sh\necho v" + reported + "\n", { mode: 0o700 });
    return join(root, "bin");
  }
  assert.deepEqual(run(), ["", ""]);
  install("24.1.0");
  install("24.30.0", "24.30.0", false);
  install("24.29.0", "22.0.0");
  const node26=install("26.0.0");
  assert.deepEqual(run("github-hosted","26"), [node26,"found=true"]);
  assert.deepEqual(run(), ["", ""]);
  install("24.9.0");
  const selected = install("24.22.3");
  assert.deepEqual(run(), [selected, "found=true"]);
  install("22.17.0");
  assert.deepEqual(run("github-hosted", "22"), ["", ""]);
  const node22 = install("22.18.0");
  assert.deepEqual(run("github-hosted", "22"), [node22, "found=true"]);
  assert.deepEqual(run("github-hosted", "22.18.0"), ["", ""]);
  assert.deepEqual(run("self-hosted"), ["", ""]);
});
