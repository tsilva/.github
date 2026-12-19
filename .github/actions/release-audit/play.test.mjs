import test from "node:test";
import assert from "node:assert/strict";
import { browserCheck, inspectHTML, bypass, variants, needsDocument } from "./edge.mjs";
import { checkPages, prepareDocument, readDocument } from "./verify/pages.mjs";

const origin = "https://dontflinch.tsilva.eu";
const urls = [origin + "/play/", origin + "/play/index.html"];

test("only the two play documents receive the bounded response budget", async () => {
  const calls = [];
  const page = { _client: () => ({ send: (...args) => calls.push(args) }) };
  for (const href of [...urls, origin + "/", urls[0] + "?query", "https://other.invalid/play/"]) {
    await prepareDocument(page, href);
  }
  const limit = 16 * 1024 * 1024;
  assert.deepEqual(calls, urls.map(() => ["Network.enable", {
    maxResourceBufferSize: 2 * limit, maxTotalBufferSize: 3 * limit,
  }]));
  await assert.rejects(readDocument({
    url: () => urls[0], text: async () => "x".repeat(limit) + "x",
  }), /Oversized/);
});

test("only the exact game query probes omit the document on ordinary requests", () => {
  for (const href of urls) {
    assert.equal(needsDocument(href, {}), true);
    assert.equal(needsDocument(href + "?cache_probe=1", {}), false);
    assert.equal(needsDocument(href + "?cache_probe=10", {}), true);
    assert.equal(needsDocument(href, {cookie: "cache_probe=1"}), false);
  }
  assert.equal(needsDocument(origin + "/?cache_probe=1", {}), true);
  assert.equal(needsDocument("https://other.invalid/play/?cache_probe=1", {}), true);
});

test("hosted browser reads the full game in both release checks", {
  skip: process.env.DONTFLINCH_PUBLIC_PROBE !== "true", timeout: 190000,
}, async () => {
  const release = await browserCheck(async read => {
    let expected;
    for (const href of urls) {
      const response = await read(href);
      assert(Buffer.byteLength(response.body) > 10 * 1024 * 1024);
      expected = inspectHTML(response, expected).release;
      // Include the framework probes as well as the four static page probes.
      assert.equal(await variants(async (target, headers) => {
        const result = await read(target, headers);
        assert.equal(result.body, "");
        return result;
      }, href, "next"), 6);
      bypass(await read(href, {origin: "https://unrelated.example"}));
    }
    return expected;
  });
  await checkPages(urls.map(url => new URL(url)), "https://assets-dontflinch.tsilva.eu", release, true);
});
