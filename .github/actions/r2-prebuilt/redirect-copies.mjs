import assert from "node:assert/strict";
import {lstat, readFile, realpath, unlink, writeFile} from "node:fs/promises";
import {join, resolve} from "node:path";
import {sha256Of} from "../publish-r2-assets/assets.mjs";

// Called only by the registered packagers. Routes and destinations are derived
// from the sealed public graph, never from a caller-supplied route table.
export async function redirectCopies(root, directory, cdn, copies) {
  assert.match(cdn, /^https:\/\/assets-(?:modelviz|nesvibes|bodybeat|biginjapan|chatex|shelfer)\.tsilva\.eu$/);
  const output = await realpath(join(root, ".."));
  const file = join(output, "config.json");
  assert((await lstat(file)).isFile());
  const config = JSON.parse(await readFile(file, "utf8"));
  assert.equal(config.version, 3);
  config.routes ??= [{handle:"filesystem"}];
  assert(Array.isArray(config.routes) && copies.length);
  const seen = new Set(), routes = [];
  for (const {source, key, url, sha256, sourceSha256 = sha256} of copies) {
    assert.match(source, /^[\w!-][\w.!/-]*$/);
    assert(!source.split("/").some(part => !part || part === "." || part === ".."));
    assert(!seen.has(source), "Duplicate public path");
    seen.add(source);
    assert.match(key, /^site-assets\/(?:bundle\/)?[a-f0-9]{64}\/[\w.!/-]+$/);
    assert(!key.split("/").some(part => !part || part === "." || part === ".."));
    const target = cdn + "/" + key;
    assert(url === target || url === target + "?v=" + sha256, "Unexpected public address");
    for (const [base, name, hash] of [[root, source, sourceSha256], [directory, key, sha256]]) {
      const path = resolve(await realpath(base), name);
      assert.equal(await realpath(path), path, "Unexpected symlink");
      assert((await lstat(path)).isFile());
      assert.equal(sha256Of(await readFile(path)), hash, "Changed copy: " + name);
    }
    routes.push({src:"^/" + source.replaceAll(".", "\\.") + "$", status:307,
      headers:{Location:url, "Cache-Control":"no-cache"}});
  }
  config.routes.unshift(...routes);
  for (const source of seen) {
    if (config.overrides) delete config.overrides[source];
    await unlink(join(root, source));
  }
  await writeFile(file, JSON.stringify(config) + "\n");
}
