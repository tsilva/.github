import { pathToFileURL } from "node:url";
import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256Of } from "../../publish-r2-assets/assets.mjs";
import assert from "node:assert/strict";

const alias = "https://reshoot-tsilvas-projects.vercel.app";
const site = "https://reshoot.tsilva.eu";

export async function checkProtection(paths, deployment, request = fetch, hosted = false) {
  assert.match(deployment, /^gha-[1-9]\d*-[1-9]\d*$/);
  const routes = ["/", "/public-home.html"];
  assert.deepEqual(Object.keys(paths).sort(), ["css", "js", "woff2"]);
  for (const type of ["js", "css", "woff2"]) {
    const path = paths[type];
    assert(typeof path === "string" && path.length < 240 &&
      /^\/_next\/static\/(?:chunks|media)\/[\w.-]+\.(js|css|woff2)\?dpl=gha-\d+-\d+$/.test(path) &&
      path.endsWith("." + type + "?dpl=" + deployment), "Invalid protected dependency");
    routes.push(path);
  }
  async function probe(origin, route) {
    const url = origin + route;
    const response = await request(url, {
      redirect:"manual", headers:{Accept:"text/html"}, signal:AbortSignal.timeout(12000),
    });
    await response.body?.cancel();
    const cache = response.headers.get("cf-cache-status");
    assert(!cache || /^(DYNAMIC|BYPASS|MISS)$/i.test(cache), "Cached protected response on " + origin + route);
    const mitigated = response.headers.get("cf-mitigated");
    if (hosted && origin === site && response.status === 403 && mitigated === "challenge" &&
        response.headers.has("cf-ray")) return true;
    const location = new URL(response.headers.get("location") || "/", url);
    // Vercel may consume the validated dpl parameter before constructing
    // the SSO return URL. Always probe the versioned URL above.
    const targets = location.searchParams.getAll("url");
    const returnPath = url.split("?")[0];
    assert(response.status === 302 && location.origin === "https://vercel.com" &&
      !location.username && !location.password && !location.hash &&
      location.pathname === "/sso-api" && targets.length === 1 &&
      (targets[0] === url || targets[0] === returnPath) &&
      !mitigated && /\bno-store\b/i.test(response.headers.get("cache-control")),
    "Expected an uncached Vercel SSO redirect for " + url + ", got HTTP " + response.status);
    return false;
  }
  const challenges = await Promise.all([alias,site].flatMap(origin => routes.map(route => probe(origin,route))));
  if (challenges.some(Boolean)) return false;
  console.log("Verified both pages, JS, CSS and font on the protected alias and canonical hostname");
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.equal(process.env.GITHUB_REPOSITORY, "tsilva/reshoot");
  assert.equal(process.env.GITHUB_REPOSITORY_ID, "1317499522");
  const paths = JSON.parse(process.env.PROTECTED_PATHS);
  const deployment = "gha-" + process.env.GITHUB_RUN_ID + "-" + process.env.GITHUB_RUN_ATTEMPT;
  if (!await checkProtection(paths, deployment, fetch, true)) {
    const data = JSON.stringify({deployment, paths});
    await writeFile(join(process.env.RUNNER_TEMP, "protected-paths.json"), data, {flag:"wx"});
    await appendFile(process.env.GITHUB_OUTPUT, "digest=" + sha256Of(data) + "\n");
    console.log("Vercel alias verified. Cloudflare challenge requires independent verification.");
  }
}
