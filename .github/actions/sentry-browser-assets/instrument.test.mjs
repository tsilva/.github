import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { prepareBrowserAssets, resolveSources, verifyProjectSettings } from "./instrument.mjs";

test("adds monitoring to the entry and produces maps without publishing or rewriting inputs", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "sentry-browser-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scratch = path.join(root, "output");
  await mkdir(path.join(root, "web"));
  const source = 'import "./helper.js?v=11";\nwindow.started = true;\n';
  await writeFile(path.join(root, "web/app.js"), source);
  await writeFile(path.join(root, "web/helper.js"), "export const message = 'hello';\n");

  await prepareBrowserAssets({
    root, scratch, sources: ["web/app.js", "web/helper.js"],
    dsn: "https://deadbeef@o1.ingest.de.sentry.io/123", release: "a".repeat(40),
    project: "example",
  });

  const transformed = await readFile(path.join(scratch, "web/app.js"), "utf8");
  assert.match(transformed, /ingest\.de\.sentry\.io/);
  assert.match(transformed, /import "\.\/helper\.js\?v=11"/);
  assert.doesNotMatch(await readFile(path.join(scratch, "web/helper.js"), "utf8"), /sentry\.io/);
  assert.deepEqual(JSON.parse(await readFile(path.join(scratch, "web/app.js.map"), "utf8")).sourcesContent, [source]);
  assert.equal(await readFile(path.join(root, "web/app.js"), "utf8"), source);

  const cli = fileURLToPath(new URL("./node_modules/.bin/sentry-cli", import.meta.url));
  execFileSync(cli, ["sourcemaps", "inject", scratch], { env: { PATH: process.env.PATH, HOME: root } });
  const mapped = JSON.parse(await readFile(path.join(scratch, "web/app.js.map"), "utf8"));
  const instrumented = await readFile(path.join(scratch, "web/app.js"), "utf8");
  assert.match(mapped.debug_id, /^[0-9a-f-]{36}$/);
  assert.ok(instrumented.includes(mapped.debug_id));
});

test("rejects traversal, duplicate inputs, symlinks, and non-Sentry destinations", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "sentry-browser-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(devNull, path.join(root, "link.js"));
  await assert.rejects(resolveSources(root, ["../other.js"]), /relative/);
  await assert.rejects(resolveSources(root, ["example.js", "example.js"]), /distinct/);
  await assert.rejects(resolveSources(root, ["link.js"]), /symlinks/);
  assert.throws(() => verifyProjectSettings("https://a@not-sentry.example/1", "a".repeat(40), "example"), /DSN/);
});
