import {test} from "node:test";
import assert from "node:assert/strict";
import {assetLimit, nextAddress} from "./assets.mjs";
import {renderWorker} from "./next-worker.mjs";

const hash = "a".repeat(64);
const repo = "tsilva/llame";

test("the larger allowance is specific to the LLAME asyncify binary", async () => {
  const wasm = "site-assets/" + hash + "/onnxruntime/ort-wasm-simd-threaded.asyncify.wasm";
  const type = "application/wasm";
  assert.equal(assetLimit(repo,wasm,type), 24 * 1024 ** 2);
  for (const [name,key,mime] of [
    ["tsilva/aigrounds",wasm,type], [repo,wasm+".map",type],
    [repo,wasm,"text/javascript"], [repo,wasm.replace(".asyncify",""),type],
  ]) assert.equal(assetLimit(name,key,mime), 16 * 1024 ** 2);
  const pin = "f".repeat(40);
  const worker = await renderWorker("llame",pin);
  assert.ok(worker.includes("next-release.yml@" + pin));
  assert.ok(worker.includes("1174573273") && !worker.includes("yomiru"));
  assert.equal(worker.match(/assetLimit\("tsilva\/llame"/g).length,2);
  assert.ok(!worker.includes("bucket.delete"));
  assert.ok(!(await renderWorker("aigrounds",pin)).includes("assetLimit("));
});

test("only LLAME accepts bundled KaTeX fonts and each carries its byte digest", async () => {
  const project = {repository:repo, allowNext:true, deploymentId:"gha-1-1", cdn:"https://assets-llame.tsilva.eu"};
  const source = await renderWorker("llame","a".repeat(40));
  const worker = await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
  for (const ext of ["woff","woff2","ttf"]) {
    const key = "site-assets/next/_next/static/media/KaTeX_AMS-Regular.10y3kupq4t663."+ext;
    const asset = nextAddress(key, hash, project);
    assert.equal(asset.contentType,"font/"+ext);
    assert.equal(worker.nextType(key),asset.contentType);
    assert.equal(asset.url,project.cdn+"/"+key+"?v="+hash);
    assert.throws(()=>nextAddress(key,hash,{...project,repository:"tsilva/aigrounds"}));
    assert.equal(worker.nextType(key+".map"),null);
  }
});

test("the exported client, worker and ONNX dependencies must agree", async () => {
  const {checkInference} = await import("../r2-prebuilt/package.mjs");
  const {mkdtemp, mkdir, writeFile, rm} = await import("node:fs/promises");
  const {tmpdir} = await import("node:os");
  const root = await mkdtemp(tmpdir()+"/worker-");
  try {
    const objects = ["llame-inference/worker.js", "onnxruntime/ort-wasm-simd-threaded.asyncify.mjs",
      "onnxruntime/ort-wasm-simd-threaded.asyncify.wasm", "next/chunk.js"].map(name =>
      ({key:"site-assets/"+name,url:"https://cdn.example/"+name+"?v="+hash}));
    const [worker,js,wasm,app] = objects;
    for(const dir of ["llame-inference","next"]) await mkdir(root+"/site-assets/"+dir,{recursive:true});
    await writeFile(root+"/"+app.key,worker.url);
    await writeFile(root+"/"+worker.key,js.url+" "+wasm.url);
    await checkInference(root,objects);
    await writeFile(root+"/"+app.key,worker.url.slice(0,-1));
    await assert.rejects(checkInference(root,objects),/application/);
    await writeFile(root+"/"+worker.key,js.url);
    await assert.rejects(checkInference(root,objects),/wasm/);
  } finally { await rm(root,{recursive:true}); }
});

test("the registered LLAME module checks authorized batches against the destination bucket", async () => {
  const {build} = await import("./build-worker.mjs");
  const source = await build("llame-site-asset-publisher");
  const {serve} = await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
  const wasm = {key:"site-assets/"+hash+"/onnxruntime/ort-wasm-simd-threaded.asyncify.wasm",
    contentType:"application/wasm",size:24*1024**2,sha256:hash};
  const js = {key:"site-assets/next/_next/static/chunks/12345678.js",
    contentType:"text/javascript",size:7,sha256:hash};
  const read = [];
  const verify = (items,stored=null,allow=true) => {
    const body = JSON.stringify(items);
    const req = new Request("https://example.org/verify",{method:"POST",body,
      headers:{"Content-Length":String(Buffer.byteLength(body)),Authorization:"Bearer fixture"}});
    return serve(req,{head:async key=>{read.push(key);return stored}},async token=>allow && token==="fixture");
  };
  assert.equal((await verify([js],null,false)).status,401);
  assert.equal((await verify([{...js,size:16*1024**2+1}])).status,400);
  assert.equal((await verify([{...wasm,size:wasm.size+1}])).status,400);
  assert.deepEqual(read,[]);
  assert.deepEqual(await (await verify([js,wasm])).json(),{checked:2,missing:[0,1]});
  assert.deepEqual(read,[js.key,wasm.key]);
  assert.equal((await verify([js],{size:js.size,httpMetadata:{contentType:"text/plain"}})).status,409);
});
