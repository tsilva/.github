import {redirectCopies} from "../r2-prebuilt/redirect-copies.mjs";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {lstat, mkdir, readFile, readdir, rm, writeFile} from "node:fs/promises";
import {dirname, join} from "node:path";
import {pathToFileURL} from "node:url";

export const origin = "https://assets-nesvibes.tsilva.eu";
export const site = "https://nesvibes.tsilva.eu";
export const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const types = {js:"text/javascript",css:"text/css",woff:"font/woff",woff2:"font/woff2",
  nes:"application/octet-stream",txt:"text/plain",json:"application/json"};

export async function pack(root, output, release) {
  assert.match(release,/^gha-[1-9]\d*-[1-9]\d*$/);
  const bytes = new Map(), files = [], paths = new Map();
  for (const dir of ["_app/immutable","roms"]) {
    for (const name of (await readdir(join(root,dir),{recursive:true})).sort()) {
      const file = dir+"/"+name, src = join(root,file);
      const stat = await lstat(src);
      if (stat.isDirectory()) continue;
      assert(stat.isFile() && stat.size && stat.size <= 16*1024*1024);
      assert.match(file,/^(?:_app\/immutable\/(?:assets|entry|nodes|chunks)\/[\w.-]+\.(?:js|css|woff2?)|roms\/(?:pdroms|licensed)\/nes\/(?:catalog\.json|library\/[\w-]+\/[\w.!-]+\.(?:nes|NES|txt)))$/);
      const data = await readFile(src);
      bytes.set(file,data);
      files.push({file,sha256:sha(data),size:data.length,type:types[file.split(".").pop().toLowerCase()]});
    }
  }
  // SvelteKit's module graph uses relative imports. Keep it together under
  // a digest of the final, post-Sentry bytes. ROMs change independently.
  const graph = sha(JSON.stringify(files.filter(item=>item.file.startsWith("_app/"))));
  for (const item of files) {
    const {file,sha256} = item;
    item.key = "site-assets/"+(file.startsWith("roms/")?sha256:graph)+"/"+file;
    paths.set("/"+file,origin+"/"+item.key);
    const dest = join(output,item.key);
    await mkdir(dirname(dest),{recursive:true});
    await writeFile(dest,bytes.get(file),{flag:"wx"});
  }
  const pages = ["index.html",...(await readdir(join(root,"play"))).filter(n=>n.endsWith(".html")).sort().map(n=>"play/"+n)];
  assert(pages.length>1 && pages.length===1+files.filter(x=>x.type==="application/octet-stream").length);
  for (const file of pages) {
    assert.match(file,/^(?:index|play\/[a-z0-9-]+)\.html$/);
    for(const name of [file,file==="index.html"?"__data.json":file.slice(0,-5)+"/__data.json"]) {
      const path=join(root,name);
      let body=await readFile(path,"utf8");
      for (const [from,to] of paths) {
        if (from.startsWith("/roms/")) body=body.replaceAll('"'+from+'"','"'+to+'"');
      }
      if(name===file) {
        assert(body.includes('data-dpl-id="'+release+'"'));
        body=body.replace(/"(?:\.\.?\/)*(_app\/immutable\/[\w./-]+)"/g,(_,src)=>{
          const url=paths.get("/"+src);
          assert(url,"Unknown module "+src);
          return JSON.stringify(url);
        });
        assert(body.includes(origin+"/site-assets/"+graph+"/_app/immutable/entry/start."));
        assert(!/"(?:\.\.?\/)+_app\/immutable\//.test(body));
      } else JSON.parse(body);
      await writeFile(path,body);
    }
  }
  // Keep the exact catalog, game and license links usable on the same host.
  await redirectCopies(root,output,origin,files.filter(item=>item.file.startsWith("roms/"))
    .map(({file,key,sha256})=>({source:file,key,sha256,url:paths.get("/"+file)})));
  await rm(join(root,"_app/immutable"),{recursive:true});
  const manifest=JSON.stringify({release,graph,files,pages});
  await writeFile(join(output,"publication.json"),manifest,{flag:"wx"});
  return sha(manifest);
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)
  console.log(await pack(...process.argv.slice(2)));
