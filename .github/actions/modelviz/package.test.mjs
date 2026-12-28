import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,readFile,writeFile,mkdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,dirname} from "node:path";
import {pack,files} from "./package.mjs";
import {renderWorker} from "./worker.mjs";
import {projectFor} from "../publish-r2-assets/projects.mjs";
import {validateAddress} from "../publish-r2-assets/publish.mjs";
import {sha256Of} from "../publish-r2-assets/assets.mjs";
const env={GITHUB_REPOSITORY_ID:"1238743750",GITHUB_REPOSITORY:"tsilva/modelviz",
  GITHUB_EVENT_NAME:"workflow_run",GITHUB_REF:"refs/heads/main",GITHUB_RUN_ID:"304",
  GITHUB_RUN_ATTEMPT:"1",GITHUB_WORKFLOW_REF:"tsilva/modelviz/.github/workflows/production-delivery.yml@refs/heads/main",
  GITHUB_SHA:"a".repeat(40)};
const project=projectFor(env);
test("ModelViz permits only its release and owner dispatch",()=>{
  for(const override of [{GITHUB_REPOSITORY_ID:"1499240245"},{GITHUB_EVENT_NAME:"pull_request"},
    {GITHUB_REF:"refs/heads/other"},{GITHUB_EVENT_NAME:"workflow_dispatch"}]){
    assert.throws(()=>projectFor({...env,...override}));
  }
});
test("sealed graph, public files and immutable create-only publisher agree",async t=>{
  const base=await mkdtemp(join(tmpdir(),"modelviz-"));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const root=join(base,"static");
  await writeFile(join(base,"config.json"),JSON.stringify({version:3}));
  const output=join(root,"out");
  for(const name of [...files,"assets/index-ABCD1234.js","assets/lazy-ABCD1234.js","brand/sources/private.png","models/local.onnx"]){
    await mkdir(dirname(join(root,name)),{recursive:true});
    await writeFile(join(root,name),name);
  }
  await writeFile(join(root,"index.html"),'<html data-dpl-id="gha-304-1"><head><script src="/assets/index-ABCD1234.js"></script></head><img src="/brand/modelviz-header-96.png"><script id="default-model-graph">{}</script></html>');
  await pack(root,output,project);
  const html=await readFile(join(root,"index.html"),"utf8");
  const manifest=await readFile(join(output,"publication.json"));
  assert(html.includes(sha256Of(manifest)) && html.includes('name="modelviz-logo"') && html.includes('name="modelviz-graph"'));
  const {objects}=JSON.parse(manifest);
  assert.equal(objects.length,files.length+2);
  const config=JSON.parse(await readFile(join(base,"config.json")));
  for(const name of files){
    await assert.rejects(readFile(join(root,name)),{code:"ENOENT"});
    const route=config.routes.find(rule=>rule.src && new RegExp(rule.src).test("/"+name));
    assert.equal(route.status,307);
    assert.equal(route.headers.Location,objects.find(item=>item.sha256===sha256Of(name)).url);
  }
  assert.equal(await readFile(join(root,"models/local.onnx"),"utf8"),"models/local.onnx");
  const pin="1".repeat(40);
  await assert.rejects(renderWorker("main"));
  const source=await renderWorker(pin);
  assert(source.includes("modelviz.yml@"+pin) && source.includes("claims.repository_id !== \"1238743750\""));
  const {serve}=await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
  const stored=new Map();
  const bucket={head:key=>stored.get(key),put(key,bytes,{onlyIf,sha256,httpMetadata}){
    assert.equal(onlyIf.get("if-none-match"),"*");
    if(stored.has(key))return null;
    const value={size:bytes.byteLength,httpMetadata,checksums:{sha256:Buffer.from(sha256,"hex")}};
    stored.set(key,value);
    return value;
  }};
  for(const item of objects){
    validateAddress(item,project);
    assert(!item.key.includes("private") && !item.key.includes("local.onnx"));
    const bytes=await readFile(join(output,item.key));
    assert.equal(sha256Of(bytes),item.sha256);
    const req=()=>new Request(project.publisher+"/"+item.key,{method:"PUT",body:bytes,
      headers:{"Content-Length":String(item.size),"Content-Type":item.contentType,"X-Asset-SHA256":item.sha256,Authorization:"Bearer test"}});
    assert.equal((await serve(req(),bucket)).status,401);
    for(const code of [201,204])assert.equal((await serve(req(),bucket,()=>true)).status,code);
  }
});

test("the entire publication must match before any static copy is removed",async t=>{
  const {redirectCopies}=await import("../r2-prebuilt/redirect-copies.mjs");
  const base=await mkdtemp(join(tmpdir(),"matching-"));
  t.after(()=>rm(base,{recursive:true,force:true}));
  const root=join(base,"static"), directory=join(base,"cdn");
  await mkdir(root);
  await writeFile(join(base,"config.json"),JSON.stringify({version:3}));
  const copies=[];
  for(const source of ["one.png","two.png"]){
    const sha256=sha256Of(source), key="site-assets/"+sha256+"/"+source;
    await mkdir(dirname(join(directory,key)),{recursive:true});
    await writeFile(join(directory,key),source);
    await writeFile(join(root,source),source);
    copies.push({source,sha256,key,url:project.cdn+"/"+key+"?v="+sha256});
  }
  const run=()=>redirectCopies(root,directory,project.cdn,copies);
  const last=copies.at(-1), url=last.url;
  last.url="https://example.org/file";
  await assert.rejects(run,/Unexpected public address/);
  last.url=url;
  await writeFile(join(directory,last.key),"stale");
  await assert.rejects(run,/Changed copy/);
  assert.equal(await readFile(join(root,"one.png"),"utf8"),"one.png");
});
