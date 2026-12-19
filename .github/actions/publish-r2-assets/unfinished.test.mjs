import test from "node:test";
import assert from "node:assert/strict";
import {realpath,mkdtemp,readFile,rm,symlink,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {publisher} from "./unfinished/worker.mjs";
import {collect} from "./unfinished/build.mjs";
import {bundleType,protectedSites,validateBundle} from "./unfinished/policy.mjs";
import {validateAddress} from "./publish.mjs";
import {sha256Of} from "./assets.mjs";
import {verifyRoutes} from "../r2-prebuilt/protected/check.mjs";

test("the public dependency set omits unrelated files and binds relative modules", async t=>{
  const root=await mkdtemp(join(await realpath(tmpdir()),"protected-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const project=protectedSites.get("1427252678");
  const index=join(root,"index.html");
  await writeFile(index,'<head><link href="/style.css"><script src="/app.js"></script></head>');
  for(const name of ["hosted.js","app.js.map","server.js","bootstrap.json","style.css"]) await writeFile(join(root,name),"fixture");
  await writeFile(join(root,"app.js"),"import('./hosted.js')");
  const items=await collect(root,join(root,"out"),project);
  assert.equal(items.length,3);
  assert((await readFile(index,"utf8")).includes(items[0].url));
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
