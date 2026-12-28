import {redirectCopies} from "../r2-prebuilt/redirect-copies.mjs";
import assert from "node:assert/strict";
import {mkdir,readFile,writeFile,realpath,lstat} from "node:fs/promises";
import {join,basename} from "node:path";
import {projectFor} from "../publish-r2-assets/projects.mjs";
import {publicReleaseAsset,sha256Of} from "../publish-r2-assets/assets.mjs";
import {packageVite} from "../r2-prebuilt/package-vite.mjs";

export const files = [
  "models/distilgpt2-graph.json","brand/modelviz-header-96.png",
  "brand/web-seo/og-image-1200x630.png","brand/web-seo/favicon/favicon.ico",
  "brand/web-seo/favicon/favicon-32.png","brand/web-seo/apple-touch-icon.png"
];

export async function pack(root,dir,project) {
  assert.equal(project.repository,"tsilva/modelviz");
  const path=join(root,"index.html");
  root=await realpath(root);
  let html=await readFile(path,"utf8");
  assert(html.includes('id="default-model-graph"'));
  const descriptors={};
  for(const name of files){
    const src=join(root,name);
    assert.equal(await realpath(src),src);
    assert((await lstat(src)).isFile());
    const bytes=await readFile(src);
    const file=basename(name);
    const {url}=publicReleaseAsset("/"+file,sha256Of(bytes),project.cdn);
    const contentType=file.endsWith(".json")?"application/json":file.endsWith(".ico")?"image/x-icon":"image/png";
    // packageVite seals the flat basename. Retire the nested copy only after sealing.
    await writeFile(join(root,file),bytes,{flag:"wx"});
    descriptors[file]={url,contentType};
    if(contentType==="application/json" || file==="modelviz-header-96.png"){
      const tag=contentType==="application/json"?"graph":"logo";
      html=html.replace("<head>",'<head><meta name="modelviz-'+tag+'" content="'+url+'">');
    }
    html=html.replaceAll('"'+project.site+'/'+name+'"','"'+url+'"')
      .replaceAll('"/'+name+'"','"'+url+'"');
  }
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,"public.json"),JSON.stringify(descriptors),{flag:"wx"});
  await writeFile(path,html.replaceAll('"/assets/','"./assets/'));
  await packageVite(root,dir,project,"all");
  const {objects}=JSON.parse(await readFile(join(dir,"publication.json"),"utf8"));
  const copies=files.map(source=>{
    const url=descriptors[basename(source)].url;
    const matches=objects.filter(object=>object.url===url);
    assert.equal(matches.length,1,"Missing public file: "+source);
    return {...matches[0],source};
  });
  await redirectCopies(root,dir,project.cdn,copies);
}
if(import.meta.main)await pack(".vercel/output/static",join(process.env.RUNNER_TEMP,"modelviz-public"),projectFor(process.env));
