import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

export async function checkProtection(paths, deployment, request = fetch) {
  assert.match(deployment, /^gha-[1-9]\d*-[1-9]\d*$/);
  const routes = ["/", "/public-home.html"];
  for (const type of ["js", "css", "woff2"]) {
    const path = paths[type];
    assert(/^\/_next\/static\/(?:chunks|media)\/[\w.-]+\.(js|css|woff2)\?dpl=gha-\d+-\d+$/.test(path) &&
      path.endsWith("." + type + "?dpl=" + deployment), "Invalid protected dependency");
    routes.push(path);
  }
  await Promise.all(routes.map(async route => {
    const url = "https://reshoot.tsilva.eu" + route;
    const response = await request(url, {
      redirect:"manual", headers:{Accept:"text/html"}, signal:AbortSignal.timeout(12000),
    });
    await response.body?.cancel();
    const location = new URL(response.headers.get("location") || "/", url);
    assert(response.status === 302 && location.origin === "https://vercel.com" &&
      location.pathname === "/sso-api" && location.searchParams.get("url") === url &&
      !response.headers.get("cf-mitigated") &&
      !/^(HIT|STALE|UPDATING|REVALIDATED)$/i.test(response.headers.get("cf-cache-status")) &&
      /\bno-store\b/i.test(response.headers.get("cache-control")),
    "Expected an uncached Vercel SSO redirect for " + route + ", got HTTP " + response.status);
  }));
  console.log("Verified Vercel protection on both pages, JS, CSS and font");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.equal(process.env.GITHUB_REPOSITORY, "tsilva/reshoot");
  assert.equal(process.env.GITHUB_REPOSITORY_ID, "1317499522");
  await checkProtection(JSON.parse(process.env.PROTECTED_PATHS),
    "gha-" + process.env.GITHUB_RUN_ID + "-" + process.env.GITHUB_RUN_ATTEMPT);
}
