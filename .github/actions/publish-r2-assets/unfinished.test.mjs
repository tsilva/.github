import test from "node:test";
import assert from "node:assert/strict";
import {realpath,mkdir,mkdtemp,readFile,rm,symlink,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {publisher} from "./unfinished/worker.mjs";
import {collect,documentRoot} from "./unfinished/build.mjs";
import {bundleType,protectedSites,validateBundle} from "./unfinished/policy.mjs";
import {validateAddress} from "./publish.mjs";
import {sha256Of} from "./assets.mjs";
import {verifyRoutes} from "../r2-prebuilt/protected/check.mjs";

test("only Python documents are bound before packaging",async()=>{
  const workflow=await readFile(new URL("../../workflows/broker-prebuilt.yml",import.meta.url),"utf8");
  const early=workflow.indexOf("- id: early-files");
  const build=workflow.indexOf("- name: Build the deployment artifact");
  const late=workflow.indexOf("- id: public-files");
  assert(early>0 && early<build && build<late);
  for(const [id,p] of protectedSites) {
    const source=documentRoot("/app",p.repository);
    const expected={"tsilva/tubescribe":"src/tubescribe/dashboard_assets",
      "tsilva/waldofinder":"src/waldofinder/static"}[p.repository];
    assert.equal(source,join("/app",expected ?? ".vercel/output/static"));
    assert.equal(workflow.slice(early,build).includes('"'+id+'"'),!!expected);
    assert.equal(workflow.slice(late,workflow.indexOf("- id: protected-assets",late)).includes('"'+id+'"'),!expected);
  }
});

test("the public dependency set omits unrelated files and binds relative modules", async t=>{
  const root=await mkdtemp(join(await realpath(tmpdir()),"protected-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const project=protectedSites.get("1427252678");
  const index=join(root,"index.html");
  await writeFile(index,'<head><link href="/style.css"><script src="/app.js"></script></head>');
  for(const name of ["hosted.js","app.js.map","server.js","bootstrap.json","style.css"]) await writeFile(join(root,name),"fixture");
  await writeFile(join(root,"app.js"),"import('./hosted.js')");
  await assert.rejects(collect(root,join(root,"bad"),project),/hosted module preload/);
  const html=await readFile(index,"utf8");
  await writeFile(index,html.replace("</head>",'<link rel="modulepreload" href="/hosted.js"></head>'));
  const items=await collect(root,join(root,"out"),project);
  assert.equal(items.length,3);
  const bound=await readFile(index,"utf8");
  assert(items.every(item=>bound.includes(item.url)));
  for (const item of items) validateAddress(item,project);
  validateBundle(items,project);
  assert.throws(()=>validateBundle(items.slice(1),project));
  assert.throws(()=>validateAddress({...items[0],url:project.site},project));
  await rm(join(root,"hosted.js"));
  await symlink("server.js",join(root,"hosted.js"));
  await assert.rejects(collect(root,join(root,"out2"),project),/symlink/);
});

test("protected brokers publish only their own approved dependencies",async()=>{
  const digest=sha256Of("file");
  const prefix="site-assets/bundle/"+digest+"/";
  const pin="b".repeat(40);
  for(const [id,p] of [...protectedSites,["1317499522",{repository:"tsilva/reshoot",allowNext:true}]]) {
    const name=p.repository.slice(7);
    const code=await publisher(name,pin);
    assert(code.includes(id) && code.includes(p.repository) && code.includes("Production") &&
      code.includes((name==="reshoot" ? "broker-next" : "broker-sentry")+".yml@"+pin));
    const worker=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
    const put=async(key,type,allowed=true)=>worker.serve(new Request("https://example.test/"+key,{
      method:"PUT",body:"file",headers:{Authorization:"Bearer fixture","Content-Length":"4",
        "Content-Type":type,"X-Asset-SHA256":digest},
    }),{head:async()=>({size:4,httpMetadata:{contentType:type,cacheControl:"public, max-age=31536000, immutable"},checksums:{sha256:Buffer.from(digest,"hex")}}),put:async(k,b,opt)=>({size:4,httpMetadata:opt.httpMetadata,checksums:{sha256:Buffer.from(digest,"hex")}})},async()=>allowed);
    for(const key of [prefix+"app.js.map",prefix+"index.html",prefix+"data.json","site-assets/"+digest+"/server.js"]) {
      assert([400,404].includes((await put(key,"text/javascript")).status));
    }
    const key=p.allowNext ? "site-assets/next/_next/static/chunks/12345678.css" : prefix+
      (["bodybeat","biginjapan"].includes(name)?"assets/index-aaaaaaaa.css":
      ["shelfer","scummbench"].includes(name)?"styles.css":"style.css");
    assert.equal((await put(key,"text/css",false)).status,401);
    assert.equal((await put(key,"text/css")).status,201);
    if(name==="biginjapan") assert.equal(bundleType(p.repository,prefix+"assets/index-abcd1234.js"),null);
    if(name==="bodybeat") assert.equal(bundleType(p.repository,prefix+"models/movenet/model.json"),"application/json");
    if(name==="paperclean-web") assert.equal((await put("site-assets/next/_next/static/media/paperclean-mark.abcdef12.png","image/png")).status,201);
    const probe=cache=>verifyRoutes(p.site,[p.site],["/"],async url=>new Response(null,{status:302,headers:{
      location:"https://vercel.com/sso-api?url="+encodeURIComponent(url),"cache-control":"no-store","cf-cache-status":cache,
    }}));
    if(p.site) {
      await probe("DYNAMIC");
      await assert.rejects(probe("HIT"),/Cached protected/);
    }
  }
  await assert.rejects(publisher("unknown",pin));
  await assert.rejects(publisher("bodybeat","main"));
});

test("Each protected Sentry caller verifies assets before staging the sealed package", async()=>{
  const workflow=async name=>readFile(new URL("../../workflows/broker-"+name+".yml",import.meta.url),"utf8");
  const build=await workflow("prebuilt");
  assert.match(build,/package:\n +value: .*jobs\.deliver\.outputs\.package/);
  const original=build.split("\n  stage:\n")[1];
  const ids = JSON.stringify([...protectedSites.keys()].sort());
  const list = job => JSON.stringify(JSON.parse(job.match(/contains\(fromJSON\('([^']*1334242277[^']*)'/)[1]).sort());
  assert.equal(list(original),ids);
  assert(original.includes("!contains(fromJSON('[\"1334242277") && original.includes("needs.deliver.outputs.manifest == ''"));
  const sentry=await workflow("sentry");
  const [assets,after]=sentry.split("\n  assets:\n")[1].split("\n  verified-stage:\n");
  assert(assets.includes("1334242277") && assets.includes("verify-public") &&
    assets.includes(".publicChecks == .assets") && assets.includes("r2-prebuilt/protected"));
  const [stage,promote]=after.split("\n  promote:\n");
  assert(stage.includes("needs: [stage, assets]") && list(stage)===ids &&
    stage.includes("needs.assets.outputs.receipt != ''") && stage.includes("operation: stage"));
  for(const key of ["package","previous","manifest"])
    assert(stage.includes("needs.stage.outputs."+key));
  assert(promote.includes("needs.verified-stage.result == 'success'") &&
    promote.includes("&& needs.verified-stage.result == 'skipped'") &&
    promote.includes("needs.assets.result == 'success'") && promote.includes("needs.upload.result == 'success'"));
  for(const key of ["deployment","digest"]) {
    assert(promote.includes("needs.verified-stage.outputs."+key+" != ''"));
    assert(promote.includes("needs.verified-stage.outputs."+key+" || needs.stage.outputs."));
  }
});

test("the signed-out probe depends on successful promotion, including after optional skips", async()=>{
  const workflow=await readFile(new URL("../../workflows/broker-sentry.yml",import.meta.url),"utf8");
  const check=workflow.split("\n  protection:\n")[1];
  assert.match(check,/^    needs: \[promote, observe-results\]\n/);
  const observe=workflow.split("\n  observe-results:\n")[1].split("\n  protection:\n")[0];
  assert.match(observe,/needs: \[promote, stage, refresh-results\]/);
  assert(observe.includes("needs.refresh-results.result == 'success'"));
  assert.match(observe,/needs\.promote\.result == 'success' &&\s+github.repository_id == '1453828526'/);
  assert(observe.includes("SCUMMBENCH_PHASE: after") && observe.includes("id-token: write"));
  assert(!check.includes("id-token:") && check.includes('test "$OBSERVATION" = success'));
  assert.equal(workflow.split("SCUMMBENCH_MANIFEST: ${{ needs.stage.outputs.manifest }}").length, 3);
  const allowlist=check.match(/if: >-\s+!cancelled\(\) && inputs\.promote && needs\.promote\.result == 'success' &&\s+contains\(fromJSON\('([^']+)'\), github\.repository_id\)\n/);
  assert(allowlist);
  assert.deepEqual(JSON.parse(allowlist[1]).sort(),[...protectedSites.keys()].sort());
  assert(check.includes("uses: $/.github/actions/r2-prebuilt/protected"));
  assert(!check.includes("continue-on-error"));
});

test("version model URLs with the immutable graph and QR imports with the file digest", async t=>{
  const {bundleURL}=await import("./unfinished/policy.mjs");
  const project=protectedSites.get("1428799442");
  const id="c".repeat(64),sha256="b".repeat(64);
  for(const name of ["hands/vision_wasm_internal.wasm","hands/vision_wasm_nosimd_internal.wasm",
    "hands/hand_landmarker.task","movenet/model.json","movenet/group1-shard1of2.bin","movenet/group1-shard2of2.bin"]) {
    const key="site-assets/bundle/"+id+"/models/"+name;
    const url=bundleURL(project,key,sha256);
    assert.equal(url,project.cdn+"/"+key+"?v="+id);
    const item={url,key,sha256,size:10,cacheControl:"",contentType:bundleType(project.repository,key)};
    validateAddress(item,project);
    for(const bad of [url.split("?")[0],url+"&v="+id,url.replace("?v="+id,"?v="+sha256)])
      assert.throws(()=>validateAddress({...item,url:bad},project));
  }
  const qr=protectedSites.get("1399606887");
  const root=await mkdtemp(join(await realpath(tmpdir()),"module-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,"qr.mjs"),"export default 1");
  await writeFile(join(root,"style.css"),"html{}");
  await writeFile(join(root,"index.html"),'<head><link href="/style.css"><script src="/app.js"></script></head>');
  for(const suffix of ["","?v="+sha256]) {
    await writeFile(join(root,"app.js"),"import qrcode from './qr.mjs"+suffix+"';");
    await assert.rejects(collect(root,join(root,"bad"),qr),/Incorrect QR import/);
  }
  const version=sha256Of("export default 1");
  await writeFile(join(root,"app.js"),"import qrcode from './qr.mjs?v="+version+"';");
  const entries=await collect(root,join(root,"out"),qr);
  validateBundle(entries,qr);
  for(const item of entries) {
    validateAddress(item,qr);
    assert.equal(item.url,qr.cdn+"/"+item.key+(item.key.endsWith(".mjs") ? "?v="+version : ""));
  }
});

test("ScummBench binds both documents to one immutable graph, excluding local and mutable files",async t=>{
  const root=await mkdtemp(join(await realpath(tmpdir()),"bench-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const project=protectedSites.get("1453828526");
  await mkdir(join(root,"fonts"));
  const write=(name,text)=>writeFile(join(root,name),text);
  const page=names=>'<head><meta name="release" content="'+"a".repeat(40)+'">'+
    ["styles.css","library.css","favicon.png",...names].map(name=>name.endsWith(".js")?
      '<script src="./'+name+'"></script>':'<link href="./'+name+'">').join("")+'</head>';
  await write("index.html",page(["app.js"]));
  await write("replays.html",page(["replays.js","watch.css"]));
  for (const name of ["replays.js","stream.js","watch.js","action-overlay.js","replay-model.js","catalog.js",
    "library.js","library-query.js","watch.css","replays.css","library.css","favicon.png","fonts/inter-variable.woff2",
    "fonts/space-grotesk.woff2","spectator.js","results.json","build-info.json"]) await write(name,"fixture");
  for(const name of ["chart.js","results-model.js","live-results.js","sample-data.js"]) await write(name,"fixture");
  await write("build-info.json",JSON.stringify({commit:"a".repeat(40)}));
  await write("app.js","import './library.js'");
  await write("styles.css","src:url('./fonts/space-grotesk-ext.woff2')");
  await assert.rejects(collect(root,join(root,"bad"),project),/CSS dependency/);
  await write("fonts/space-grotesk-ext.woff2","font");
  await assert.rejects(collect(root,join(root,"bad"),project),/replays.css/);
  await write("replays.html",page(["replays.js","watch.css","replays.css"]));
  await write("build-info.json",JSON.stringify({commit:"b".repeat(40)}));
  await assert.rejects(collect(root,join(root,"bad"),project),/Unmatched page release/);
  const info=JSON.stringify({commit:"a".repeat(40)});
  await write("build-info.json",info);
  const items=await collect(root,join(root,"out"),project);
  validateBundle(items,project);
  for (const item of items) validateAddress(item,project);
  const base=new URL(".",items[0].url).href;
  for(const [doc,entry] of [["index.html","app.js"],["replays.html","replays.js"]]) {
    const html=await readFile(join(root,doc),"utf8");
    for(const name of ["styles.css","favicon.png","library.css",entry]) assert(html.includes(base+name));
    await assert.rejects(readFile(join(root,entry)),{code:"ENOENT"});
  }
  for(const name of ["results.json","build-info.json","spectator.js"]) {
    assert(!items.some(x=>x.key.endsWith("/"+name)));
    assert.equal(await readFile(join(root,name),"utf8"),name==="build-info.json" ? info : "fixture");
  }
});

test("Bodybeat keeps the worker and removes only complete, separately staged models", async t=>{
  const baseDir=await mkdtemp(join(await realpath(tmpdir()),"bodybeat-"));
  t.after(()=>rm(baseDir,{recursive:true,force:true}));
  const root=join(baseDir,"static");
  const config=join(baseDir,"config.json");
  await writeFile(config,JSON.stringify({version:3,routes:[{handle:"filesystem"}]}));
  const project=protectedSites.get("1428799442");
  const out=join(root,"out");
  for(const name of ["assets","models/hands","models/movenet","workers"])
    await mkdir(join(root,name),{recursive:true});
  const html='<head><link href="/assets/index-aaaaaaaa.css"></head>';
  const entries={
    "models/movenet/model.json":JSON.stringify({weightsManifest:[{paths:["group1-shard1of2.bin","group1-shard2of2.bin"]}]}),
    "models/movenet/group1-shard1of2.bin":"one","models/movenet/group1-shard2of2.bin":"two",
    "models/hands/vision_bundle.js":"loader","models/hands/hand_landmarker.task":"hand",
    "models/hands/vision_wasm_internal.js":"simd","models/hands/vision_wasm_internal.wasm":"binary",
    "models/hands/vision_wasm_nosimd_internal.js":"fallback","models/hands/vision_wasm_nosimd_internal.wasm":"other",
  };
  const keep={"assets/index-aaaaaaaa.css":"body{}", "models/hands/LICENSE":"license",
    "workers/hands.js":'const base="'+project.cdn+'/site-assets/bundle/";',"assets/private.js":"private"};
  const put=(name,data)=>writeFile(join(root,name),data);
  await put("index.html",html);
  for(const [name,data] of Object.entries(keep)) await put(name,data);
  await assert.rejects(collect(root,out,project),/Incomplete Bodybeat/);
  for(const [name,data] of Object.entries(entries)) await put(name,data);
  const model="models/movenet/model.json";
  await put(model,entries[model].replace("group1","other"));
  await assert.rejects(collect(root,out,project),/Unexpected MoveNet/);
  await put(model,entries[model]);
  await put("index.html",html.replace("<head>",'<head><meta name="public-assets" content="/">'));
  await assert.rejects(collect(root,out,project),/Conflicting model base/);
  await put("index.html",html);
  await put("workers/hands.js","local");
  await assert.rejects(collect(root,out,project),/hand worker CDN/);
  await put("workers/hands.js",keep["workers/hands.js"]);
  await put("blocked","file");
  await assert.rejects(collect(root,join(root,"blocked"),project),{code:"ENOTDIR"});
  const items=await collect(root,out,project,{prebuilt:true});
  const {routes}=JSON.parse(await readFile(config));
  assert.equal(routes.length,2);
  assert.equal(routes[0].headers.Location,items.find(entry=>entry.key.endsWith(".css")).url);
  await assert.rejects(readFile(join(root,"assets/index-aaaaaaaa.css")),{code:"ENOENT"});
  delete keep["assets/index-aaaaaaaa.css"];
  assert.equal(items.length,10);
  validateBundle(items,project);
  const bound=await readFile(join(root,"index.html"),"utf8");
  const base=bound.match(/<meta name="public-assets" content="([^"]+)">/)[1];
  for(const [name,data] of Object.entries(entries)) {
    const item=items.find(obj=>obj.key.endsWith("/"+name));
    validateAddress(item,project);
    assert.equal(item.url.split("?")[0],base+name);
    assert.equal(item.sha256,sha256Of(Buffer.from(data)));
    assert.equal(await readFile(join(out,item.key),"utf8"),data);
    await assert.rejects(readFile(join(root,name)),{code:"ENOENT"});
  }
  for(const [name,data] of Object.entries(keep)) assert.equal(await readFile(join(root,name),"utf8"),data);
});

test("prebuilt redirects cover only public bundle files and preserve private origin code",async t=>{
  for(const [id,entries] of [
    ["1325113680",{"assets/index-aaaaaaaa.css":"body{src:url(/assets/inter-latin-400-normal-abcdefgh.woff2)}",
      "assets/inter-latin-400-normal-abcdefgh.woff2":"font"}],
    ["1399606887",{"app.js":"import qr from './qr.mjs?v="+sha256Of("code")+"';","qr.mjs":"code","style.css":"body{}"}],
    ["1420482088",{"app.js":"import('./comparison.js')","comparison.js":"export {}","styles.css":"main{}"}],
  ]){
    const base=await mkdtemp(join(await realpath(tmpdir()),"sealed-"));
    t.after(()=>rm(base,{recursive:true,force:true}));
    const project=protectedSites.get(id), root=join(base,"static"), out=join(base,"public");
    await mkdir(join(root,"assets"),{recursive:true});
    const config=join(base,"config.json");
    await writeFile(config,JSON.stringify({version:3,routes:[{handle:"filesystem"}],overrides:{"app.js":{},"private.js":{}}}));
    for(const [name,bytes] of Object.entries(entries)) await writeFile(join(root,name),bytes);
    await writeFile(join(root,"private.js"),"private");
    const css=Object.keys(entries).find(name=>name.endsWith(".css"));
    await writeFile(join(root,"index.html"),'<head><link href="/'+css+'"><script src="/app.js"></script></head>');
    const staged=await collect(root,out,project,{prebuilt:true});
    const configAfter=JSON.parse(await readFile(config));
    assert.deepEqual(configAfter.routes.pop(),{handle:"filesystem"});
    assert.equal(configAfter.routes.length,staged.length);
    assert.equal(await readFile(join(root,"private.js"),"utf8"),"private");
    assert.deepEqual(configAfter.overrides["private.js"],{});
    for(const name of Object.keys(entries)) {
      const item=staged.find(item=>item.key.endsWith("/"+name));
      assert.equal(sha256Of(await readFile(join(out,item.key))),item.sha256);
      const route=configAfter.routes.find(rule=>new RegExp(rule.src).test("/"+name));
      assert.equal(route.headers.Location,item.url);
      assert.equal(route.status,307);
      assert(!new RegExp(route.src).test("/"+name+".map"));
      await assert.rejects(readFile(join(root,name)),{code:"ENOENT"});
    }
  }
});
