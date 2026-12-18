import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {sha, origin, site} from "./assets.mjs";
import {assetType} from "./worker.mjs";

const {GITHUB_RUN_ID:run,GITHUB_RUN_ATTEMPT:attempt,GITHUB_REPOSITORY_ID:id,
  ACTIONS_ID_TOKEN_REQUEST_TOKEN:auth,ACTIONS_ID_TOKEN_REQUEST_URL:address}=process.env;
const [dir,digest]=process.argv.slice(2);
assert.equal(id,"1185444888");
const manifest=await readFile(join(dir,"publication.json"));
assert.equal(sha(manifest),digest);
const {release,files,graph}=JSON.parse(manifest);
assert.equal(release,`gha-${run}-${attempt}`);
assert(files.length>0 && files.length<=512);
assert.equal(sha(JSON.stringify(files.filter(i=>i.file.startsWith("_app/")).map(({file,sha256,size,type})=>({file,sha256,size,type})))),graph);
const worker="https://nesvibes-site-asset-publisher.eng-tiago-silva.workers.dev";
const url=new URL(address);
url.searchParams.set("audience",worker);
const options=()=>({redirect:"error",signal:AbortSignal.timeout(18000)});
const {value:token}=await (await fetch(url,{...options(),headers:{Authorization:"Bearer "+auth}})).json();
assert(token && typeof token==="string");
const queue=files.slice();
let uploaded=0;
async function upload(item) {
  const {key,file,type,sha256,size}=item;
  assert.equal(key,"site-assets/"+(file.startsWith("roms/")?sha256:graph)+"/"+file);
  assert.equal(assetType("/"+key)?.type,type);
  const bytes=await readFile(join(dir,key));
  assert.equal(bytes.length,size);
  assert.equal(sha(bytes),sha256);
  const res=await fetch(worker+"/"+key,{...options(),method:"PUT",body:bytes,
    headers:{"Content-Type":type,"X-Asset-SHA256":sha256,Authorization:"Bearer "+token}});
  assert([201,204].includes(res.status),"Publisher returned "+res.status+" for "+file);
  if(res.status===201)uploaded++;
  for(let n=0;;n++) {
    const publicFile=await fetch(origin+"/"+key,{...options(),headers:{Origin:site}});
    if(n<3 && [404,429,502,503,504].includes(publicFile.status)){await wait(1000*(n+1));continue}
    assert.equal(publicFile.status,200,file);
    assert.equal(publicFile.headers.get("access-control-allow-origin"),site);
    assert.equal(publicFile.headers.get("content-type").split(";")[0],type);
    assert.match(publicFile.headers.get("cache-control"),/max-age=31536000, immutable/);
    assert.equal(sha(Buffer.from(await publicFile.arrayBuffer())),sha256);
    return;
  }
}
await Promise.all(Array.from({length:4},async()=>{while(queue.length)await upload(queue.shift())}));
console.log(`Verified ${files.length} objects, ${uploaded} new and ${files.length-uploaded} reused for ${release}`);
