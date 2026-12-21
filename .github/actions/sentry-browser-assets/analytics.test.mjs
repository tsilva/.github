import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { analyticsBootstrap } from "./analytics.mjs";

const id = "G-EXAMPLE123";
const production = "app.example.com";

function visit(hostname = production, initialConsent) {
  const scripts = [];
  const buttons = [];
  const storage = new Map(initialConsent ? [[`analytics-consent:${id}`, initialConsent]] : []);
  const window = {
    location: {
      hostname, protocol: "https:", origin: `https://${hostname}`, pathname: "/private",
      search: "?invite=fixture", hash: "#fixture",
    },
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
  };
  const document = {
    readyState: "complete",
    documentElement: { lang: "en" },
    querySelector: () => null,
    createElement: (tag) => ({
      tag,
      setAttribute(name, value) { this[name] = value; },
      addEventListener(name, callback) { this[name] = callback; },
    }),
    body: { append: (button) => buttons.push(button) },
    head: { append: (script) => scripts.push(script) },
  };
  runInNewContext(analyticsBootstrap(id, [production]), { window, document });
  return { window, scripts, buttons, storage };
}

function assertSingleView(window) {
  const configs = window.dataLayer.filter((command) => command[0] === "config");
  assert.equal(configs.length, 1);
  assert.equal(configs[0][1], id);
  const config = configs[0][2];
  assert.equal(config.send_page_view, true);
  assert.equal(window.dataLayer.some(([type, name]) => type === "event" && name === "page_view"), false);
  assert.equal(config.page_location, `https://${production}/`);
  assert.equal(config.page_referrer, "");
  assert.equal(config.page_title, production);
  assert.equal(config.allow_google_signals, false);
  assert.equal(config.allow_ad_personalization_signals, false);
}

test("production visits load no Google tag until consent and report a safe page location", () => {
  const { window, scripts, buttons, storage } = visit();
  assert.equal(scripts.length, 0);
  assert.equal(buttons[0]["aria-pressed"], "false");
  buttons[0].click();
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].referrerPolicy, "no-referrer");
  assertSingleView(window);
  buttons[0].click();
  assert.equal(window[`ga-disable-${id}`], true);
  assert.equal(storage.get(`analytics-consent:${id}`), "denied");
  assert.equal(buttons[0]["aria-pressed"], "false");
  buttons[0].click();
  assert.equal(scripts.length, 1);
  assertSingleView(window);
});

test("saved consent works on production and has no effect on a preview host", () => {
  const saved = visit(production, "granted");
  assert.equal(saved.scripts.length, 1);
  assertSingleView(saved.window);
  assert.equal(visit(production, "denied").scripts.length, 0);
  assert.equal(visit("preview.example.com", "granted").buttons.length, 0);
  assert.equal(visit("preview.example.com", "granted").scripts.length, 0);
});

test("missing GA4 configuration is inert and invalid configuration fails the build", () => {
  assert.equal(analyticsBootstrap(undefined, undefined), "");
  assert.throws(() => analyticsBootstrap("bad-id", [production]), /Invalid production GA4 settings/);
  assert.throws(() => analyticsBootstrap(id, []), /Invalid production GA4 settings/);
});
