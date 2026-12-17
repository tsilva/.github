import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { projectFor } from "./projects.mjs";
import { finishPublication, publishSiteAssets, waitForReceipt } from "./publish.mjs";
import { immutableCacheControl, nextAddress, publicReleaseAsset, sha256Of } from "./assets.mjs";

const env = {
  GITHUB_REPOSITORY_ID: "1194484994", GITHUB_REPOSITORY: "tsilva/scummweb",
  GITHUB_REF: "refs/heads/main", GITHUB_SHA: "a".repeat(40),
  GITHUB_WORKFLOW_REF: "tsilva/scummweb/.github/workflows/production-delivery.yml@refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_run", GITHUB_RUN_ID: "23", GITHUB_RUN_ATTEMPT: "1",
};
const project = projectFor(env);

test("only registered Production callers can select a destination", () => {
  for (const key of Object.keys(env)) assert.throws(() => projectFor({ ...env, [key]: "other" }));
  const manual = projectFor({ ...env, GITHUB_EVENT_NAME: "workflow_dispatch", PUBLISHER: "https://example.org" });
  assert.equal(manual.publisher, "https://scummweb-site-asset-publisher.eng-tiago-silva.workers.dev");
  assert.equal(manual.deploymentId, "gha-23-1");
});

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "publish-r2-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const objects = [];
  for (const body of ["catalog", "script"]) {
    const sha256 = sha256Of(body);
    const address = body === "catalog" ? { ...publicReleaseAsset("/catalog.json", sha256, project.cdn),
      contentType: "application/json" } :
      nextAddress("site-assets/next/_next/static/chunks/12345678.js", sha256, project);
    const path = join(directory, address.key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body);
    objects.push({ ...address, size: body.length, sha256, cacheControl: immutableCacheControl });
  }
  async function manifest(entries = objects) {
    const bytes = JSON.stringify({ objects: entries });
    await writeFile(join(directory, "publication.json"), bytes);
    return sha256Of(bytes);
  }
  return { directory, objects, manifest, digest: await manifest() };
}

test("validate all keys, origins, deployment IDs and bytes before requesting a token", async (t) => {
  const { directory, objects, manifest, digest } = await fixture(t);
  let calls = 0;
  const fail = () => { calls++; throw Error("unexpected network"); };
  const publish = (hash) => publishSiteAssets(directory, project, hash, fail, fail);
  await assert.rejects(publish("0".repeat(64)), /digest mismatch/);
  const [a, b] = objects;
  for (const entry of [a, { ...b, key: "../private" }, { ...b, url: "https://example.org/x" },
    { ...b, url: b.url.replace("23-1", "23-2") }, { ...b, contentType: "image/png" },
    { ...b, size: 17 * 1024 * 1024 }, { ...b, cacheControl: "private" }, { ...b, extra: true }]) {
    await assert.rejects(publish(await manifest([a, entry])));
  }
  await manifest();
  await writeFile(join(directory, b.key), "broken");
  await assert.rejects(publish(digest), /site-assets/);
  await rm(join(directory, b.key));
  await symlink(join(directory, a.key), join(directory, b.key));
  await assert.rejects(publish(digest), /Invalid release file/);
  assert.equal(calls, 0);
});

test("store manifest first, reuse verified objects, repair missing keys and fail closed on conflicts", async (t) => {
  const { directory, objects, digest } = await fixture(t);
  const stored = new Map();
  let identities = 0;
  const identity = async (_, audience) => {
    assert.equal(audience, project.publisher);
    identities++;
    return "test";
  };
  const request = async (input, { method, headers, body, redirect }) => {
    const { origin, pathname } = new URL(input);
    assert.equal(redirect, "error");
    if (origin === project.cdn) {
      assert.equal(headers.Authorization, undefined);
      assert.equal(headers.Origin, project.site);
      const entry = stored.get(pathname.slice(1));
      return new Response(entry.bytes, { headers: {
        "Access-Control-Allow-Origin": project.site, "Cache-Control": immutableCacheControl,
        "Content-Type": entry.type,
      } });
    }
    assert.equal(origin, project.publisher);
    assert.equal(headers.Authorization, "Bearer test");
    if (method === "POST") {
      assert.equal(pathname, "/verify");
      const batch = JSON.parse(body);
      return Response.json({ checked: batch.length,
        missing: batch.flatMap(({ key }, i) => stored.has(key) ? [] : [i]) });
    }
    assert.equal(method, "PUT");
    assert.equal(headers["X-Asset-SHA256"], sha256Of(body));
    assert.ok(!stored.has(pathname.slice(1)));
    stored.set(pathname.slice(1), { bytes: body, type: headers["Content-Type"] });
    return new Response(null, { status: 201 });
  };
  const run = (send = request, options) => publishSiteAssets(directory, project, digest, send, identity, options);
  await assert.rejects(run(request, { mode: "skip" }), /Unknown/);
  const first = await run();
  assert.equal(identities, 1);
  assert.equal(first.uploaded, 2);
  assert.equal(first.publicChecks, 2);
  assert.equal(first.manifestSha256, digest);
  assert.equal(stored.keys().next().value, "site-assets/" + digest + "/publication.json");
  const storage = { mode: "storage" };
  const again = await run(request, storage);
  assert.equal(again.reused, 2);
  assert.equal(again.publicChecks, 0);
  const bytes = Buffer.from(JSON.stringify({objects}));
  const finish = (receipt, send = request, confirm = assert.fail) =>
    finishPublication(bytes, receipt, digest, project, confirm, send);
  const verified = await finish(again);
  assert.equal(verified.publicChecks, objects.length);
  assert.equal(verified.mode, "full");
  for (const edit of [{manifestSha256:"wrong"},{mode:"full"},{assets:1},{uploaded:-1,reused:3}]) {
    await assert.rejects(finish({...again,...edit}));
  }
  await assert.rejects(finishPublication(bytes, again, digest, {...project,deploymentId:"gha-23-2"}, assert.fail, request));
  await assert.rejects(finish(again, async()=>new Response(null,{status:404})),/404/);
  let attested = "";
  const completed = await finish(again, async()=>new Response(null,
    {status:403,headers:{"cf-mitigated":"challenge"}}), async hash=>{attested=hash;});
  assert.equal(attested, digest);
  assert.equal(completed.challenged, objects.length);
  stored.delete(objects[1].key);
  assert.equal((await run(request, storage)).uploaded, 1);
  await assert.rejects(run(() => new Response(null, { status: 409 }), storage), /409/);
  const cdn = (response) => (url, opts) => new URL(url).origin === project.cdn ? response() : request(url, opts);
  const challenge = cdn(() => new Response(null, { status: 403, headers: { "cf-mitigated": "challenge" } }));
  await assert.rejects(run(challenge, { verifiedManifest: "0".repeat(64) }), /challenged/);
  assert.equal((await run(challenge, { verifiedManifest: digest })).challenged, 2);
  let confirmed;
  await run(challenge, { confirmChallenges: async hash => { confirmed = hash; } });
  assert.equal(confirmed, digest);
  await assert.rejects(run(cdn(() => new Response(null, { status: 404 })), { verifiedManifest: digest }), /404/);
  stored.get(objects[0].key).bytes = Buffer.from("changed");
  await assert.rejects(run(request, { verifiedManifest: digest }), /Incorrect bytes/);
});

test("asset and SSO receipts are visible before GitHub indexes successful runs", async () => {
  const repository = { full_name: "tsilva/reshoot" };
  const owner = { id: 26742 };
  const release = { ...env, GITHUB_REPOSITORY_ID: "1317499522", GITHUB_REPOSITORY: repository.full_name,
    GITHUB_WORKFLOW_REF: repository.full_name + "/.github/workflows/production-delivery.yml@refs/heads/main" };
  const registered = projectFor(release);
  const receipts = ["gallery", "protected paths"].map(label => ({
    repository, head_repository: repository, actor: owner, triggering_actor: owner,
    status: "completed", conclusion: "success", head_sha: release.GITHUB_SHA, head_branch: "main",
    event: "workflow_dispatch", path: ".github/workflows/public-asset-receipt.yml",
    display_title: "R2 23-1 " + sha256Of(label),
  }));
  for (const [index, valid] of receipts.entries()) {
    const other = receipts[1 - index];
    const digest = valid.display_title.split(" ")[2];
    let polls = 0;
    const request = async url => {
      polls++;
      const query = new URL(url).searchParams;
      assert.equal(query.get("branch"), "main");
      assert.equal(query.get("event"), "workflow_dispatch");
      // A filtered list can omit a receipt even after the job succeeded.
      if (query.has("status")) return Response.json({ workflow_runs: [other] });
      const unrelated = [
        other, { ...valid, status: "in_progress" }, { ...valid, status: "queued", conclusion: null },
        { ...valid, conclusion: "failure" }, { ...valid, conclusion: "cancelled" },
        { ...valid, head_repository: { full_name: "other/reshoot" } },
        { ...valid, head_branch: "other" }, { ...valid, event: "push" },
        { ...valid, display_title: "R2 23-2 " + digest },
      ];
      return Response.json({ workflow_runs: polls === 1 ? unrelated : [...unrelated, valid] });
    };
    await waitForReceipt(digest, registered, release, request, async () => assert.equal(polls, 1));
    assert.equal(polls, 2);
  }
});

test("a challenged job only accepts an independent receipt for its own commit, run and digest", async () => {
  const env = { GITHUB_RUN_ID: "23", GITHUB_SHA: "a".repeat(40), GH_TOKEN: "test" };
  const digest = sha256Of("expected");
  const repository = { full_name: "tsilva/scummweb" };
  const valid = { head_repository: repository, repository, head_sha: env.GITHUB_SHA, head_branch: "main",
    event: "workflow_dispatch", status: "completed", conclusion: "success", path: ".github/workflows/public-asset-receipt.yml",
    display_title: "R2 23 " + digest };
  let polls = 0;
  await waitForReceipt(digest, project, env, async () => Response.json({ workflow_runs: ++polls === 2 ? [valid] :
    [{ ...valid, head_sha: "other" }, { ...valid, conclusion: "failure" }, { ...valid, path: "other" },
      { ...valid, display_title: "R2 23 other" }, { ...valid, display_title: "R2 24 " + digest }] }),
  async delay => { assert.equal(polls, 1); assert.equal(delay, 2000); });
  assert.equal(polls, 2);
});

test("incremental publication requires positive storage evidence before any write", async (t) => {
  const { directory, digest, objects: [prior, fresh] } = await fixture(t);
  await rm(join(directory, prior.key));
  let missing = true;
  const writes = [];
  const request = async (url, { method, body }) => {
    if (method === "POST") {
      const objects = JSON.parse(body);
      assert.equal(objects[0].sha256, prior.sha256);
      return Response.json({ checked: objects.length, missing: missing ? [0, 1, 2] : [1, 2] });
    }
    writes.push(new URL(url).pathname);
    return new Response(null, { status: 201 });
  };
  const publish = incremental => publishSiteAssets(directory, project, digest, request,
    async () => "fixture", { incremental, mode: "storage" });
  await assert.rejects(publish(false), { code: "ENOENT" });
  await assert.rejects(publish(true), /complete artifact/);
  assert.deepEqual(writes, []);
  missing = false;
  const result = await publish(true);
  assert.equal(result.omitted, 1);
  assert.equal(result.uploaded, 1);
  assert.deepEqual(writes, ["/site-assets/" + digest + "/publication.json", "/" + fresh.key]);
  await writeFile(join(directory, fresh.key), "broken");
  await assert.rejects(publish(true), /Invalid release file|site-assets/);
  assert.equal(writes.length, 2);
});


test("ScummWEB bounds receipt polling even when no confirmation arrives", async () => {
  const delays = [];
  await assert.rejects(waitForReceipt(sha256Of("missing"), project, { GITHUB_RUN_ID: "23", GH_TOKEN: "test" },
    async () => Response.json({ workflow_runs: [] }), async delay => delays.push(delay)), /Missing independent/);
  assert.deepEqual(delays, [...Array(16).fill(2000), ...Array(24).fill(18667)]);
});
