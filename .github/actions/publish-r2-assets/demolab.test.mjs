import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {serve} from "./demolab-worker.mjs";

test("DemoLab publisher rejects unapproved files and never overwrites public bytes",async()=>{
  const data="fixture", digest=createHash("sha256").update(data).digest("hex");
  const objects=new Map();
  const bucket={
    async head(key){return objects.get(key);},
    async put(key,bytes,options){
      assert.equal(options.onlyIf.get("if-none-match"),"*");
      if(objects.has(key))return null;
      const item={size:bytes.byteLength,httpMetadata:options.httpMetadata,checksums:{sha256:Buffer.from(options.sha256,"hex")}};
      objects.set(key,item);
      return item;
    }
  };
  const send=async(path,type,method="PUT",valid=true,body=data)=>{
    const request=new Request("https://worker.example/site-assets/"+digest+"/"+path,{method,body,
      headers:{"Content-Length":String(body.length),"Content-Type":type,Authorization:"Bearer fixture"}});
    return (await serve(request,bucket,async()=>valid)).status;
  };
  assert.equal(await send("catalog.js","text/javascript","PUT",false),401);
  assert.equal(await send("catalog.js","text/javascript","DELETE"),405);
  assert.equal(await send("catalog.js","text/javascript","PUT",true,"tampered"),422);
  assert.equal(await send("catalog.js","application/json"),400);
  assert.equal(await send("private.json","application/json"),400);
  for(const [name,type] of [["catalog.js","text/javascript"],["publication.json","application/json"],
    ["downloads/demo.gb","application/octet-stream"],["sources/demo.zip","application/zip"],
    ["hero/demo.mp4","video/mp4"],["stills/demo.jpg","image/jpeg"]]){
    assert.equal(await send(name,type),201);
    assert.equal(await send(name,type),204);
    const stored=objects.get("site-assets/"+digest+"/"+name);
    assert.equal(stored.httpMetadata.contentDisposition,
      /^(downloads|sources)/.test(name)?'attachment; filename="'+name.split("/")[1]+'"':undefined);
  }
  assert.equal(objects.size,6);
});

import {verifyVite, readGalleryManifest} from "../release-audit/verify/pages.mjs";
import {publicReleaseAsset, sha256Of} from "./assets.mjs";

test("the gallery requires all four exact responses and a digest-bound manifest",async()=>{
  const origin="https://demolab.tsilva.eu",prefix="https://assets-demolab.tsilva.eu";
  const objects=["catalog.js","hero.js","app.js","style.css"].map(name=>{
    const sha256=sha256Of(name);
    return {...publicReleaseAsset("/"+name,sha256,prefix),sha256};
  });
  const raw=JSON.stringify({objects});
  const manifest=publicReleaseAsset("/publication.json",sha256Of(raw),prefix).url;
  const refs=objects.map(o=>o.url),deployment="gha-89-1";
  const read=url=>readGalleryManifest(url,async()=>new Response(raw,{headers:{"access-control-allow-origin":origin}}));
  const log=refs.flatMap((url,requestId)=>[
    {method:"Network.responseReceived",params:{requestId,response:{url,status:200,
      mimeType:requestId===3?"text/css":"text/javascript"}}},
    {method:"Network.loadingFinished",params:{requestId}},
  ]);
  const input={origin,prefix,manifest,refs,deployment,log,read,
    html:'<html data-dpl-id="'+deployment+'"><meta name="release-manifest" content="'+manifest+'">'};
  await verifyVite(input);
  await assert.rejects(verifyVite({...input,deployment:"gha-88-1"}));
  await assert.rejects(verifyVite({...input,refs:refs.slice(1)}));
  await assert.rejects(verifyVite({...input,log:log.slice(2)}));
  await assert.rejects(read(manifest.replace("demolab","riftburn")));
  await assert.rejects(verifyVite({...input,log:[...log,{method:"Network.requestWillBeSent",
    params:{requestId:11,request:{url:origin+"/app.js"}}}]}));
});

import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {assetLimit, immutableCacheControl} from "./assets.mjs";
import {makeHandoff} from "../r2-prebuilt/asset-handoff.mjs";
import {publishSiteAssets} from "./publish.mjs";

const repo = "tsilva/demolab";
const cdn = "https://assets-demolab.tsilva.eu";
const publisher = "https://worker.example";
const video = "original recording";
const hash = sha256Of(video);
const asset = {...publicReleaseAsset("/hero/demo.recordings-2026-12-17.mp4", hash, cdn),
  contentType:"video/mp4", sha256:hash, size:video.length, cacheControl:immutableCacheControl};
const target = "https://release-assets.githubusercontent.com/github-production-release-asset/1497743468/abcd";
const redirect = (url=target) => Response.redirect(url,302);

test("only authenticated imports from the exact release and repository are accepted", async () => {
  const request = (read, headers={}, valid=true, key=asset.key) => serve(
    new Request(publisher+"/"+key,{method:"PUT",headers:{
      Authorization:"Bearer fixture","X-DemoLab-Import-Size":String(asset.size),
      "Content-Type":"video/mp4","X-Asset-SHA256":hash,...headers}}), {}, async()=>valid, read);
  assert.equal((await request(assert.fail,{},false)).status,401);
  assert.equal((await request(assert.fail,{"X-DemoLab-Import-Size":"512000001"})).status,413);
  assert.equal((await request(assert.fail,{"X-Asset-SHA256":"0".repeat(64)})).status,400);
  assert.equal((await request(assert.fail,{},true,asset.key.replace("recordings","other"))).status,400);
  assert.equal(assetLimit(repo,asset.key,asset.contentType),512000000);
  assert.equal(assetLimit("tsilva/scummweb",asset.key,asset.contentType),16*1024*1024);
  assert.equal(assetLimit(repo,asset.key,"text/javascript"),16*1024*1024);
  for (const url of [target.replace("1497743468","1"), target.replace(".com/",".com.example/"), target.replace("https:","http:")]) {
    let count=0;
    assert.equal((await request(async()=>{count++;return redirect(url);})).status,502);
    assert.equal(count,1);
  }
  for(const response of [redirect(),new Response("bad",{headers:{"Content-Length":"3"}})]) {
    assert.equal((await request(async url=>url===target?response:redirect())).status,502);
  }
});

test("manifest-only recordings stream into checksum-bound R2 writes and are reused",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"demolab-import-"));
  const old=process.env.GITHUB_REPOSITORY;
  t.after(async()=>{
    if(old===undefined)delete process.env.GITHUB_REPOSITORY;else process.env.GITHUB_REPOSITORY=old;
    await rm(dir,{recursive:true,force:true});
  });
  const root=join(dir,"root"),out=join(dir,"out");
  await mkdir(root);
  const items=[asset,{...publicReleaseAsset("/hero/other.recordings-2026-12-17.mp4",hash,cdn),
    sha256:hash,contentType:"video/mp4",cacheControl:immutableCacheControl,size:asset.size}];
  const manifest=JSON.stringify({objects:items});
  await writeFile(join(root,"publication.json"),manifest);
  process.env.GITHUB_REPOSITORY=repo;
  assert.equal((await makeHandoff(root,out,null,false)).bytes,0);
  const data=new Map();
  let downloads=0;
  const bucket={
    head:key=>data.get(key),
    async put(key,body,options) {
      assert.equal(options.onlyIf.get("if-none-match"),"*");
      assert.ok(!data.has(key));
      if(key.endsWith(".mp4"))assert.ok(body instanceof ReadableStream);
      const bytes=Buffer.from(await new Response(body).arrayBuffer());
      assert.equal(sha256Of(bytes),options.sha256);
      const object={size:bytes.length,httpMetadata:options.httpMetadata,checksums:{sha256:Buffer.from(options.sha256,"hex")}};
      data.set(key,object);
      return object;
    }
  };
  const read=async(url,options)=>{
    assert.equal(options.redirect,"manual");
    assert.equal(new Headers(options.headers).has("authorization"),false);
    if(url===target){downloads++;return new Response(video,{headers:{"Content-Length":String(video.length)}});}
    assert.ok(["demo","other"].some(id=>url==="https://github.com/tsilva/demolab/releases/download/recordings-2026-12-17/"+id+".mp4"));
    return redirect();
  };
  const send=(url,options)=>{
    const headers=new Headers(options.headers);
    headers.set("Content-Length",String(options.body?.length??0));
    return serve(new Request(url,{...options,headers}),bucket,async token=>token==="fixture",read);
  };
  const publish=incremental=>publishSiteAssets(out,{repository:repo,cdn,publisher},sha256Of(manifest),send,
    async()=>"fixture",{mode:"storage",incremental});
  assert.equal((await publish(false)).uploaded,2);
  assert.equal((await publish(true)).reused,2);
  assert.equal(downloads,2);
  data.get(asset.key).size++;
  await assert.rejects(publish(true),/409/);
});
