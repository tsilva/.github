import assert from "node:assert/strict";
import test from "node:test";
import { canonical, verify, navigationConfig, probe } from "./verify/pages.mjs";

const prefix = "https://cdn.example.com/site-assets/next";
const deployment = "gha-55-1";
const assets = ["app.js", "base.css"].map(name => prefix + "/_next/static/" + name + "?dpl=" + deployment);
const fixture = { page: "https://example.com/", prefix, deployment, assets,
  html: '<html lang="en" data-dpl-id="gha-55-1">',
  responses: new Map([[assets[0], {status: 200, mime: "application/javascript"}],
    [assets[1], {status: 200, mime: "text/css; charset=utf-8"}]]) };

test("require both scripts and stylesheets from the promoted deployment", () => {
  verify(fixture);
  for (const change of [{html: '<html data-dpl-id="gha-54-1">'}, {assets: assets.slice(0, 1)},
    {assets: [...assets, assets[0].replace("55", "54")]}, {prefix: "https://other.example.com"},
    {responses: new Map()}, ...[403, 404, 200].map(status => ({
      responses: new Map(fixture.responses).set(assets[0], {status, mime: "text/html"})
    }))]) assert.throws(() => verify({...fixture, ...change}));
});

test("never probe a cache-busted URL", () => {
  assert.equal(canonical("https://example.com/compatibility").pathname, "/compatibility");
  for (const url of ["https://example.com/?release=1", "http://example.com/", "https://u@example.com/"]) {
    assert.throws(() => canonical(url));
  }
});

test("one network-only desktop navigation, no scoring, challenge responses fail", async () => {
  const handlers = {};
  const frame = {};
  const page = {
    on(event, handler) { handlers[event] = handler; },
    mainFrame: () => frame, url: () => fixture.page, evaluate: () => assets,
  };
  const config = navigationConfig({ settings: { formFactor: "desktop" } });
  let calls = 0;
  let status = 200;
  async function collect(tab, url, options) {
    calls++;
    assert.equal(tab, page);
    assert.equal(url, fixture.page);
    assert.deepEqual(options.config.settings.onlyAudits, ["network-requests"]);
    assert.equal(options.config.settings.formFactor, "desktop");
    assert.ok(!options.flags.gatherMode && !options.flags.auditMode);
    for (const href of [url, ...assets]) {
      const request = { url: () => href, resourceType: () => href === url ? "document" : "script" };
      handlers.request(request);
      handlers.response({ ...request, frame: () => frame, request: () => request,
        status: () => href === url ? status : 200, text: async () => fixture.html,
        headers: () => ({ "content-type": fixture.responses.get(href)?.mime }) });
    }
  }
  const run = () => probe(page, canonical(fixture.page), prefix, deployment, collect, config);
  await run();
  assert.equal(calls, 1);
  status = 403;
  await assert.rejects(run(), /available public page/);
});
