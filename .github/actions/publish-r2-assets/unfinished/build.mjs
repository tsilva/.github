import {redirectCopies} from "../../r2-prebuilt/redirect-copies.mjs";
import assert from "node:assert/strict";
import {appendFile,lstat,mkdir,readFile,readdir,realpath,unlink,writeFile} from "node:fs/promises";
import {dirname,join,resolve} from "node:path";
import {bundleType,bundleDigest,bundleURL} from "./policy.mjs";
import {projectFor} from "../projects.mjs";
import {sha256Of,immutableCacheControl} from "../assets.mjs";
import {externalizeNext} from "../../r2-prebuilt/externalize-next.mjs";

async function read(path) {
  assert.equal(await realpath(path),path,"Unexpected symlink");
  const info=await lstat(path);
  assert(info.isFile() && info.size>0 && info.size<=16*1024*1024,"Invalid build file");
  return readFile(path);
}

export async function collect(root,dir,project,{prebuilt=false}={}) {
  const repository=project.repository;
  const tube=repository==="tsilva/tubescribe";
  const bodybeat=repository==="tsilva/bodybeat";
  const vite=bodybeat || repository==="tsilva/biginjapan";
  const folders=vite ? ["assets"] : [""];
  if(repository==="tsilva/scummbench") folders.push("fonts");
  if(bodybeat) folders.push("models/hands","models/movenet");
  const files=[];
  for(const folder of folders) {
    for(const entry of await readdir(join(root,folder))) {
      const name=join(folder,entry);
      const contentType=bundleType(repository,"site-assets/bundle/"+"0".repeat(64)+"/"+name);
      if(!contentType) continue;
      let bytes=await read(join(root,name));
      const sourceSha256=sha256Of(bytes);
      if(vite && contentType==="text/css") {
        // Vite emits root-relative font references. Keep them within this graph.
        bytes=Buffer.from(bytes.toString().replace(/url\((["']?)\/assets\//g,"url($1./"));
      }
      if(/\.(?:m?js|css)$/.test(name)) {
        assert(!/sourceMappingURL\s*=\s*data:/i.test(bytes.toString()),"Embedded source map");
      }
      files.push({name,contentType,bytes,sourceSha256,sha256:sha256Of(bytes)});
    }
  }
  files.sort((a,b)=>a.name<b.name ? -1 : 1);
  const prefix="site-assets/bundle/"+bundleDigest(files)+"/";
  const base=project.cdn+"/"+prefix;
  const paths=new Set(files.map(x=>x.name));
  assert(files.some(f=>f.contentType==="text/css") && (vite || paths.has("app.js")),"Incomplete public entry");
  // bundleType admits only the six hand files and three MoveNet files.
  const models=bodybeat ? files.filter(f=>f.name.startsWith("models/")) : [];
  if(bodybeat) {
    assert.equal(models.length,9,"Incomplete Bodybeat models");
    const model=JSON.parse(models.find(f=>f.name==="models/movenet/model.json").bytes);
    assert.deepEqual(model.weightsManifest.map(group=>group.paths),
      [["group1-shard1of2.bin","group1-shard2of2.bin"]],"Unexpected MoveNet shards");
    const worker=(await read(join(root,"workers/hands.js"))).toString();
    assert(worker.includes(project.cdn+"/site-assets/bundle/"),"Missing hand worker CDN base");
  }
  if(repository==="tsilva/chatex") {
    const qr=files.find(f=>f.name==="qr.mjs");
    assert(qr,"Missing QR module");
    const app=files.find(f=>f.name==="app.js").bytes.toString();
    const imports=[...app.matchAll(/from\s*["'](\.\/qr\.mjs[^"']*)["']/g)];
    assert.deepEqual(imports.map(m=>m[1]),["./qr.mjs?v="+qr.sha256],"Incorrect QR import");
  }
  if(repository==="tsilva/waldofinder") assert(paths.has("hosted.js"));
  if(tube) assert(paths.has("realtime.js"));
  for(const {name,bytes,contentType} of files) {
    if(contentType==="text/css") {
      for(const [,url] of bytes.toString().matchAll(/url\(\s*["']?([^)"']+)["']?\s*\)/g)) {
        if(url.startsWith("data:image/") || url.startsWith("#")) continue;
        const dep=new URL(url,base+name);
        assert(dep.href.startsWith(base) && paths.has(dep.href.slice(base.length)), "Unpublished CSS dependency");
      }
    }
    if(contentType==="text/javascript" && !name.startsWith("models/")) {
      for(const [,path] of bytes.toString().matchAll(/(?:from\s*|import\s*\(?\s*)["']\.\/([^"'?]+)(?:\?[^"']*)?["']/g))
        assert(paths.has(path),"Unpublished JS dependency: "+path);
    }
  }
  const bench=repository==="tsilva/scummbench";
  const pages=[];
  let release;
  if(bench) {
    release=JSON.parse(await read(join(root,"build-info.json"))).commit;
    assert.match(release,/^[a-f0-9]{40}$/);
    // The closed allowlist contains exactly the required 21 public files.
    assert.equal(paths.size,21,"Incomplete ScummBench graph");
  }
  for(const page of bench ? ["index.html","replays.html"] : ["index.html"]) {
    const index=join(root,page);
    let html=(await read(index)).toString();
    const linked=new Set();
    html=html.replace(/(src|href)="(?:\.\/|\/)?([^"?]+)(?:\?[^"]*)?"/g,(original,attr,name)=>{
      if(!paths.has(name)) return original;
      linked.add(name);
      return attr+'="'+base+name+'"';
    });
    assert(html.includes("<head>") && html.includes("</head>"));
    if(bench) {
      const expected=page==="index.html" ? ["app.js"] : ["replays.js","watch.css","replays.css"];
      for(const name of ["styles.css","library.css","favicon.png",...expected])
        assert(linked.has(name),"Missing "+page+" dependency: "+name);
      assert(!/data:font|(?:src|href)=["'](?:\.\/|\/)?[\w/-]+\.(?:js|css|woff2|png)\b/.test(html),"Unpublished page dependency");
      assert(html.includes('<meta name="release" content="'+release+'">'),"Unmatched page release");
    } else if(!tube) assert([...linked].some(x=>x.endsWith(".css")) && (vite || linked.has("app.js")),"Unlinked assets");
    if(repository==="tsilva/waldofinder") {
      assert(linked.has("hosted.js") && html.includes('rel="modulepreload" href="'+base+'hosted.js"'),
        "Missing immutable hosted module preload");
    }
    const hints='<link rel="preconnect" href="'+project.cdn+'" crossorigin>';
    if(bodybeat) assert(!/public-assets/i.test(html),"Conflicting model base");
    const meta=tube || bodybeat ? '<meta name="public-assets" content="'+base+'">' : "";
    pages.push([index,html.replace("<head>","<head>"+hints+meta)]);
  }
  const objects=[];
  for(const {name,bytes,contentType,sha256} of files) {
    const key=prefix+name;
    await mkdir(dirname(join(dir,key)),{recursive:true});
    await writeFile(join(dir,key),bytes,{flag:"wx"});
    objects.push({key,contentType,sha256,size:bytes.length,url:bundleURL(project,key,sha256),cacheControl:immutableCacheControl});
  }
  for(const [index,html] of pages) await writeFile(index,html);
  if(bodybeat) {
    // The independently staged bundle survives removal from the Vercel output.
    // Validate the entire set before removing any file. Keep workers on-origin.
    for(const {name,sha256} of models) {
      assert.equal(sha256Of(await read(join(dir,prefix,name))),sha256,"Changed staged model");
      assert.equal(sha256Of(await read(join(root,name))),sha256,"Changed origin model");
    }
    for(const {name} of models) await unlink(join(root,name));
  }
  if(prebuilt && (vite || repository==="tsilva/chatex" || repository==="tsilva/shelfer")) {
    // Use only existing public bundle entries. No private Vite code, workers,
    // worklets or model files are eligible for a new redirect.
    const copies=files.flatMap(({name,sourceSha256},index)=>name.startsWith("models/") ? [] :
      [{source:name,sourceSha256,...objects[index]}]);
    await redirectCopies(root,dir,project.cdn,copies);
  }
  // Only the two public documents and mutable projections need the app origin.
  // Staging is gated on verifying these exact objects on the public CDN.
  if(bench) for(const {name} of files) await unlink(join(root,name));
  return objects;
}

export function documentRoot(root,repository) {
  if(repository==="tsilva/tubescribe") return join(root,"src/tubescribe/dashboard_assets");
  if(repository==="tsilva/waldofinder") return join(root,"src/waldofinder/static");
  return join(root,".vercel/output/static");
}

if(import.meta.main) {
  const project=projectFor(process.env);
  assert(project.protectedAssets);
  const root=resolve(process.env.GITHUB_WORKSPACE,process.env.APP_ROOT || ".");
  const output=join(root,".vercel/output");
  const dir=join(process.env.RUNNER_TEMP,"protected-public");
  await mkdir(dir);
  const objects=project.allowNext ? await externalizeNext(output,dir,project) :
    await collect(documentRoot(root,project.repository),dir,project,{prebuilt:true});
  const manifest=JSON.stringify({objects})+"\n";
  await writeFile(join(dir,"publication.json"),manifest,{flag:"wx"});
  await appendFile(process.env.GITHUB_OUTPUT,"manifest="+sha256Of(manifest)+"\n");
  console.log("Prepared",objects.length,"approved public files");
}
