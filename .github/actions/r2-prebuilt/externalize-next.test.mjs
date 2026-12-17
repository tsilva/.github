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

test("Reshoot checks the signed-out artifact without moving dependencies", async t => {
  const {checkProtectedBuild} = await import("./protected/build.mjs");
  const {root, html, base} = await fixture(t);
  const target = join(root, "static/public-home.html.html");
  const sample = "https://assets-reshoot.tsilva.eu/site-assets/example";
  const source = (await readFile(html, "utf8")).replaceAll(origin, "/_next/static/") +
    '<link href="/_next/static/' + font + '?dpl=gha-42-1"><img src="' + sample + '">';
  const policy = {...project, repository:"tsilva/reshoot", entry:"public-home.html"};
  const check = () => checkProtectedBuild(root, policy, [{url:sample}]);
  await assert.rejects(externalizeNext(root, root, policy), /Protected Next/);
  await writeFile(target, '<html data-dpl-id="gha-41-1">' + source);
  await assert.rejects(check(), /staged release/);
  const verified = '<html data-dpl-id="gha-42-1">' + source;
  await writeFile(target, verified.replace("/_next", "https://example.com/_next"));
  await assert.rejects(check(), /same-origin/);
  await writeFile(target, verified);
  await assert.rejects(checkProtectedBuild(root, policy, []), /sample reference/);
  assert.equal((await check()).js, "/_next/static/chunks/12341234.js?dpl=gha-42-1");
  assert.equal(await readFile(join(base,font),"utf8"), "font");
});

test("anonymous release probes require genuine, uncached SSO on each route", async () => {
  const {checkProtection} = await import("./protected/check.mjs");
  const paths = Object.fromEntries(["js","css","woff2"].map(t=>[t,"/_next/static/chunks/12345678."+t+"?dpl=gha-42-1"]));
  const check = (status, cache, origin) => checkProtection(paths, "gha-42-1", async (url, opts) => {
    assert.equal(opts.redirect, "manual");
    return new Response(null, {status, headers:{"cache-control":"no-store", "cf-cache-status":cache,
      location:origin + "/sso-api?url=" + encodeURIComponent(url)}});
  });
  await check(302, "DYNAMIC", "https://vercel.com");
  for (const status of [200,403,500]) await assert.rejects(check(status,"DYNAMIC","https://vercel.com"));
  await assert.rejects(check(302, "HIT", "https://vercel.com"));
  await assert.rejects(check(302, "DYNAMIC", "https://example.com"));
  await assert.rejects(checkProtection(paths, "gha-42-2"), /Invalid protected dependency/);
});

test("Vercel can consume only the validated deployment parameter on the SSO return URL", async () => {
  const {checkProtection} = await import("./protected/check.mjs");
  const paths = Object.fromEntries(["js","css","woff2"].map(t=>[t,"/_next/static/chunks/12345678."+t+"?dpl=gha-42-1"]));
  const seen = new Set();
  const check = (suffix = "", extra = "", policy = "no-store, max-age=0") =>
    checkProtection(paths, "gha-42-1", async url => {
      seen.add(url);
      const target = url.split("?")[0] + (url.includes("?") ? suffix : "");
      return new Response(null, {status:302, headers:{"cache-control":policy,
        "cf-cache-status":"BYPASS", location:"https://vercel.com/sso-api?url=" +
          encodeURIComponent(target) + "&nonce=example" + extra}});
    });
  assert.equal(await check(), true);
  for (const host of ["https://reshoot.tsilva.eu","https://reshoot-tsilvas-projects.vercel.app"]) {
    for (const route of ["/","/public-home.html",...Object.values(paths)]) assert(seen.has(host+route));
  }
  for (const suffix of ["?dpl=gha-41-1", "?v=1", "?dpl=gha-42-1&x=1", "/other", "#fragment"]) {
    await assert.rejects(check(suffix), /uncached Vercel SSO/);
  }
  await assert.rejects(check("", "&url=other"), /uncached Vercel SSO/);
  await assert.rejects(check("", "", "public"), /uncached Vercel SSO/);
});

test("only an identified Cloudflare challenge can request a separate owner check", async () => {
  const {checkProtection} = await import("./protected/check.mjs");
  const paths = Object.fromEntries(["js","css","woff2"].map(t=>[t,"/_next/static/chunks/12345678."+t+"?dpl=gha-42-1"]));
  const canonical = "https://reshoot.tsilva.eu";
  const alias = "https://reshoot-tsilvas-projects.vercel.app";
  const challenge = {"cf-ray":"example","cf-mitigated":"challenge"};
  const seen = new Set();
  const check = (origin, status, headers, hosted = true) => checkProtection(paths, "gha-42-1", async url => {
    seen.add(url);
    if (url === origin + paths.js) return new Response(null, {status, headers});
    return new Response(null, {status:302, headers:{"cache-control":"no-store",
      location:"https://vercel.com/sso-api?url=" + encodeURIComponent(url)}});
  }, hosted);
  assert.equal(await check(canonical, 403, challenge), false);
  assert.equal(seen.size, 10);
  await assert.rejects(check(alias, 403, challenge));
  await assert.rejects(check(canonical, 403, challenge, false));
  await assert.rejects(check(canonical, 403, {}));
  await assert.rejects(check(canonical, 403, {...challenge, "cf-cache-status":"HIT"}));
  await assert.rejects(check(canonical, 200, challenge));
  await assert.rejects(check(canonical, 200, {"cf-cache-status":"MISS"}));
});

test("SSO evidence is unique and bound to the exact repo, run, attempt and SHA", async () => {
  const {challenge} = await import("./protected/confirm.mjs");
  const run = {id:42,run_attempt:3,head_sha:"a".repeat(40),repository:{id:1317499522}};
  const ref = {id:42,head_sha:run.head_sha,head_branch:"main",repository_id:1317499522,head_repository_id:1317499522};
  const digest = "d".repeat(64);
  const a = {id:6,expired:false,size_in_bytes:100,digest:"sha256:"+digest,name:"sso-v1-42-3-"+digest,workflow_run:ref};
  const read = (...artifacts) => challenge({artifacts,total_count:artifacts.length},run);
  assert.equal(read(a).digest, digest);
  assert.equal(read({...a,name:"sso-v1-42-2-"+digest}), undefined);
  assert.throws(()=>read(a,a));
  assert.throws(()=>read({...a,expired:true}));
  assert.throws(()=>read({...a,workflow_run:{...ref,head_sha:"b".repeat(40)}}));
  assert.throws(()=>read({...a,workflow_run:{...ref,head_repository_id:8}}));
});
