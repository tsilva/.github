import { test } from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import { renderSiteFactory } from "./sitefactory-worker.mjs";

test("SiteFactory publisher pins the workflow, restricts files, verifies hashes and never overwrites", async () => {
  const pin = "f".repeat(40);
  const source = await renderSiteFactory(pin);
  assert.ok(source.includes("/sitefactory.yml@" + pin));
  assert.ok(source.includes('claims.repository_id !== "1501042727"'));
  const {serve} = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  const bytes = Buffer.from("sample");
  const sha = createHash("sha256").update(bytes).digest("hex");
  let stored;
  const bucket = {
    async head() {return stored;},
    async put(key, data, options) {
      assert.equal(options.onlyIf.get("If-None-Match"), "*");
      if (stored) return null;
      assert.equal(options.sha256, sha);
      stored = {checksums:{sha256:Buffer.from(sha,"hex")}, size:data.byteLength, httpMetadata:options.httpMetadata};
      return stored;
    }
  };
  const upload = async (ext, type, body=bytes, authorized=true) => (await serve(new Request(
    "https://example.test/site-assets/" + sha + "/file." + ext,
    {method:"PUT", headers:{"Content-Length":String(body.length), "Content-Type":type, Authorization:"Bearer fixture"},body}
  ), bucket, async () => authorized)).status;
  assert.equal(await upload("mp4","video/mp4",bytes,false),401);
  assert.equal(await upload("html","text/html"),415);
  assert.equal(await upload("js","text/css"),400);
  assert.equal(await upload("mp4","video/mp4",Buffer.from("other")),422);
  assert.equal(await upload("mp4","video/mp4"),201);
  assert.equal(await upload("mp4","video/mp4"),204);
});
