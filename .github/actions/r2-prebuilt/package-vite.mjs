import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile, rm, lstat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { immutableCacheControl as cacheControl, publicReleaseAsset, sha256Of, viteAddress } from "../publish-r2-assets/assets.mjs";
import { projectFor } from "../publish-r2-assets/projects.mjs";

// Vite uses relative imports. Keep the sealed module graph together and
// change its directory when any final byte, including a Sentry ID, changes.
export async function packageVite(root, directory, project, mode) {
  assert(project.allowVite && ["public", "all"].includes(mode));
  const htmlPath = join(root, "index.html");
  let html = await readFile(htmlPath, "utf8");
  assert.ok(html.includes('data-dpl-id="' + project.deploymentId + '"'));
  const descriptors = JSON.parse(await readFile(join(directory, "public.json"), "utf8"));
  const objects = [], chunks = [];
  async function add(path, data, address, contentType) {
    const file = join(directory, address.key);
    await mkdir(dirname(file), {recursive:true});
    await writeFile(file, data, {flag:"wx"});
    objects.push({key:address.key, url:address.url, size:data.length, sha256:sha256Of(data), contentType, cacheControl});
    await rm(join(root, path));
  }
  for (const [path, {url, contentType}] of Object.entries(descriptors)) {
    const graph=project.repository==="tsilva/modelviz" && path==="distilgpt2-graph.json" && contentType==="application/json";
    assert.ok(graph || /^(?:assets\/)?[\w.-]+\.(?:png|webp|ico|json\.gz)$/.test(path));
    const file = join(root, path);
    assert.ok((await lstat(file)).isFile());
    const bytes = await readFile(file);
    const address = publicReleaseAsset("/" + path, sha256Of(bytes), project.cdn);
    assert.equal(url, address.url, "Public bytes changed during the build");
    await add(path, bytes, address, contentType);
  }
  if (mode === "all") {
    const assets = join(root, "assets");
    for (const name of (await readdir(assets)).sort()) {
      const file = join(assets, name);
      assert((await lstat(file)).isFile(), "Unexpected asset directory or link");
      const data = await readFile(file);
      chunks.push({path:relative(root, file), data, digest:sha256Of(data)});
    }
    const group = sha256Of(JSON.stringify(chunks.map(({path,digest}) => [path,digest])));
    // Lazy modules can import the entry again via a relative URL. Resolve
    // both spellings to the same module to prevent duplicate React roots.
    const imports = {};
    for (const {path,data,digest} of chunks) {
      const address = viteAddress("site-assets/vite/" + group + "/" + path, digest, project);
      if (path.endsWith(".js")) imports[project.cdn + "/" + address.key] = address.url;
      html = html.replaceAll('"./' + path + '"', '"' + address.url + '"');
      await add(path, data, address, address.contentType);
    }
    html = html.replace("<head>", '<head><script type="importmap">' + JSON.stringify({imports}) + '</script>');
    assert(html.includes(project.cdn + "/site-assets/vite/" + group + "/assets/") &&
      !/(?:src|href)="\.?\/assets\//.test(html), "Unresolved Vite entry");
  }
  const manifest = JSON.stringify({objects}, null, 2) + "\n";
  const record = publicReleaseAsset("/publication.json", sha256Of(manifest), project.cdn);
  await writeFile(join(directory,"publication.json"), manifest);
  await writeFile(htmlPath, html.replace("<head>", '<head><meta name="release-manifest" content="' + record.url + '">'));
}
if (import.meta.main) await packageVite(".vercel/output/static",process.argv[2],projectFor(process.env),process.argv[3]);
