import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { packageNext } from "./package.mjs";
import { externalizeNext } from "./externalize-next.mjs";
import { sha256Of } from "../publish-r2-assets/assets.mjs";

const project = { cdn: "https://games.scummweb.tsilva.eu", allowNext: true, deploymentId: "gha-42-1", entry: "scummweb-index.html" };
const origin = "https://games.scummweb.tsilva.eu/site-assets/next/_next/static/";
const font = "media/0123456789abcdef-s.1234abcd.woff2";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "scummweb-next-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const base = join(root, "static/_next/static");
  for (const dir of ["chunks", "media"]) await mkdir(join(base, dir), { recursive: true });
  const html = join(root, "static/scummweb-index.html");
  await writeFile(join(root, "config.json"), JSON.stringify({ deploymentId: "gha-42-1" }));
  await writeFile(html, '<script src="' + origin + 'chunks/12341234.js?dpl=gha-42-1"></script>' +
    '<link href="' + origin + 'chunks/abcdefgh.css?dpl=gha-42-1">');
  await writeFile(join(base, "chunks/12341234.js"), "example()");
  await writeFile(join(base, "chunks/abcdefgh.css"), "url(../" + font + "?dpl=gha-42-1)");
  await writeFile(join(base, font), "font");
  return { root, base, html };
}

test("Next packaging retains exact scripts and addresses fonts by content", async (t) => {
  const { root, base } = await fixture(t);
  await writeFile(join(base, "not-found.txt"), "Not Found");
  const files = await externalizeNext(root, root, project);
  assert.equal(files.length, 3);
  assert.equal(await readFile(join(base, "not-found.txt"), "utf8"), "Not Found");
  const byType = (type) => files.find((f) => f.contentType === type);
  const url = origin + font + "?v=" + sha256Of("font");
  assert.equal(byType("font/woff2").url, url);
  const css = byType("text/css");
  const rule = await readFile(join(root, css.key), "utf8");
  assert.equal(new URL(rule.slice(4, -1), css.url).href, url);
  assert.equal(byType("text/javascript").sha256, sha256Of("example()"));
  await assert.rejects(readFile(join(base, font)), { code: "ENOENT" });
});

test("unknown files, missing fonts or local URLs stop packaging before removal", async (t) => {
  for (const failure of ["map", "missing", "local"]) {
    const { root, base, html } = await fixture(t);
    if (failure === "map") await writeFile(join(base, "chunks/12341234.js.map"), "private");
    if (failure === "missing") await rm(join(base, font));
    if (failure === "local") await writeFile(html, '<script src="/_next/static/chunks/12341234.js">');
    await assert.rejects(externalizeNext(root, root, project), /Unexpected|Unpublished/);
    assert.equal(await readFile(join(base, "chunks/12341234.js"), "utf8"), "example()");
  }
});

test("the complete manifest keeps application assets before extracted Next files", async t => {
  const { root } = await fixture(t);
  const env = {
    GITHUB_REPOSITORY_ID: "1194484994", GITHUB_REPOSITORY: "tsilva/scummweb",
    GITHUB_SHA: "a".repeat(40), GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_run",
    GITHUB_WORKFLOW_REF: "tsilva/scummweb/.github/workflows/production-delivery.yml@refs/heads/main",
    GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "1",
  };
  const manifest = join(root, "publication.json");
  await assert.rejects(packageNext(root, root, env), /Missing base/);
  const original = { key: "site-assets/fixture" };
  await writeFile(manifest, JSON.stringify({ objects: [original] }));
  await assert.rejects(packageNext(root, root, { ...env, GITHUB_RUN_ATTEMPT: "2" }), /Wrong build attempt/);
  await packageNext(root, root, env);
  const { objects } = JSON.parse(await readFile(manifest));
  assert.equal(objects.length, 4);
  assert.deepEqual(objects[0], original);
  assert.equal(objects[1].contentType, "font/woff2");
});

test("Reshoot checks the signed-out artifact without requiring a static root", async t => {
  const {root, html} = await fixture(t);
  const target = join(root, "static/public-home.html.html");
  const source = await readFile(html, "utf8");
  const policy = {...project, repository:"tsilva/reshoot", entry:"public-home.html"};
  await writeFile(target, '<html data-dpl-id="gha-41-1">' + source);
  await assert.rejects(externalizeNext(root, join(root, "wrong"), policy), /staged release/);
  await writeFile(target, '<html data-dpl-id="gha-42-1">' + source);
  assert.equal((await externalizeNext(root, join(root, "ok"), policy)).length, 3);
});
