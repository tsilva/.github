import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";
import {join} from "node:path";
import test from "node:test";
import {projectFor} from "../publish-r2-assets/projects.mjs";
import {serve} from "../publish-r2-assets/riftburn-worker.mjs";

const env = {
  GITHUB_REPOSITORY:"tsilva/riftburn", GITHUB_REPOSITORY_ID:"1499240245",
  GITHUB_ACTOR_ID:"26742", GITHUB_TRIGGERING_ACTOR:"tsilva",
  GITHUB_SHA:"a".repeat(40), GITHUB_RUN_ID:"12", GITHUB_RUN_ATTEMPT:"2",
  GITHUB_REF:"refs/heads/main", GITHUB_EVENT_NAME:"workflow_dispatch",
  GITHUB_WORKFLOW_REF:"tsilva/riftburn/.github/workflows/production-delivery.yml@refs/heads/main",
};
const policy = vars => JSON.parse(execFileSync("bash", [join(import.meta.dirname,"identity.sh")],
  {env:{PATH:process.env.PATH,...vars},stdio:"pipe"}));

test("Riftburn staging and publication require the same owner dispatch", () => {
  assert.equal(policy(env).projectId, "prj_8whtWXvfV3jIGbxgntsMwIFUrqmK");
  assert.equal(projectFor(env).cdn, "https://assets-riftburn.tsilva.eu");
  for (const change of [{GITHUB_ACTOR_ID:"1"}, {GITHUB_TRIGGERING_ACTOR:"other"},
    {GITHUB_REPOSITORY_ID:"1462854175"}, {GITHUB_REPOSITORY:"tsilva/yomiru"},
    {GITHUB_EVENT_NAME:"workflow_run"}, {GITHUB_REF:"refs/heads/test"},
    {GITHUB_WORKFLOW_REF:"other.yml"}]) {
    assert.throws(() => policy({...env,...change}));
    assert.throws(() => projectFor({...env,...change}));
  }
});

test("Riftburn publisher denies unauthorized writes, reads and deletes", async () => {
  const url = projectFor(env).publisher + "/site-assets/" + "a".repeat(64) + "/cover.png";
  for (const [method,status] of [["PUT",401],["GET",405],["DELETE",405]]) {
    assert.equal((await serve(new Request(url,{method}),{})).status,status);
  }
});

test("Riftburn media survives graph changes without detaching executable modules", async t => {
  const {mkdtemp, mkdir, writeFile, readFile, rm} = await import("node:fs/promises");
  const {tmpdir} = await import("node:os");
  const {packageVite} = await import("./package-vite.mjs");
  const {unchanged} = await import("./asset-handoff.mjs");
  const dir = await mkdtemp(join(tmpdir(), "riftburn-graph-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const project = projectFor(env);
  const image = "var e=`data:image/webp;base64,UklGRg==`;export{e as default};";
  const id = "a2873522-18ac-5df9-99c1-76c70a095c2a";
  const debug = `!function(){try{var e="undefined"!=typeof window?window:"undefined"!=typeof global?global:"undefined"!=typeof globalThis?globalThis:"undefined"!=typeof self?self:{},n=(new e.Error).stack;n&&(e._sentryDebugIds=e._sentryDebugIds||{},e._sentryDebugIds[n]="${id}")}catch(e){}}();`;
  async function pack(name, entry, art, config=project) {
    const root=join(dir,name), output=join(root,"output");
    await mkdir(join(root,"assets"),{recursive:true});
    await mkdir(output);
    await writeFile(join(output,"public.json"),"{}");
    await writeFile(join(root,"index.html"),'<html data-dpl-id="gha-12-2"><head><script src="./assets/main-12345678.js"></script><link href="./assets/cover-12345678.js">');
    const files = {
      main:entry, cover:art, song:"var e=`data:audio/mpeg;base64,SUQz`;export{e as default};",
      sprite:debug+"\n"+image+"\n//# debugId="+id,
      dependent:'import "./other-12345678.js";'+image,
      other:image+'import("./main-12345678.js")',
      dynamic:image.replace("UklGRg==", '${import.meta.url}')
    };
    for (const [file,source] of Object.entries(files))
      await writeFile(join(root,"assets",file+"-12345678.js"),source);
    await packageVite(root,output,config,"all");
    const html=await readFile(join(root,"index.html"),"utf8");
    const {imports}=JSON.parse(html.match(/<script type="importmap">(.*?)<\/script>/)[1]);
    const {objects}=JSON.parse(await readFile(join(output,"publication.json")));
    const byName=Object.fromEntries(objects.map(o=>[o.key.split("/").pop().split("-")[0],o]));
    for (const [file,obj] of Object.entries(byName)) {
      const relative=new URL(file+"-12345678.js",byName.main.url).href;
      assert.equal(imports[relative],obj.url);
      const leaf = config===project && ["cover","song","sprite"].includes(file);
      assert.equal(obj.key.split("/")[2],leaf?obj.sha256:byName.main.key.split("/")[2]);
      assert.equal(await readFile(join(output,obj.key),"utf8"),files[file]);
    }
    assert(html.includes('href="'+byName.cover.url+'"'));
    return objects;
  }
  const first=await pack("first","first",image);
  const second=await pack("second","second",image);
  const third=await pack("third","second",image.replace("UklGRg==","QUJDRA=="));
  for (const [before,after,expected] of [[first,second,["cover","song","sprite"]],[second,third,["song","sprite"]]]) {
    const reused=unchanged(after,before);
    assert.deepEqual([...reused].map(k=>k.split("/").pop().split("-")[0]).sort(),expected);
  }
  await pack("other","first",image,{...project,repository:"tsilva/yomiru"});
});
