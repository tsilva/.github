import assert from "node:assert/strict";
import {renderPublisher} from "../modelviz/worker.mjs";
import {assetLimit,embeddingType,isRecording} from "../publish-r2-assets/assets.mjs";
import {files} from "./package.mjs";

export async function renderWorker(pin) {
  const template=await renderPublisher(pin,"embeddingviz","1228841811","embeddingviz-delivery",files);
  const source=template.replace("const limit = 16 * 1024 * 1024;",()=>
    [isRecording,embeddingType,assetLimit].map(fn=>fn.toString()).join("\n"))
    .replace("const type = viteType(key)", "const type = embeddingType(key)")
    .replace("|| viteType(key)", "|| embeddingType(key)")
    .replace("item.size > limit",'item.size > assetLimit("tsilva/embeddingviz",item.key,item.contentType)')
    .replace("size > limit",'size > assetLimit("tsilva/embeddingviz",key,contentType)');
  assert(!source.includes("> limit") && source.includes("function embeddingType("));
  return source;
}
if(import.meta.main)process.stdout.write(await renderWorker(process.argv[2]));
