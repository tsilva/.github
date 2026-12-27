import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { staticPages } from "./static-pages.mjs";

function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "next-static-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const write = (name, data) => {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
  };
  const manifest = { routes: { "/": { initialRevalidateSeconds: false } }, dynamicRoutes: {} };
  write("config.json", { version: 3, routes: [{ src: "^/$", dest: "/index.rsc", has: [{key:"rsc"}] }, {handle:"filesystem"}] });
  write("functions/receipt.func/.vc-config.json", { runtime: "nodejs24.x" });
  function page(name) {
    write("server/app/" + name + ".meta", { segmentPaths: ["/_full", "/_tree"] });
    for (const tail of ["", ".rsc", ".segments/_full.segment.rsc", ".segments/_tree.segment.rsc"]) {
      const ext = tail ? "rsc" : "html";
      const route = name + tail;
      const fallback = route + ".prerender-fallback." + ext;
      const content = name + (tail.includes("_full") ? ".rsc" : tail);
      write("server/app/" + (tail ? route : route + ".html"), content);
      write("functions/" + fallback, content);
      write("functions/" + route + ".prerender-config.json", {
        type: "Prerender", expiration: false, fallback: {fsPath: fallback.split("/").at(-1)},
        initialHeaders: { vary: "rsc", "x-nextjs-prerender": "1" },
      });
      symlinkSync(join(root, "functions/receipt.func"), join(root, "functions/" + route + ".func"));
    }
  }
  page("index");
  function run(name = "minariviz") {
    write("prerender-manifest.json", manifest);
    return staticPages(name, root, root);
  }
  return { root, manifest, run, page, write };
}

test("unregistered sites are untouched", () => assert.equal(staticPages("other", "/missing"), undefined));
test("only verified catalog entries become static and RSC routes survive", t => {
  const { root, manifest, run, page } = fixture(t);
  const template = "/models/[modelId]";
  manifest.dynamicRoutes[template] = { fallback: false };
  manifest.routes["/models/vit"] = { initialRevalidateSeconds: false, srcRoute: template };
  page("models/vit");
  assert.deepEqual(run("modelarchviz"), {pages:["index","models/vit"], files:6, aliases:2});
  const config = JSON.parse(readFileSync(join(root, "config.json")));
  assert.equal(config.routes[0].dest, "/index.rsc");
  assert.equal(config.overrides["models/vit.html"].path, "models/vit");
  assert.equal(config.overrides["models/vit.rsc"].contentType, "text/x-component");
  assert.equal(readFileSync(join(root, "static/models/vit.rsc"), "utf8"), "models/vit.rsc");
  const rule = config.routes[config.routes.findIndex(r => r.handle === "filesystem")+1];
  assert.equal("/models/vit.segments/_full.segment.rsc".replace(new RegExp(rule.src),rule.dest),"/models/vit.rsc");
  assert.ok(!new RegExp(rule.src).test("/models/unlisted.segments/_full.segment.rsc"));
  assert.ok(existsSync(join(root, "functions/receipt.func/.vc-config.json")));
  assert.ok(!existsSync(join(root, "functions/index.func")));
});
test("preserves the independent experimental iframe", t => {
  const { root, manifest, page, run, write } = fixture(t);
  const path = "experimental/transformer-forward-pass";
  manifest.dynamicRoutes["/playgrounds/[slug]"] = { fallback: false };
  manifest.routes["/playgrounds/example"] = { srcRoute:"/playgrounds/[slug]", initialRevalidateSeconds:false };
  manifest.routes["/"+path] = { initialRevalidateSeconds:false };
  page(path);
  page("playgrounds/example");
  write("static/"+path+".html", "iframe");
  run("aigrounds");
  assert.equal(readFileSync(join(root, "static/"+path+".html"), "utf8"), "iframe");
  assert.equal(readFileSync(join(root, "static/"+path+".page.html"), "utf8"), path);
});
for (const [label, change] of [
  ["ISR", f => f.manifest.routes["/"].initialRevalidateSeconds = 120],
  ["unexpected fallback", f => f.write("functions/index.prerender-config.json", {fallback:"../oops"})],
  ["HTML mismatch", f => f.write("server/app/index.html", "different")],
  ["RSC mismatch", f => f.write("server/app/index.rsc", "different")],
  ["segment mismatch", f => f.write("server/app/index.segments/_tree.segment.rsc", "different")],
  ["incomplete inventory", f => f.write("server/app/index.meta", {segmentPaths:["/_tree"]})],
  ["collision", f => f.write("static/index.rsc", "other")],
  ["cookie", f => f.write("functions/index.prerender-config.json",
    { type:"Prerender", expiration:false, fallback:"index.prerender-fallback.html", initialHeaders:{"set-cookie":"sample"} })],
]) test("refuse " + label + " before deleting any route", t => {
  const f = fixture(t);
  change(f);
  assert.throws(() => f.run());
  assert.ok(existsSync(join(f.root,"functions/index.func")));
  assert.ok(!existsSync(join(f.root,"static/index.html")));
});
