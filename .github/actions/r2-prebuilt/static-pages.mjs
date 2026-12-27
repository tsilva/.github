import assert from "node:assert/strict";
import { existsSync, globSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

// Only immutable public GET pages. Leave API handlers, receipts, errors and other
// projects on the builder's original routing and never follow a .func symlink.
const sites = new Map([
  ["aigrounds", { fixed: ["/", "/experimental/transformer-forward-pass"], template: "/playgrounds/[slug]" }],
  ["modelarchviz", { fixed: ["/"], template: "/models/[modelId]" }],
  ["minariviz", { fixed: ["/"] }],
]);
const suffix = ".prerender-config.json";
const navigation = new Set(["vary", "x-nextjs-prerender", "x-nextjs-stale-time", "x-nextjs-postponed"]);

function read(file) {
  assert.ok(lstatSync(file).isFile() && realpathSync(file) === resolve(file), "Unsafe build input " + file);
  return readFileSync(file);
}

function pagesFor(site, manifest) {
  const paths = [...site.fixed];
  if (site.template) {
    assert.equal(manifest.dynamicRoutes[site.template]?.fallback, false, "Runtime fallback must be disabled");
    const prefix = site.template.split("[")[0];
    const matches = Object.keys(manifest.routes).filter(path => path.startsWith(prefix));
    assert.ok(matches.length, "Empty catalog");
    for (const path of matches) {
      assert.equal(manifest.routes[path].srcRoute, site.template);
      assert.match(path.slice(prefix.length), /^[a-z0-9][a-z0-9-]*$/);
      paths.push(path);
    }
  }
  return paths.map(path => {
    const page = manifest.routes[path];
    assert.ok(page && page.initialRevalidateSeconds === false && !page.experimentalPPR,
      "Not a fully static page " + path);
    return path.slice(1) || "index";
  });
}

function patterns(paths) {
  // Keep the generated expressions small and match literal segment names.
  const groups = [];
  let group = "";
  for (const path of paths) {
    const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (group.length + escaped.length > 2400) {
      groups.push(group);
      group = "";
    }
    group += (group ? "|" : "") + escaped;
  }
  groups.push(group);
  return groups;
}

export function staticPages(project, output, next = ".next") {
  const site = sites.get(project);
  if (!site) return;
  const configFile = join(output, "config.json");
  const config = JSON.parse(read(configFile));
  const fsIndex = config.routes.findIndex(route => route.handle === "filesystem");
  assert.ok(config.version === 3 && fsIndex >= 0, "Missing Vercel filesystem phase");
  const pages = pagesFor(site, JSON.parse(read(join(next, "prerender-manifest.json"))));
  const overrides = config.overrides ??= {};
  const root = join(output, "functions");
  const dest = join(output, "static");
  const source = join(next, "server/app");
  const assets = [];
  const headers = new Map();
  const full = [];
  for (const page of pages) {
    const { segmentPaths } = JSON.parse(read(join(source, page + ".meta")));
    assert.ok(segmentPaths?.length, "Missing segment manifest for " + page);
    const segments = segmentPaths.map(path => {
      assert.match(path, /^\/[A-Za-z0-9_$-]+(?:\/[A-Za-z0-9_$-]+)*$/);
      return path.slice(1) + ".segment.rsc";
    });
    const segmentDir = page + ".segments";
    const actual = globSync("**/*" + suffix, { cwd: join(root, segmentDir) });
    assert.deepEqual(actual.sort(), segments.map(file => file + suffix).sort(), "Segment inventory mismatch");
    const routes = [page, page + ".rsc", ...segments.map(file => segmentDir + "/" + file)];
    assert.ok(!existsSync(join(root, page + ".prefetch.rsc" + suffix)), "Unexpected prefetch variant");
    for (const route of routes) {
      const html = route === page;
      const filename = html ? route + ".html" : route;
      const base = join(root, route);
      const entry = JSON.parse(read(base + suffix));
      const fallbackName = entry.fallback?.fsPath ?? entry.fallback;
      assert.equal(fallbackName, basename(route) + ".prerender-fallback." + (html ? "html" : "rsc"));
      assert.ok(entry.type === "Prerender" && entry.expiration === false &&
        (entry.initialStatus ?? 200) === 200, "Unexpected prerender " + route);
      const fallback = join(dirname(base), fallbackName);
      const content = read(fallback);
      assert.ok(content.length && content.equals(read(join(source, filename))), "Build byte mismatch " + route);
      assert.ok(lstatSync(base + ".func").isSymbolicLink(), "Refusing to remove a shared function");
      const values = Object.entries(entry.initialHeaders ?? {}).map(([k,v]) => [k.toLowerCase(),v]).sort();
      assert.ok(values.every(([k]) => navigation.has(k) || k === "x-next-cache-tags" || k === "content-type"),
        "Unexpected response header for " + route);
      const key = JSON.stringify(values.filter(([k]) => navigation.has(k)));
      if (!headers.has(key)) headers.set(key, []);
      headers.get(key).push(route);
      // The public .html file is the embedded experiment. The extensionless
      // route serves its Next wrapper and must never overwrite that file.
      const outputName = project === "aigrounds" && route === "experimental/transformer-forward-pass"
        ? route + ".page.html" : filename;
      const file = join(dest, outputName);
      assert.ok(!Object.hasOwn(overrides, outputName) && !existsSync(file), "Static collision " + outputName);
      if (route === page + ".segments/_full.segment.rsc" &&
          content.equals(read(join(source, page + ".rsc")))) {
        full.push(page);
        assets.push({ base, fallback });
        continue;
      }
      overrides[outputName] = html ? { path: route } : { contentType: "text/x-component" };
      assets.push({ base, file, content, fallback });
    }
  }
  // Share the full page payload only on an exact byte match. These
  // rewrites follow the filesystem lookup and precede the general miss rules.
  if (full.length) config.routes.splice(fsIndex + 1, 0,
    ...patterns(full).map(pattern => ({
      src: "^/(" + pattern + ")\\.segments/_full\\.segment\\.rsc$", dest: "/$1.rsc", check: true,
    })));
  // Existing Next header rewrites select RSC and segment paths first.
  config.routes.splice(fsIndex, 0,
    { src: "^/?$", dest: "/index", missing: [{ type: "header", key: "rsc", value: "1" }], continue: true },
    ...Array.from(headers, ([key, paths]) => patterns(paths).map(pattern =>
      ({ src: "^/(?:" + pattern + ")$", headers: Object.fromEntries(JSON.parse(key)), continue: true }))).flat());
  for (const { file, content } of assets) {
    if (!file) continue;
    mkdirSync(dirname(file), { recursive: true });
    assert.ok(realpathSync(dirname(file)) === resolve(dirname(file)) && resolve(file).startsWith(resolve(dest) + sep));
    writeFileSync(file, content, { flag: "wx" });
  }
  for (const { base, fallback } of assets) {
    unlinkSync(base + suffix);
    unlinkSync(fallback);
    unlinkSync(base + ".func");
  }
  writeFileSync(configFile, JSON.stringify(config) + "\n");
  console.log("Static pages", pages.length, "navigation payloads", assets.length - pages.length);
  return { pages, files: assets.length - full.length, aliases: full.length };
}
