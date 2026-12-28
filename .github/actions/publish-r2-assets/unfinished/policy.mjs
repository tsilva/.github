import assert from "node:assert/strict";
import {sha256Of} from "../assets.mjs";

export const onlyFans = {
  repository: "tsilva/onlyfans", protectedAssets: true, minObjects: 21,
  site: "https://onlyfans.tsilva.eu", cdn: "https://assets-onlyfans.tsilva.eu",
  publisher: "https://onlyfans-site-asset-publisher.eng-tiago-silva.workers.dev",
};

export const protectedSites = new Map([
  ["1334242277","paperclean-web"], ["1428799442","bodybeat"],
  ["1453828526","scummbench"], ["1399606887","chatex"],
  ["1411588422","tubescribe"], ["1420482088","shelfer"],
  ["1427252678","waldofinder"], ["1325113680","biginjapan"],
].map(([id,name])=>{
  const host = name === "paperclean-web" ? "paperclean" : name;
  return [id,{
    repository:"tsilva/"+name, protectedAssets:true, allowNext:name==="paperclean-web",
    site:"https://"+host+".tsilva.eu", cdn:"https://assets-"+host+".tsilva.eu",
    publisher:"https://"+host+"-site-asset-publisher.eng-tiago-silva.workers.dev",
    minObjects:name==="biginjapan" ? 1 : 2,
  }];
}));

// This function is also embedded verbatim in each isolated publisher.
export function bundleType(repository, key) {
  const match = /^site-assets\/bundle\/[a-f0-9]{64}\/([a-zA-Z0-9._/-]+)$/.exec(key);
  if (!match) return null;
  const path = match[1];
  const files = {
    "tsilva/onlyfans": /^(?:(?:play|neoprint)\.js|(?:allocation|fans|layout|motion|resolution|speech|world)\.mjs|crowd\.css|art\/(?:eye|hand|hat|sky|sky-portrait|soot|title|title-750|title-1125)\.webp|art\/(?:of|share)\.png)$/,
    "tsilva/scummbench": /^(?:(?:app|chart|results-model|live-results|sample-data|library|library-query|catalog|replay-model|action-overlay|watch|stream|replays)\.js|(?:styles|library|replays|watch)\.css|favicon\.png|fonts\/(?:inter-variable|space-grotesk(?:-ext)?)\.woff2)$/,
    "tsilva/chatex": /^(?:app\.js|qr\.mjs|style\.css)$/,
    "tsilva/tubescribe": /^(?:app\.js|realtime\.js|style\.css)$/,
    "tsilva/shelfer": /^(?:(?:app|comparison|core|library|locations|prompts|workflow)\.js|styles\.css)$/,
    "tsilva/waldofinder": /^(?:app\.js|hosted\.js|style\.css)$/,
    "tsilva/biginjapan": /^assets\/(?:index-[\w-]{8,64}\.css|(?:inter|libre-baskerville)-latin-[\w-]+-[\w-]{8,64}\.woff2?)$/,
    "tsilva/bodybeat": /^(?:assets\/index-[\w-]{8,64}\.css|models\/(?:hands\/(?:vision_bundle\.js|vision_wasm(?:_nosimd)?_internal\.(?:wasm|js)|hand_landmarker\.task)|movenet\/(?:model\.json|group1-shard[12]of2\.bin)))$/,
  };
  if (!Object.hasOwn(files,repository) || !files[repository].test(path)) return null;
  return ({js:"text/javascript",mjs:"text/javascript",css:"text/css",woff:"font/woff",woff2:"font/woff2",png:"image/png",webp:"image/webp",
    task:"application/octet-stream",bin:"application/octet-stream",json:"application/json",wasm:"application/wasm"})[path.split(".").pop()];
}

export function bundleDigest(entries) {
  const pairs = entries.map(({name,sha256})=>[name,sha256]);
  return sha256Of(JSON.stringify(pairs.sort(([a],[b])=>a<b ? -1 : a>b ? 1 : 0)));
}

export function validateBundle(objects,project) {
  if (!project.protectedAssets || project.allowNext) return;
  if (project.repository === onlyFans.repository) {
    assert.equal(objects.length, onlyFans.minObjects);
    assert.equal(new Set(objects.map(item=>item.key)).size, objects.length);
  }
  const digest = bundleDigest(objects.map(({key,sha256})=>({name:key.split("/").slice(3).join("/"),sha256})));
  assert(objects.every(({key})=>key.startsWith("site-assets/bundle/"+digest+"/")), "Changed public file set");
}

// Cloudflare's version rule covers extensions outside its default cache list.
// TensorFlow.js copies the model query to each shard. Use one graph digest.
export function bundleURL(project,key,sha256) {
  const url=project.cdn+"/"+key;
  const [,digest,path]=/^site-assets\/bundle\/([a-f0-9]{64})\/(.+)$/.exec(key);
  if(project.repository==="tsilva/bodybeat" && /^models\/.*\.(?:wasm|task|json|bin)$/.test(path))
    return url+"?v="+digest;
  if(project.repository==="tsilva/chatex" && path==="qr.mjs") return url+"?v="+sha256;
  return url;
}

export function needsEdgeHit(asset) {
  if(asset.url.startsWith(onlyFans.cdn+"/site-assets/"))return true;
  return asset.key.startsWith("site-assets/bundle/") && asset.url.includes("?v=");
}
