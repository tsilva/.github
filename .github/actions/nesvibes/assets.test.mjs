import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, mkdir, writeFile, readFile, rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {pack,sha,origin} from "./assets.mjs";
import {assetType,serve,authorized} from "./worker.mjs";

test("the sealed graph preserves relative imports and rewrites document and router game URLs",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"nesvibes-fixture-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,"static"),dest=join(dir,"public");
  const rom="roms/licensed/nes/library/demo/game.nes";
  for(const name of ["play/demo","_app/immutable/entry","roms/licensed/nes/library/demo"])
    await mkdir(join(root,name),{recursive:true});
  await writeFile(join(dir,"config.json"),JSON.stringify({version:3,routes:[{handle:"filesystem"}]}));
  await writeFile(join(root,rom),"game");
  await writeFile(join(root,"roms/licensed/nes/catalog.json"),"[]");
  await writeFile(join(root,"roms/licensed/nes/library/demo/license.txt"),"license");
  await writeFile(join(root,"_app/immutable/entry/start.js"),"export {}");
  for(const base of ["","play/demo"]){
    await writeFile(join(root,base?base+".html":"index.html"),
      '<html data-dpl-id="gha-11-1"><script>import("../_app/immutable/entry/start.js");const url="/'+rom+'"</script>');
    await writeFile(join(root,base,"__data.json"),JSON.stringify(["/"+rom]));
  }
  const digest=await pack(root,dest,"gha-11-1");
  const bytes=await readFile(join(dest,"publication.json"));
  assert.equal(sha(bytes),digest);
  const manifest=JSON.parse(bytes);
  for(const file of manifest.files){
    assert.equal(assetType("/"+file.key).type,file.type);
    assert.equal(sha(await readFile(join(dest,file.key))),file.sha256);
  }
  const url=origin+"/site-assets/"+sha("game")+"/"+rom;
  assert((await readFile(join(root,"index.html"),"utf8")).includes(url));
  assert.deepEqual(JSON.parse(await readFile(join(root,"play/demo/__data.json"))),[url]);
  const {routes}=JSON.parse(await readFile(join(dir,"config.json")));
  assert.deepEqual(routes.pop(),{handle:"filesystem"});
  assert.equal(routes.length,3);
  for(const {file,key} of manifest.files.filter(f=>f.file.startsWith("roms/"))){
    await assert.rejects(readFile(join(root,file)),{code:"ENOENT"});
    const rule=routes.find(rule=>new RegExp(rule.src).test("/"+file));
    assert.equal(rule.status,307);
    assert.equal(rule.headers.Location,origin+"/"+key);
    assert.equal(rule.headers["Cache-Control"],"no-cache");
  }
});
test("reject unknown paths, unauthenticated writes, altered bytes and overwrites",async()=>{
  const hash=sha("game");
  const uri=origin+"/site-assets/"+hash+"/roms/pdroms/nes/library/demo/demo.NES";
  const request=(body="game")=>new Request(uri,{method:"PUT",body,headers:{
    Authorization:"Bearer example","Content-Type":"application/octet-stream","Content-Length":"4","X-Asset-SHA256":hash}});
  assert.equal(assetType("/site-assets/"+hash+"/private/config.json"),null);
  const env={SITE_ASSETS:{head:async()=>null,put:async(k,b,opts)=>{
    assert.equal(opts.onlyIf.get("If-None-Match"),"*");
    return {size:b.byteLength,httpMetadata:opts.httpMetadata,checksums:{sha256:Buffer.from(hash,"hex")}};
  }}};
  assert.equal((await serve(request(),env)).status,401);
  assert.equal((await serve(request("oops"),env,()=>true)).status,422);
  assert.equal((await serve(request(),env,()=>true)).status,201);
  env.SITE_ASSETS.head=async()=>({size:2});
  assert.equal((await serve(request(),env,()=>true)).status,409);
});
test("only the pinned reusable workflow can upload",async()=>{
  const pin="b".repeat(40);
  const algorithm={name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"};
  const pair=await crypto.subtle.generateKey(algorithm,true,["sign","verify"]);
  const jwk=await crypto.subtle.exportKey("jwk",pair.publicKey);
  const enc=obj=>Buffer.from(JSON.stringify(obj)).toString("base64url");
  const claims={iss:"https://token.actions.githubusercontent.com",repository_id:"1185444888",repository_owner_id:"26742",
    aud:"https://nesvibes-site-asset-publisher.eng-tiago-silva.workers.dev",repository:"tsilva/nesvibes",
    ref:"refs/heads/main",environment:"Production",runner_environment:"github-hosted",event_name:"workflow_run",
    workflow_ref:"tsilva/nesvibes/.github/workflows/production-delivery.yml@refs/heads/main",sha:"a".repeat(40),
    job_workflow_ref:"tsilva/.github/.github/workflows/nesvibes.yml@"+pin,job_workflow_sha:pin,iat:100,nbf:100,exp:400};
  async function check(overrides) {
    const data=enc({alg:"RS256",kid:"1"})+"."+enc({...claims,...overrides});
    const sig=await crypto.subtle.sign(algorithm,pair.privateKey,Buffer.from(data));
    return authorized(data+"."+Buffer.from(sig).toString("base64url"),pin,
      async()=>Response.json({keys:[{...jwk,kid:"1"}]}),123,()=>{});
  }
  assert(await check({}));
  for(const override of [{event_name:"pull_request"},{repository_id:"1"},{job_workflow_sha:"a".repeat(40)},{exp:122}])
    assert.equal(await check(override),false);
});
