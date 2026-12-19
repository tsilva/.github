import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, mkdir, writeFile, readFile, rm} from "node:fs/promises";
import {join,dirname} from "node:path";
import {tmpdir} from "node:os";
import {pack,files} from "./package.mjs";
import {renderWorker} from "./worker.mjs";
import {projectFor} from "../publish-r2-assets/projects.mjs";
import {sha256Of,assetLimit,viteAddress} from "../publish-r2-assets/assets.mjs";
import {validateAddress} from "../publish-r2-assets/publish.mjs";

const env={GITHUB_REPOSITORY:"tsilva/embeddingviz",GITHUB_REPOSITORY_ID:"1228841811",
  GITHUB_EVENT_NAME:"workflow_run",GITHUB_WORKFLOW_REF:"tsilva/embeddingviz/.github/workflows/production-delivery.yml@refs/heads/main",
  GITHUB_REF:"refs/heads/main",GITHUB_RUN_ID:"23",GITHUB_RUN_ATTEMPT:"1",GITHUB_SHA:"a".repeat(40)};
const project=projectFor(env);
const wasm="ort-wasm-simd-threaded.asyncify-CxOG5pUO.wasm";
test("EmbeddingViz keeps the relative worker graph, PDF module and WASM together",async t=>{
  const root=await mkdtemp(join(tmpdir(),"embeddingviz-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const output=join(root,"output");
  const paths=files.map(name=>"brand/web-seo/"+name);
  const assets=["index-abcdefgh.js","index-abcdefgh.css","embeddings.worker-abcdefgh.js",
    "reductions.worker-abcdefgh.js","pdf.worker-abcdefgh.mjs",wasm];
  for(const name of [...paths,...assets.map(a=>"assets/"+a)]){
    const path=join(root,name);
    await mkdir(dirname(path),{recursive:true});
    await writeFile(path,name);
  }
  await writeFile(join(root,"index.html"),'<html data-dpl-id="gha-23-1"><head>'+
    paths.map(name=>'<link href="./'+name+'">').join("")+
    '<link href="./assets/index-abcdefgh.css"></head><div id="root"></div><script src="./assets/index-abcdefgh.js"></script>');
  await pack(root,output,project);
  const html=await readFile(join(root,"index.html"),"utf8");
  const manifest=await readFile(join(output,"publication.json"));
  assert(html.includes(sha256Of(manifest)));
  assert(!html.includes('"./assets/'));
  const {objects}=JSON.parse(manifest);
  assert.equal(objects.length,assets.length+paths.length);
  assert.equal(new Set(objects.filter(o=>o.key.includes("/vite/")).map(o=>dirname(o.key))).size,1);
  for(const item of objects){
    validateAddress(item,project);
    assert.equal(item.sha256,sha256Of(await readFile(join(output,item.key))));
  }
});

test("only EmbeddingViz's ONNX runtime can exceed 16 MiB",async()=>{
  const key="site-assets/vite/"+"b".repeat(64)+"/assets/"+wasm;
  assert.equal(assetLimit(project.repository,key,"application/wasm"),32*1024**2);
  assert.equal(assetLimit("tsilva/modelviz",key,"application/wasm"),16*1024**2);
  assert.throws(()=>viteAddress(key,"e".repeat(64),{...project,repository:"tsilva/modelviz"}));
  assert.throws(()=>projectFor({...env,GITHUB_EVENT_NAME:"workflow_dispatch"}));
  assert.throws(()=>projectFor({...env,GITHUB_REPOSITORY_ID:"1238743750"}));
  const code=await renderWorker("e".repeat(40));
  assert(code.includes("workflows/embeddingviz-delivery.yml@"+"e".repeat(40)));
  const {serve}=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
  const request=(body)=>new Request(project.publisher+"/verify",{method:"POST",
    headers:{authorization:"Bearer synthetic","content-length":String(body.length)},body});
  const check=(key,size)=>serve(request(JSON.stringify([{key,size,sha256:"c".repeat(64),contentType:"application/wasm"}])),
    {head:async()=>null},()=>true);
  assert.equal((await check(key,26861777)).status,200);
  assert.equal((await check(key,32*1024**2+1)).status,400);
  assert.equal((await check(key.replace(wasm,"other-abcdefgh.wasm"),1)).status,400);
  assert.equal((await serve(request("[]"),{},()=>false)).status,401);
});

test("the release browser requires the matching EmbeddingViz bundles and release",async()=>{
  const {verifyVite}=await import("../release-audit/verify/pages.mjs");
  const prefix=project.cdn;
  const objects=["js","css"].map(ext=>viteAddress("site-assets/vite/"+sha256Of("group")+"/assets/index-Abcd1234."+ext,sha256Of(ext),project));
  for (const o of objects)o.sha256=o.url.split("?v=")[1];
  const body=JSON.stringify({objects});
  const digest=sha256Of(body);
  const manifest=prefix+"/site-assets/"+digest+"/publication.json?v="+digest;
  const refs=[...objects.map(o=>o.url),"https://www.googletagmanager.com/gtag/js?id=G-H6E3NG7PP5"];
  const log=objects.flatMap(({url,contentType:mimeType},requestId)=>[
    {method:"Network.responseReceived",params:{requestId,response:{url,status:200,mimeType}}},
    {method:"Network.loadingFinished",params:{requestId}}
  ]);
  const input={origin:project.site,prefix,manifest,refs,log,read:async()=>body,deployment:"gha-23-1",
    html:'<html data-dpl-id="gha-23-1"><meta content="'+manifest+'">'};
  await verifyVite(input);
  await assert.rejects(verifyVite({...input,log:log.slice(2)}));
  await assert.rejects(verifyVite({...input,refs:[...refs,project.site+"/assets/other.js"]}));
  await assert.rejects(verifyVite({...input,deployment:"gha-22-1"}));
});
