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
