import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publicReleaseAsset, sha256Of } from "../publish-r2-assets/assets.mjs";
import { renderWorker } from "../publish-r2-assets/next-worker.mjs";
import { projectFor } from "../publish-r2-assets/projects.mjs";
import { externalizePublic } from "./public-files.mjs";

for (const [site, id, file] of [
  ["curriculum-vitae", "751968666", "showcase/demo.mp4"],
  ["reshoot", "1317499522", "assets/samples/display/linen-doll/front-384.avif"],
  ["aigrounds", "1176162073", "ocr-line-detection/vendor/ort-wasm-simd-threaded.wasm"],
  ["modelarchviz", "1253290016", "papers/test.pdf"],
]) {
  const env = {
    GITHUB_REPOSITORY_ID: id, GITHUB_REPOSITORY: "tsilva/" + site,
    GITHUB_SHA: "a".repeat(40), GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_run",
    GITHUB_WORKFLOW_REF: "tsilva/" + site + "/.github/workflows/production-delivery.yml@refs/heads/main",
    GITHUB_RUN_ID: "42", GITHUB_RUN_ATTEMPT: "1",
  };
  const project = projectFor(env);
  test(site + " binds worker to one repository, pin and CDN", async () => {
    assert.equal(project.cdn, site === "curriculum-vitae" ? "https://curriculum-vitae-r2.tsilva.eu" : "https://assets-" + site + ".tsilva.eu");
    assert.throws(() => projectFor({...env, GITHUB_REPOSITORY_ID: "1194484994"}));
    await assert.rejects(renderWorker(site, "main"));
    const pin = "f".repeat(40);
    const code = await renderWorker(site, pin);
    assert.ok(code.includes(id) && code.includes(project.publisher) && code.includes("next-release.yml@" + pin));
    assert.ok(!code.includes("yomiru") && !code.includes("bucket.delete"));
    const worker = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
    const key = "site-assets/next/_next/static/chunks/12345678.js";
    if (site === "reshoot") {
      const { validateAddress } = await import("../publish-r2-assets/publish.mjs");
      const sha256 = sha256Of("a");
      const asset = { ...publicReleaseAsset("/" + file, sha256, project.cdn), sha256,
        size:1, cacheControl:"public, max-age=31536000, immutable", contentType:"image/avif" };
      validateAddress(asset, project);
      assert.throws(() => validateAddress({...asset, key, contentType:"text/javascript"}, project));
      const put = (path, type) => worker.serve(new Request(project.publisher + "/" + path, {
        method:"PUT", headers:{"Content-Length":"1","Content-Type":type, Authorization:"Bearer example"},body:"a",
      }), {}, async () => true);
      assert.equal((await put(key, "text/javascript")).status, 404);
      const base = "site-assets/" + sha256Of("a") + "/";
      for (const other of ["assets/sample-doll.png", "assets/samples/private/front.webp",
        "assets/samples/display/linen-doll/front.js", "assets/samples/example-uploads/customer.jpg"]) {
        assert.equal((await put(base + other, "image/webp")).status, 400);
      }
      assert.equal((await put(base + file, "text/javascript")).status, 400);
      assert.equal(worker.sampleType(file), "image/avif");
      assert.equal(worker.sampleType("assets/samples/display/linen-doll/front-three-quarter.webp"), "image/webp");
      return;
    }
    assert.equal(worker.nextType(key), "text/javascript");
    assert.equal(worker.nextType(key + ".map"), null);
    assert.equal(worker.nextType("site-assets/next/_next/static/media/237858b39a32779d-s.p.2cyn07wtgehh0.woff2"), "font/woff2");
    const request = new Request(project.publisher + "/" + key, {method: "PUT"});
    assert.equal((await worker.serve(request, {})).status, 401);
  });
  test(site + " preserves existing paths and changes the token when bytes change", async t => {
    const dir = await mkdtemp(join(tmpdir(), "fleet-assets-"));
    t.after(() => rm(dir, {recursive:true, force:true}));
    const path = join(dir, "static", file);
    await mkdir(join(path, ".."), {recursive:true});
    const config = join(dir, "config.json");
    for (const body of ["first", "second"]) {
      await writeFile(config, JSON.stringify({deploymentId:project.deploymentId, routes:[]}));
      await writeFile(path, body);
      if (site === "curriculum-vitae") {
        await assert.rejects(externalizePublic(dir,dir,project));
        await writeFile(path.replace(".mp4",".webp"), body+" poster");
      }
      if (site === "reshoot") {
        await assert.rejects(externalizePublic(dir, dir, project), /Incomplete Reshoot samples/);
        for (const sample of ["example-uploads/linen-doll.jpg", "responsive/display/linen-doll/front/480.webp"]) {
          const target = join(dir, "static/assets/samples", sample);
          await mkdir(join(target, ".."), {recursive:true});
          await writeFile(target, body);
        }
      }
      const [asset] = await externalizePublic(dir, dir, project);
      if (site === "reshoot") assert.equal(asset.contentType,"image/avif");
      if (site === "curriculum-vitae") assert.equal(asset.contentType,"video/mp4");
      const address = publicReleaseAsset("/" + file, sha256Of(body), project.cdn);
      assert.equal(asset.url, address.url);
      assert.equal(await readFile(join(dir, address.key), "utf8"), body);
      assert.equal(JSON.parse(await readFile(config)).routes.at(-1).headers.Location, address.url);
      await assert.rejects(readFile(path), {code:"ENOENT"});
    }
    await symlink(config, path);
    await assert.rejects(externalizePublic(dir, dir, project));
  });
}
test("CV refresh has fixed scope and requires promotion before the isolated purge", async () => {
  const source = await readFile(new URL("../../workflows/refresh-cv.yml", import.meta.url), "utf8");
  assert.match(source, /Production \/ publish \/ promote/);
  assert.match(source, /purge:\n    needs: evidence/);
  assert.match(source, /const files = \["https:\/\/www\.tsilva\.eu\/"\];/);
  assert.doesNotMatch(source, /purge_everything|actions\/checkout|inputs\./);
});

test("Next homepage refresh is opt-in and limited to the promoted site's URL", async () => {
  const read = name => readFile(new URL("../../workflows/" + name + ".yml", import.meta.url), "utf8");
  const release = await read("next-release");
  assert.match(release, /purge-homepage:[^]+?default: false/);
  assert.match(release, /refresh-pages:\n    needs: promote\n    if: inputs.promote && inputs.purge-homepage .*needs.promote.result == 'success'/);
  assert.ok(release.includes("NEXT_ORIGIN_ONLY: ${{ !inputs.purge-homepage }}"));
  const source = await read("refresh-next");
  assert.match(source, /\.name == "publish \/ promote" and\s+\.head_sha == \$sha and \.run_id == \$run and \.run_attempt == \$attempt and\s+\.conclusion == "success"/);
  assert.match(source, /purge:\n    needs: evidence/);
  assert.doesNotMatch(source, /purge_everything|actions\/checkout|inputs\.|\buses:/);
  assert.ok(source.includes('job_workflow_ref: "tsilva/.github/.github/workflows/refresh-next.yml@" + claims.job_workflow_sha'));
  const selection = source.slice(source.indexOf("const site ="), source.indexOf("let step ="));
  const resolve = new Function("env", selection + "\nreturn files");
  for (const [site, id] of [["aigrounds", "1176162073"], ["modelarchviz", "1253290016"]]) {
    const env = { GITHUB_REPOSITORY: "tsilva/" + site, GITHUB_REPOSITORY_ID: id };
    assert.deepEqual(resolve(env), ["https://" + site + ".tsilva.eu/"]);
    assert.throws(() => resolve({...env, GITHUB_REPOSITORY_ID: "751968666"}));
    assert.throws(() => resolve({...env, GITHUB_REPOSITORY: "tsilva/other"}));
  }
});
