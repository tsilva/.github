import assert from "node:assert/strict";
import test from "node:test";
import { findMissing, retryRequest, verifyDelivery } from "./delivery.mjs";
import { immutableCacheControl, sha256Of } from "./assets.mjs";

const files = Array.from({ length: 560 }, (_, i) => ({
  key: "art/" + i + ".png", contentType: "image/png", size: 1, sha256: sha256Of(String(i)),
}));

test("each release checks the digest and metadata of every R2 key in bounded batches", async () => {
  const calls = [];
  const missing = await findMissing(files, async (batch) => {
    assert.ok(batch.length <= 32);
    calls.push(...batch);
    return { checked: batch.length, missing: [] };
  });
  assert.equal(missing.size, 0);
  assert.deepEqual(calls, files.map(({ key, contentType, size, sha256 }) => ({ key, contentType, size, sha256 })));
});

test("only missing keys are selected for upload and malformed batch responses fail", async () => {
  const current = files.slice(0, 40);
  const missing = await findMissing(current, async (batch) => ({
    checked: batch.length, missing: batch.length === 8 ? [1] : [],
  }));
  assert.deepEqual([...missing], [files[33].key]);
  for (const bad of [{}, { checked: 1, missing: [-1] }, { checked: 1, missing: [1] }, { checked: 1, missing: [0, 0] }]) {
    await assert.rejects(findMissing([files[0]], async () => bad), /Invalid R2/);
  }
});

test("bounded retries recover transport and rate-limit failures without retrying permission or integrity errors", async () => {
  let tries = 0;
  const response = await retryRequest(async () => {
    if (++tries === 1) throw new TypeError("transient connection reset");
    return new Response(null, { status: tries === 2 ? 429 : 200 });
  }, "test", {}, async () => {});
  assert.equal(tries, 3);
  assert.equal(response.status, 200);
  for (const status of [401, 403, 404, 409, 422, 503]) {
    let calls = 0;
    await retryRequest(async () => {
      calls++;
      return new Response(null, { status });
    }, "test", {}, async () => {});
    assert.equal(calls, status === 503 ? 3 : 1);
  }
});

test("the second reader must independently check the whole response and the range", async () => {
  const site = "https://example.test";
  const asset = {key:"data/file.pdf",url:site+"/data/file.pdf",contentType:"application/pdf",
    size:3,sha256:sha256Of("pdf")};
  const calls = [];
  const headers = {"access-control-allow-origin":site,"cache-control":immutableCacheControl,
    "content-type":asset.contentType};
  const challenge = () => new Response(null,{status:403,headers:{"cf-mitigated":"challenge"}});
  const direct = (url,options) => options.headers.Range ? challenge() : new Response("pdf",{headers});
  const reader = (range="bytes 0-0/3",body="pdf") => (url, options) => {
    assert.equal(url,asset.url);
    assert.equal(options.headers.Origin,site);
    calls.push(options.headers.Range);
    return options.headers.Range ? new Response("p",{status:206,headers:{...headers,"content-range":range}}) :
      new Response(body,{headers});
  };
  assert.equal(await verifyDelivery([asset],direct,reader(),site),1);
  assert.deepEqual(calls,[undefined,"bytes=0-0"]);
  await assert.rejects(verifyDelivery([asset],direct,reader("bytes 0-0/2"),site));
  await assert.rejects(verifyDelivery([asset],direct,reader(undefined,"bad"),site),/Incorrect bytes/);
  await assert.rejects(verifyDelivery([asset],direct,challenge,site),/challenged/);
  for(const status of [403,404,500]) {
    await assert.rejects(verifyDelivery([asset],()=>new Response(null,{status}),assert.fail,site),/Expected 200/);
  }
  await assert.rejects(verifyDelivery([asset],()=>new Response("pdf",{
    headers:{...headers,"cf-mitigated":"challenge"}}),assert.fail,site),/Unexpected mitigated/);
});
test("an interrupted body gets one fresh direct check with no partial evidence",async()=>{
  const site="https://example.org";
  const asset={key:"site-assets/a",url:"https://cdn.example.org/site-assets/a",size:3,
    sha256:sha256Of(Buffer.from("abc")),contentType:"text/plain"};
  const headers={"access-control-allow-origin":site,"cache-control":immutableCacheControl,"content-type":"text/plain"};
  for(const outcome of ["abc","xyz","timeout"]) {
    const signals=new Set();
    const direct=(url,{signal})=>{
      assert(!signals.has(signal));
      signals.add(signal);
      if(signals.size===1 || outcome==="timeout") return new Response(new ReadableStream({
        start(c){c.error(new DOMException("Interrupted","TimeoutError"))}
      }),{headers});
      return new Response(outcome,{headers});
    };
    const result=verifyDelivery([asset],direct,assert.fail,site);
    if(outcome==="abc") assert.equal(await result,0);
    else await assert.rejects(result,outcome==="xyz" ? /Incorrect bytes/ : /Interrupted/);
    assert.equal(signals.size,2);
  }
});

test("only verified public reads retry transient missing keys, retaining all byte and header checks", async () => {
  const site = "https://paperclean.tsilva.eu";
  const asset = {key:"site-assets/bundle/test.js",url:"https://assets-paperclean.tsilva.eu/site-assets/bundle/test.js",
    size:3,sha256:sha256Of("app"),contentType:"text/javascript"};
  for (const failure of ["recover", "persist", "wrong hash", "missing CORS"]) {
    const delays = [];
    let calls = 0;
    const request = async (url, options) => {
      assert.equal(url,asset.url);
      assert.equal(options.headers.Origin,site);
      if (++calls < 3 || failure === "persist") return new Response(null,{status:404});
      return new Response(failure === "wrong hash" ? "bad" : "app", {headers:{
        "Content-Type":asset.contentType,"Cache-Control":immutableCacheControl,
        ...(failure === "missing CORS" ? {} : {"Access-Control-Allow-Origin":site}),
      }});
    };
    const read = (url,opts) => retryRequest(request,url,opts,ms=>delays.push(ms),true);
    const check = verifyDelivery([asset],read,null,site);
    if (failure === "recover") await check;
    else await assert.rejects(check);
    assert.equal(calls,3);
    assert.deepEqual(delays.map(ms=>Math.floor(ms/1000)),[2,6]);
  }
  for (const [status,method,headers] of [[404,"PUT",{}],[404,"GET",{"cf-mitigated":"challenge"}],[401,"GET",{}],[403,"GET",{}]]) {
    let calls=0;
    const request = async () => { calls++; return new Response(null,{status,headers}); };
    await retryRequest(request,asset.url,{method,redirect:"error"},()=>assert.fail("unexpected retry"),true);
    assert.equal(calls,1);
  }
});

test("require a validated edge hit and repeat only cold versioned dependencies", async()=>{
  const {requireEdgeHits}=await import("./delivery.mjs");
  const site="https://chatex.tsilva.eu",key="site-assets/bundle/"+"d".repeat(64)+"/qr.mjs";
  const sha256=sha256Of("qr");
  const asset={key,url:"https://assets-chatex.tsilva.eu/"+key+"?v="+sha256,
    contentType:"text/javascript",size:2,sha256};
  const reply=(status,body="qr")=>new Response(body,{headers:{
    "cf-cache-status":status,"content-type":asset.contentType,"access-control-allow-origin":site,
    "cache-control":"public, max-age=31536000, immutable"}});
  let calls=0;
  await verifyDelivery([asset],()=>reply(++calls===1?"MISS":"HIT"),null,site);
  assert.equal(calls,2);
  calls=0;
  await assert.rejects(verifyDelivery([asset],()=>{calls++;return reply("DYNAMIC")},null,site),/Missing Cloudflare HIT/);
  assert.equal(calls,4);
  calls=0;
  await assert.rejects(verifyDelivery([asset],()=>++calls===1?reply("MISS"):reply("HIT","xx"),null,site),/Incorrect bytes/);
  const groups=[];
  await requireEdgeHits([{asset},{asset:{key:"other",url:"other"}}],async checks=>{
    groups.push(checks.length);
    return new Map([[asset.url,reply(groups.length===1?"MISS":"HIT").headers]]);
  });
  assert.deepEqual(groups,[2,1]);
});
