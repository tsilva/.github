// Credential-free. Read only the pinned shared checkout.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {render} from "./publisher.mjs";
import {registeredPublisher} from "./projects.mjs";
import {render as observer} from "../r2-prebuilt/protected/render-observer.mjs";

const read = file => readFile(new URL(file,import.meta.url), "utf8");
export const workers = JSON.parse(await read("../production-delivery/workers.json"));
export const checksum = code => createHash("sha256").update(code).digest("hex");

export async function build(worker) {
  assert(Object.hasOwn(workers, worker), "Unregistered Worker");
  const {repository, githubRepositoryId, adapter, workflow, revision} = workers[worker];
  const name = repository.slice("tsilva/".length);
  assert(repository === "tsilva/" + name && /^[a-z0-9-]+$/.test(name));
  if (workflow) assert.match(revision,/^[0-9a-f]{40}$/);
  let code;
  switch (adapter) {
    case "observer":
      assert.equal(worker,"scummbench-release-observer");
      code = await observer(revision);
      break;
    case "homepage":
      assert.equal(worker,"scummbench-homepage");
      code = await read("../r2-prebuilt/protected/homepage.mjs");
      break;
    case "monitor": {
      assert.equal(worker,"nesvibes-edge-monitor");
      const source = await read("../nesvibes/monitor.mjs");
      assert.equal(source.split("__REVIEWED_SHA__").length,2);
      code = source.replace("__REVIEWED_SHA__",revision);
      break;
    }
    case "nesvibes":
      assert.equal(worker,"nesvibes-site-asset-publisher");
      code = await read("../nesvibes/worker.mjs");
      break;
    case "demolab":
    case "next":
    case "special":
    case "direct":
    case "protected": {
      const row = registeredPublisher(name);
      assert.equal(row.worker,worker);
      assert.equal(row.id,String(githubRepositoryId));
      if (adapter === "demolab") {
        assert.equal(name,"demolab");
        code = await read("demolab-worker.mjs");
      } else code = await render(name,adapter,revision);
      break;
    }
    default: throw Error("Use the owning repository's dedicated adapter");
  }
  if (adapter !== "homepage") {
    assert(code.includes(worker+".eng-tiago-silva.workers.dev"));
    assert(code.includes(String(githubRepositoryId)) && code.includes(repository));
    if (workflow) {
      assert(code.includes("/"+workflow+"@"));
      if (adapter !== "nesvibes") assert(code.includes(revision));
    }
  }
  assert(code.includes("export default") && !code.includes("__REVIEWED_SHA__"));
  return code;
}

if (import.meta.main) {
  const [worker,dir] = process.argv.slice(2);
  const code = await build(worker);
  assert.equal(checksum(code),workers[worker].sha256,"Review the changed module before release");
  await writeFile(join(dir,worker+".mjs"),code,{flag:"wx"});
  console.log(worker,checksum(code));
}
