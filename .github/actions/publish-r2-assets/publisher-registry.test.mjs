import assert from "node:assert/strict";
import {test} from "node:test";
import {readFile} from "node:fs/promises";
import {workers,build,checksum} from "./build-worker.mjs";
import {render} from "./publisher.mjs";

test("shared Worker inventory reproduces only approved modules", async () => {
  for (const [worker,row] of Object.entries(workers)) {
    assert.match(worker,/^[a-z0-9-]+$/);
    const source = await build(worker);
    assert.equal(checksum(source),row.sha256,worker);
    const module = await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
    assert.equal(typeof module.default.fetch,"function");
    if (["monitor","observer","homepage"].includes(row.adapter)) {
      assert(!source.includes("SITE_ASSETS"));
      if (row.adapter === "homepage") continue;
      const path = row.adapter === "monitor" ? "/observe" : "/before/"+"0".repeat(64)+"/"+"0".repeat(36);
      const request = new Request("https://"+worker+".eng-tiago-silva.workers.dev"+path, {method:"POST"});
      const response = await module.default.fetch(request,{});
      assert.equal(response.status,401,worker);
      assert.equal(response.headers.get("Cache-Control"),"no-store");
    } else {
      assert(source.includes("SITE_ASSETS") && source.includes("If-None-Match"));
      const path = row.adapter === "nesvibes" ? "/site-assets/"+"0".repeat(64)+"/roms/licensed/nes/catalog.json" : "/verify";
      const request = new Request("https://"+worker+".eng-tiago-silva.workers.dev"+path,
        {method:row.adapter === "nesvibes" ? "PUT" : "POST"});
      const response = await module.default.fetch(request,{});
      assert.equal(response.status,401,worker);
    }
  }
  await assert.rejects(build("tubescribe-site-asset-publisher"));
  await assert.rejects(build("__proto__"));
  await assert.rejects(build("chatex-rooms"));
  await assert.rejects(render("llame","direct"));
  await assert.rejects(render("turbotoot","next","0".repeat(40)));
  await assert.rejects(render("demosim","next","main"));
});

test("standalone publisher copies remain byte-identical to their registered template", async () => {
  for (const name of ["yomiru","riftburn"]) {
    assert.equal(await render(name,"direct"),await readFile(new URL(name+"-worker.mjs",import.meta.url),"utf8"));
  }
});
