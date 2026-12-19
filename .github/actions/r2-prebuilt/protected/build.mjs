import assert from "node:assert/strict";
import { appendFile, readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";

export async function checkProtectedBuild(output, project, objects, githubOutput) {
  assert.equal(project.repository, "tsilva/reshoot");
  const root = await realpath(output);
  let html;
  for (const candidate of ["static/public-home.html.html", "static/public-home.html",
    "functions/public-home.html.prerender-fallback.html"]) {
    try {
      html = await readFile(join(root, candidate), "utf8");
      break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  assert(html, "Missing signed-out build");
  assert.equal(html.match(/<html\b[^>]*\bdata-dpl-id="([^"]+)"/i)?.[1], project.deploymentId,
    "Signed-out artifact does not match the staged release");
  const links = new Set(objects.map(asset => asset.url));
  const samples = new Set((html.match(/https:\/\/assets-reshoot\.tsilva\.eu[^\s",\\]+/g) ?? []).filter(url=>!url.startsWith(project.cdn+"/site-assets/next/") && url!==project.cdn));
  assert(samples.size > 0 && [...samples].every(link => links.has(link)), "Unexpected public sample reference");
  const probes = {};
  for (const [, url] of html.matchAll(/(?:href|src)="([^"]*\/_next\/static\/[^"]+)"/g)) {
    if (project.publicBundles) {
      const prefix = project.cdn+"/site-assets/next";
      assert(url.startsWith(prefix+"/_next/static/"),"Unexpected public origin");
      const [path,query] = url.slice(prefix.length).split("?");
      assert.equal(query,"dpl="+project.deploymentId);
      const type = path.split(".").at(-1);
      const key = "site-assets/next"+path;
      assert(objects.some(item=>item.key===key && (item.url===url || type==="woff2")), "Unpublished dependency");
      probes[type] ??= url.slice(prefix.length);
      continue;
    }
    const match = /^(\/_next\/static\/(?:chunks|media)\/[\w.-]+\.(js|css|woff2))\?dpl=(gha-\d+-\d+)$/.exec(url);
    assert(match && match[3] === project.deploymentId, "Expected same-origin, release-bound dependencies");
    const file = join(root, "static", match[1]);
    assert.equal(await realpath(file), file);
    const info = await stat(file);
    assert(info.isFile() && info.size > 0, "Missing protected dependency");
    probes[match[2]] ??= url;
  }
  assert(probes.js && probes.css && probes.woff2, "Incomplete protected application");
  if (githubOutput) await appendFile(githubOutput, "protected_paths=" + JSON.stringify(probes) + "\n");
  console.log("Verified signed-out HTML, release-bound dependencies and", samples.size, "sample URLs");
  return probes;
}
