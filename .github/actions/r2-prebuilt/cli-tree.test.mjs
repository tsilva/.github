import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { treeDigest } from "./cli-tree.mjs";

test("the verified CLI locks registry dependencies and the reviewed version", () => {
  const {packages} = JSON.parse(readFileSync(new URL("./cli/package-lock.json", import.meta.url)));
  assert.equal(packages["node_modules/vercel"].version, "65.4.0");
  assert.equal(packages[""].dependencies.vercel, "65.4.0");
  for (const [key, pkg] of Object.entries(packages)) {
    if (!key) continue;
    assert.equal(new URL(pkg.resolved).origin, "https://registry.npmjs.org");
    assert.match(pkg.integrity, /^sha512-[A-Za-z0-9+/]+=*$/);
  }
});

test("never trust changed bytes, executable bits or redirected binaries", t => {
  const dir = mkdtempSync(join(tmpdir(),"staging-tree-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const bin = join(dir, "bin");
  const file = join(dir, "cli");
  writeFileSync(file, "expected", {mode:0o755});
  symlinkSync("cli", bin);
  const digest = treeDigest(dir);
  writeFileSync(file,"changed");
  assert.notEqual(treeDigest(dir),digest);
  writeFileSync(file,"expected");
  chmodSync(file,0o644);
  assert.notEqual(treeDigest(dir),digest);
  chmodSync(file,0o755);
  assert.equal(treeDigest(dir),digest);
  unlinkSync(bin);
  symlinkSync("../other",bin);
  assert.notEqual(treeDigest(dir),digest);
});
