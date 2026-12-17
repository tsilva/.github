import assert from "node:assert/strict";
import { mkdir, readFile, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { sampleType } from "../publish-r2-assets/reshoot.mjs";
import { assetLimit, immutableCacheControl, publicReleaseAsset, sha256Of } from "../publish-r2-assets/assets.mjs";

// Keep workers and dynamically resolved support files same-origin. Older deep
// links get a temporary redirect, never an immutable response under a stable key.
export async function externalizePublic(output, directory, project) {
  const root = await realpath(join(output, "static"));
  const path = join(output, "config.json");
  const config = JSON.parse(await readFile(path));
  assert.equal(config.deploymentId, project.deploymentId);
  let files, contentType;
  const reshoot = project.repository === "tsilva/reshoot";
  if (project.repository === "tsilva/curriculum-vitae") {
    const dir = join(root, "showcase");
    assert.equal(await realpath(dir),dir);
    const entries = await readdir(dir,{withFileTypes:true});
    assert(entries.length && entries.every(e=>e.isFile() && /^[a-z0-9-]+[.](mp4|webp)$/.test(e.name)),
      "Unexpected showcase media");
    files = entries.map(e=>"showcase/"+e.name).sort();
    assert(files.some(file=>file.endsWith(".mp4")) && files.some(file=>file.endsWith(".webp")));
  } else if (reshoot) {
    // Restrict extraction to bundled public examples. Never read a storage endpoint.
    files = [];
    async function collect(folder) {
      const dir = join(root, folder);
      assert.equal(await realpath(dir), dir);
      for (const item of await readdir(dir, {withFileTypes: true})) {
        // The source photography outside these trees remains protected.
        if (folder === "assets/samples" && !["display", "example-uploads", "responsive"].includes(item.name)) continue;
        const name = folder + "/" + item.name;
        if (item.isDirectory() && /^[a-z0-9-]+$/.test(item.name)) await collect(name);
        else {
          assert(item.isFile() && sampleType(name),
            "Unexpected Reshoot public file");
          files.push(name);
        }
      }
    }
    await collect("assets/samples");
    files.sort();
    for (const folder of ["display", "example-uploads", "responsive"]) {
      assert(files.some(file => file.startsWith("assets/samples/" + folder + "/")), "Incomplete Reshoot samples");
    }
  } else if (project.repository === "tsilva/modelarchviz") {
    files = (await readdir(join(root, "papers"))).filter(n => /^[a-z0-9-]+\.pdf$/.test(n)).sort()
      .map(n => "papers/" + n);
    assert.ok(files.length, "No public papers");
    contentType = "application/pdf";
  } else if (project.repository === "tsilva/llame") {
    files = ["llame-inference/worker.js", ...["", ".asyncify"].flatMap(variant =>
      ["wasm", "mjs"].map(ext => "onnxruntime/ort-wasm-simd-threaded" + variant + "." + ext))];
  } else {
    assert.equal(project.repository, "tsilva/aigrounds");
    files = ["ocr-line-detection/vendor/ort-wasm-simd-threaded.wasm"];
    contentType = "application/wasm";
  }
  const plan = [];
  for (const file of files) {
    const source = join(root, file);
    assert.equal(await realpath(source), source);
    const bytes = await readFile(source);
    if (project.repository === "tsilva/llame") {
      contentType = file.endsWith(".wasm") ? "application/wasm" : "text/javascript";
    }
    if (project.repository === "tsilva/curriculum-vitae") {
      contentType = file.endsWith(".mp4") ? "video/mp4" : "image/webp";
    }
    if (reshoot) contentType = sampleType(file);
    const sha256 = sha256Of(bytes);
    const address = publicReleaseAsset("/" + file, sha256, project.cdn);
    assert.ok(bytes.length > 0 && bytes.length <= assetLimit(project.repository, address.key, contentType));
    const target = join(directory, address.key);
    await mkdir(dirname(target), {recursive: true});
    await writeFile(target, bytes, {flag: "wx"});
    plan.push({...address, sha256, contentType, size: bytes.length, cacheControl: immutableCacheControl});
    config.routes.unshift({src: "^/" + file.replaceAll(".", "\\.") + "$", status: 307,
      headers: {Location: address.url, "Cache-Control": "no-store"}});
    if (config.overrides) delete config.overrides[file];
    await unlink(source);
  }
  await writeFile(path, JSON.stringify(config) + "\n");
  console.log("Public files moved to R2", plan.length, plan.reduce((n, o) => n + o.size, 0), "bytes");
  return plan;
}
