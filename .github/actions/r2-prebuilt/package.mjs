import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { projectFor } from "../publish-r2-assets/projects.mjs";
import { staticPages } from "./static-pages.mjs";
import { externalizeNext } from "./externalize-next.mjs";

import { checkProtectedBuild } from "./protected/build.mjs";
import { externalizePublic } from "./public-files.mjs";

export async function checkInference(directory, objects) {
  const worker = objects.find(asset => asset.key.endsWith("/llame-inference/worker.js"));
  assert.ok(worker, "Missing LLAME inference module");
  const source = await readFile(join(directory, worker.key), "utf8");
  for (const ext of ["mjs", "wasm"]) {
    const runtime = objects.find(asset => asset.key.endsWith("/onnxruntime/ort-wasm-simd-threaded.asyncify." + ext));
    assert.ok(runtime && source.includes(runtime.url), "Unpinned ONNX dependency: " + ext);
  }
  for (const asset of objects) {
    if (asset.key.startsWith("site-assets/next/") && asset.key.endsWith(".js") &&
        (await readFile(join(directory, asset.key), "utf8")).includes(worker.url)) return;
  }
  throw Error("The application does not reference the published inference module");
}

export async function packageNext(output, directory, env) {
  const project = projectFor(env);
  const registry = JSON.parse(await readFile(new URL("projects.json", import.meta.url)));
  const policy = registry[env.GITHUB_REPOSITORY_ID];
  assert.equal(policy.repository, project.repository);
  const path = join(directory, "publication.json");
  const plan = await readFile(path, "utf8").then(JSON.parse, error => {
    if (error.code !== "ENOENT") throw error;
    return { objects: [] };
  });
  assert.ok(Array.isArray(plan.objects) && (plan.objects.length || !policy.runtime), "Missing base manifest");
  await mkdir(directory, { recursive: true });
  const protectedSite = project.repository === "tsilva/reshoot";
  staticPages(policy.project, output);
  const next = await externalizeNext(output, directory, { ...project, entry: policy.entry });
  if (["reshoot", "aigrounds", "modelarchviz", "llame", "curriculum-vitae"].includes(policy.project)) {
    assert.equal(plan.objects.length, 0);
    plan.objects.push(...await externalizePublic(output, directory, project));
  }
  plan.objects.push(...next);
  if (protectedSite) await checkProtectedBuild(output, project, plan.objects, env.GITHUB_OUTPUT);
  if (policy.project === "llame") await checkInference(directory, plan.objects);
  assert.equal(new Set(plan.objects.map(file => file.key)).size, plan.objects.length, "Duplicate file");
  await writeFile(path, JSON.stringify(plan, null, 2) + "\n");
  console.log("Published Next asset plan", next.length, "files", next.reduce((n, file) => n + file.size, 0), "bytes");
}

if (import.meta.main) await packageNext(".vercel/output", process.argv[2], process.env);
