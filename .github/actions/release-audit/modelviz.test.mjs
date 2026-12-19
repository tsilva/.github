import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {verifyVite,readModelVizManifest,checkPages,navigationConfig} from "./verify/pages.mjs";

const origin="https://modelviz.tsilva.eu";
const prefix="https://assets-modelviz.tsilva.eu";
const deployment="gha-12-1";
const analytics="https://www.googletagmanager.com/gtag/js?id=G-JV1DRFZCL6";
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const key="site-assets/vite/"+sha("group")+"/assets/index-AbCd1234.js";
const url=prefix+"/"+key+"?v="+sha("source");
const style="@media(width<600px){body{margin:0}}";
const cssKey="site-assets/vite/"+sha("group")+"/assets/index-AbCd1234.css";
const bytes=JSON.stringify({objects:[{key,url,sha256:sha("source")},
  {key:cssKey,url:prefix+"/"+cssKey+"?v="+sha(style),sha256:sha(style),contentType:"text/css"}]});
const manifest=prefix+"/site-assets/"+sha(bytes)+"/publication.json?v="+sha(bytes);

test("ModelViz validates the canonical public manifest, digest and CORS",async()=>{
  const read=(body,headers={},status=200)=>readModelVizManifest(manifest,async(href,opts)=>{
    assert.equal(href,manifest);
    assert.equal(opts.headers.Origin,origin);
    assert.equal(opts.redirect,"error");
    assert(opts.signal);
    return new Response(body,{status,headers:{"access-control-allow-origin":origin,...headers}});
  });
  assert.equal(await read(bytes),bytes);
  await assert.rejects(read(bytes+" "));
  await assert.rejects(read(bytes,{"access-control-allow-origin":"*"}));
  await assert.rejects(read(bytes,{"cf-mitigated":"challenge"}));
  await assert.rejects(read(bytes,{"set-cookie":"id=1"}));
  await assert.rejects(read(bytes,{},302));
  let requested=false;
  await assert.rejects(readModelVizManifest(manifest.replace(prefix,origin),()=>{requested=true}));
  assert.equal(requested,false);
});

test("only the configured analytics tag may be blocked on ModelViz",async()=>{
  assert(navigationConfig({settings:{}},true).settings.blockedUrlPatterns.includes("https://www.googletagmanager.com/gtag/js*"));
  const log=[
    {method:"Network.responseReceived",params:{requestId:"entry",response:{url,status:200,mimeType:"text/javascript"}}},
    {method:"Network.loadingFinished",params:{requestId:"entry"}}
  ];
  const html='<html data-dpl-id="'+deployment+'"><meta content="'+manifest+'"><style>'+style+'</style>';
  const input={origin,html,deployment,manifest,prefix,log,refs:[url,analytics],read:async()=>bytes};
  await verifyVite(input);
  for(const delta of [{html:html.replace(style,"body{}")},{html:html.replace(style,"")},{log:[]},{log:log.slice(0,1)},{refs:[analytics]},
      {refs:[url,analytics+"-other"]},{refs:[url,origin+"/extra.js"]},{read:async()=>bytes+" "}])
    await assert.rejects(verifyVite({...input,...delta}));
});

test("hosted ModelViz navigation verifies the already promoted release",
  {skip:process.env.MODELVIZ_PUBLIC_PROBE!=="true",timeout:120000},async()=>{
    await checkPages([new URL(origin+"/")],prefix,"gha-50478227186-1",true);
  });

test("only confirmed challenges allow a separate public read with the same checks",async()=>{
  const challenge=async()=>new Response(null,{status:403,headers:{"cf-mitigated":"challenge"}});
  const observe=async()=>new Response(bytes,{headers:{"access-control-allow-origin":origin}});
  assert.equal(await readModelVizManifest(manifest,challenge,observe),bytes);
  await assert.rejects(readModelVizManifest(manifest,async()=>new Response(null,{status:403}),observe));
  await assert.rejects(readModelVizManifest(manifest,challenge,async()=>new Response(bytes)));
  await assert.rejects(readModelVizManifest(manifest,challenge,async()=>new Response(bytes+" ",{headers:{"access-control-allow-origin":origin}})));
});
