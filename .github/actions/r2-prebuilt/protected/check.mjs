import {withObserver} from "../../publish-r2-assets/observer.mjs";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const alias = "https://reshoot-tsilvas-projects.vercel.app";
const reshootSite = "https://reshoot.tsilva.eu";

export async function checkProtection(paths, deployment, request = fetch, independent) {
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
  await verifyRoutes(reshootSite, [alias,reshootSite], routes, request, independent);
  console.log("Verified protected routes on both production hosts");
  return true;
}

export async function verifyRoutes(site, origins, routes, request, independent) {
  async function probe(origin, route, send = request) {
    const url = origin + route;
    const response = await send(url, {
      redirect:"manual", headers:{Accept:"text/html"}, signal:AbortSignal.timeout(12000),
    });
    await response.body?.cancel();
    const cache = response.headers.get("cf-cache-status");
    assert(!cache || /^(DYNAMIC|BYPASS|MISS)$/i.test(cache), "Cached protected response on " + origin + route);
    const mitigated = response.headers.get("cf-mitigated");
    if (send === request && independent && origin === site && response.status === 403 && mitigated === "challenge" &&
        response.headers.has("cf-ray")) {
      assert.notEqual(independent, request);
      return probe(origin, route, independent);
    }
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
  }
  await Promise.all(origins.flatMap(origin => routes.map(route => probe(origin,route))));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {projectFor} = await import("../../publish-r2-assets/projects.mjs");
  const {site,protectedAssets} = projectFor(process.env);
  if (protectedAssets) {
    await withObserver({site}, read=>verifyRoutes(site,[site],["/"],fetch,read));
    console.log("Verified anonymous SSO and cache bypass",site);
  } else {
    assert.equal(process.env.GITHUB_REPOSITORY, "tsilva/reshoot");
    assert.equal(process.env.GITHUB_REPOSITORY_ID, "1317499522");
    const paths = JSON.parse(process.env.PROTECTED_PATHS);
    const deployment = "gha-" + process.env.GITHUB_RUN_ID + "-" + process.env.GITHUB_RUN_ATTEMPT;
    await withObserver({site}, read => checkProtection(paths, deployment, fetch, read));
  }
}
