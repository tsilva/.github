import assert from "node:assert/strict";
import {mkdir,readFile,writeFile,realpath,copyFile,constants} from "node:fs/promises";
import {join,basename} from "node:path";
import {projectFor} from "../publish-r2-assets/projects.mjs";
import {publicReleaseAsset,sha256Of} from "../publish-r2-assets/assets.mjs";
import {packageVite} from "../r2-prebuilt/package-vite.mjs";

export const files = [
  "favicon/favicon-32.png","favicon/favicon-16.png","favicon/favicon.ico",
  "apple-touch-icon.png","og-image-1200x630.png","android-chrome-192.png"
];

export async function pack(root,dir,project) {
  assert.equal(project.repository,"tsilva/embeddingviz");
  root=await realpath(root);
  const index=join(root,"index.html");
  assert.equal(await realpath(index),index);
  let html=await readFile(index,"utf8");
  assert(html.includes('id="root"'));
  const descriptors={};
  for(const name of files){
    const path="/brand/web-seo/"+name;
    const source=join(root,path);
    assert.equal(await realpath(source),source);
    const file=basename(name);
    const {url}=publicReleaseAsset("/"+file,sha256Of(await readFile(source)),project.cdn);
    await copyFile(source,join(root,file),constants.COPYFILE_EXCL);
    descriptors[file]={url,contentType:file.endsWith(".ico")?"image/x-icon":"image/png"};
    assert(html.includes(path));
    for(const prefix of [project.site,".",""])html=html.replaceAll('"'+prefix+path+'"','"'+url+'"');
    if(file==="android-chrome-192.png")
      html=html.replace("<head>",'<head><meta name="embeddingviz-icon" content="'+url+'">');
  }
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,"public.json"),JSON.stringify(descriptors),{flag:"wx"});
  await writeFile(index,html);
  await packageVite(root,dir,project,"all");
  const sealed=await readFile(index,"utf8");
  for(const {url} of Object.values(descriptors)) assert(sealed.includes('"'+url+'"'),"Missing immutable image");
}
if(import.meta.main)await pack(".vercel/output/static",join(process.env.RUNNER_TEMP,"embeddingviz-public"),projectFor(process.env));
