import { verifyViteAudit } from "../release-audit/browser/vite-audit.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageVite } from "./package-vite.mjs";
import { selectHandoff } from "./observe.mjs";
import { viteAddress, publicReleaseAsset, sha256Of } from "../publish-r2-assets/assets.mjs";
import { projectFor } from "../publish-r2-assets/projects.mjs";
import { serve, viteType } from "../publish-r2-assets/yomiru-worker.mjs";
import { assetPrefix, verifyVite, readRiftburnManifest } from "../release-audit/verify/pages.mjs";

const env = { GITHUB_REPOSITORY: "tsilva/yomiru", GITHUB_REPOSITORY_ID:"1462854175",
  GITHUB_REF:"refs/heads/main", GITHUB_RUN_ATTEMPT:"1", GITHUB_RUN_ID:"12", GITHUB_SHA:"a".repeat(40),
  GITHUB_WORKFLOW_REF:"tsilva/yomiru/.github/workflows/production-delivery.yml@refs/heads/main",
  GITHUB_ACTOR_ID:"26742", GITHUB_TRIGGERING_ACTOR:"tsilva", GITHUB_EVENT_NAME:"workflow_dispatch" };
const project = projectFor(env);
test("Vite publication is isolated to the owner release and Worker", async () => {
  for (const key of Object.keys(env)) assert.throws(()=>projectFor({...env,[key]:"other"}));
  const key = "site-assets/vite/" + "a".repeat(64) + "/assets/index-12345678.js";
  assert.equal(viteType(key),viteAddress(key,sha256Of("fixture"),project).contentType);
  assert.throws(()=>viteAddress(key,sha256Of("fixture"),{allowNext:true}));
  assert.equal(viteType(key+".map"),null);
  const url = project.publisher + "/" + key;
  assert.equal((await serve(new Request(url,{method:"PUT"}),{})).status,401);
  assert.equal((await serve(new Request(url,{method:"DELETE"}),{})).status,405);
  const req = new Request(url,{method:"PUT",body:"x",headers:{Authorization:"Bearer fixture",
    "Content-Length":"1","Content-Type":"text/javascript","X-Asset-SHA256":sha256Of("y")}});
  assert.equal((await serve(req,{},async()=>true)).status,422);
});
test("reject another repository's release evidence", () => {
  const item = {id:123,name:"sentry-maps-12-1.age",expired:false,size_in_bytes:124,digest:"sha256:"+"a".repeat(64),
    workflow_run:{id:12,head_sha:env.GITHUB_SHA,head_branch:"main",repository_id:1462854175,head_repository_id:1462854175}};
  const batch={artifacts:[item],total_count:1};
  assert.equal(selectHandoff(batch,env)["sentry-artifact"],"123");
  assert.equal(selectHandoff(batch,{...env,EXPECT_ASSETS:"true"}),null);
  item.workflow_run.repository_id=1194484994;
  assert.throws(()=>selectHandoff(batch,env));
});
test("package sealed relative imports and verify actual Vite responses", async t => {
  const dir=await mkdtemp(join(tmpdir(),"vite-test-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,"root");
  await mkdir(join(root,"assets"),{recursive:true});
  await writeFile(join(root,"index.html"),'<html data-dpl-id="gha-12-1"><head><script src="./assets/index-12345678.js"></script><link href="./assets/app-12345678.css">');
  for(const name of ["index-12345678.js","app-12345678.css"]) await writeFile(join(root,"assets",name),name);
  await writeFile(join(root,"fox.png"),"image");
  await writeFile(join(dir,"public.json"),JSON.stringify({"fox.png":{contentType:"image/png",
    url:publicReleaseAsset("/fox.png",sha256Of("image"),project.cdn).url}}));
  await packageVite(root,dir,project,"all");
  assert.deepEqual(await readdir(join(root,"assets")),[]);
  const html=await readFile(join(root,"index.html"),"utf8");
  const plan=await readFile(join(dir,"publication.json"),"utf8");
  const chunks=JSON.parse(plan).objects.slice(1);
  assert.match(html,/type="importmap"/);
  const log=chunks.flatMap(({url,contentType},requestId)=>[
    {method:"Network.requestWillBeSent",params:{requestId,request:{url}}},
    {method:"Network.responseReceived",params:{requestId,response:{url,status:200,mimeType:contentType}}},
    {method:"Network.loadingFinished",params:{requestId}},
  ]);
  const input={html,log,deployment:project.deploymentId,manifest:html.match(/release-manifest" content="([^"]+)/)[1],
    prefix:project.cdn,refs:chunks.map(c=>c.url),read:async()=>plan};
  for (const value of [project.cdn, project.cdn + "/"]) {
    const prefix = assetPrefix(value, "vite");
    assert.equal(prefix, "https://assets-yomiru.tsilva.eu");
    assert.equal(input.manifest, prefix + "/site-assets/" + sha256Of(plan) + "/publication.json?v=" + sha256Of(plan));
    await verifyVite({...input, prefix});
  }
  for(const change of [{log:log.slice(0,-1)},{deployment:"gha-12-2"},{read:async()=>plan+" "},
    {refs:[...input.refs,"https://other.invalid/app.js"]}]) await assert.rejects(verifyVite({...input,...change}));
});

test("Cloudflare detection is separate from application delivery and cannot replace it", async () => {
  const site = "https://yomiru.tsilva.eu";
  const injected = site + "/cdn-cgi/challenge-platform/scripts/jsd/main.js?ray=example";
  const refs = [site + "/assets/index-12345678.js", site + "/assets/index-12345678.css"];
  const events = (url, requestId) => [
    {method:"Network.requestWillBeSent", params:{requestId,request:{url}}},
    {method:"Network.responseReceived", params:{requestId,response:{url,status:200,
      mimeType:url.endsWith(".css") ? "text/css" : "application/javascript"}}},
    {method:"Network.loadingFinished", params:{requestId}},
  ];
  const log = [...refs, injected].flatMap(events);
  const input = {html:'<html data-dpl-id="gha-12-1">', deployment:"gha-12-1", prefix:"", refs, log};
  await verifyVite(input);
  await verifyVite({...input, refs:[...refs,injected,"https://static.cloudflareinsights.com/beacon.min.js/version"]});
  await assert.rejects(verifyVite({...input,refs:[...refs,"https://static.cloudflareinsights.com/unexpected.js"]}));
  await assert.rejects(verifyVite({...input, html:"<html>Just a moment</html>"}));
  await assert.rejects(verifyVite({...input, refs:[injected,refs[1]]}));
  for (const path of ["/cdn-cgi/untrusted.js", "/other/old.js", "/cdn-cgi/challenge-platform/app.css"]) {
    await assert.rejects(verifyVite({...input, log:[...log,...events(site + path,10)]}));
  }
});

test("Lighthouse accepts the injected 302 but rejects missing app responses", () => {
  const site = "https://yomiru.tsilva.eu";
  const script = {url:site+"/assets/app.js",statusCode:200};
  const style = {url:site+"/assets/app.css",statusCode:200};
  const detection = {url:site+"/cdn-cgi/challenge-platform/scripts/jsd/main.js",statusCode:302};
  const check = items => verifyViteAudit({releaseId:"gha-12-1",audits:{"network-requests":{details:{items}}}});
  check([script,style,detection]);
  assert.throws(()=>check([style,detection]));
  assert.throws(()=>check([script,detection]));
  assert.throws(()=>check([script,style,{...script,statusCode:302}]));
});

test("only Vite accepts the bare HTTPS origin spelling", () => {
  assert.equal(assetPrefix("", "vite"), "");
  for (const url of ["https://user@cdn.example/", "http://cdn.example", "https://cdn.example:443",
      "https://cdn.example/path", "https://cdn.example/..", "https://cdn.example//",
      "https://cdn.example/?", "https://cdn.example/#hash", "https://cdn.example?key=value"]) {
    assert.throws(() => assetPrefix(url, "vite"));
  }
  assert.throws(() => assetPrefix(project.cdn, "next"));
  assert.equal(assetPrefix(project.cdn + "/site-assets/next", "next"), project.cdn + "/site-assets/next");
});

test("Riftburn checks exact public bytes and rejects mixed Vite requests", async()=>{
  const origin="https://riftburn.tsilva.eu",prefix="https://assets-riftburn.tsilva.eu";
  const objects=["js","css"].map(ext=>{
    const key="site-assets/vite/"+sha256Of("group")+"/assets/index."+ext;
    return {key,url:prefix+"/"+key+"?v="+sha256Of(ext),sha256:sha256Of(ext)};
  });
  const plan=JSON.stringify({objects}),digest=sha256Of(plan);
  const manifest=prefix+"/site-assets/"+digest+"/publication.json?v="+digest;
  const read=href=>readRiftburnManifest(href,async()=>new Response(plan,{headers:{"access-control-allow-origin":origin}}));
  const refs=objects.map(o=>o.url);
  const log=refs.flatMap((url,requestId)=>[
    {method:"Network.responseReceived",params:{requestId,response:{url,status:200,mimeType:requestId?"text/css":"application/javascript"}}},
    {method:"Network.loadingFinished",params:{requestId}},
  ]);
  const input={origin,prefix,manifest,refs,log,read,deployment:"gha-12-1",
    html:'<html data-dpl-id="gha-12-1"><meta name="release-manifest" content="'+manifest+'">'};
  await verifyVite(input);
  await assert.rejects(verifyVite({...input,prefix:project.cdn}));
  await assert.rejects(verifyVite({...input,log:[...log,{method:"Network.requestWillBeSent",
    params:{requestId:3,request:{url:origin+"/other.js"}}}]}));
  await assert.rejects(read(manifest.replace("riftburn","yomiru")));
  for(const status of [200,403,404])await assert.rejects(readRiftburnManifest(manifest,async()=>
    new Response("wrong",{status,headers:{"access-control-allow-origin":origin}})));
});

test("Riftburn daily verification requires the public release reader and exact manifest",async()=>{
  const plan='{"objects":[]}',digest=sha256Of(plan);
  const href="https://assets-riftburn.tsilva.eu/site-assets/"+digest+"/publication.json?v="+digest;
  const site="https://riftburn.tsilva.eu";
  const request=(status,extra={})=>async(url,options)=>{
    assert.equal(url,href);
    assert.deepEqual(options.headers,{Origin:site,
      "User-Agent":"Riftburn-Release-Verification/1.0 (+https://github.com/tsilva/riftburn)"});
    assert.equal(options.redirect,"error");
    return new Response(plan,{status,headers:{"access-control-allow-origin":site,...extra}});
  };
  assert.equal(await readRiftburnManifest(href,request(200)),plan);
  for(const status of [301,302,403,404,500]) await assert.rejects(readRiftburnManifest(href,request(status)));
  for(const headers of [{"cf-mitigated":"challenge"},{"set-cookie":"test=1"},{"access-control-allow-origin":"*"}])
    await assert.rejects(readRiftburnManifest(href,request(200,headers)));
  for(const suffix of ["&v="+digest,"#x","?other"])
    await assert.rejects(readRiftburnManifest(href+suffix,request(200)));
});
