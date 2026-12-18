import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {browserCheck} from "./edge.mjs";
import {navigate} from "./warm-navigation.mjs";

const received=[];
const fixture=createServer((req,res)=>{
  received.push(req.url);
  assert.equal(req.method,"GET");
  assert(!req.headers.cookie);
  if(req.url==="/redirect"){
    res.writeHead(302,{Location:"/unwanted"});
    return res.end();
  }
  if(req.url==="/sitemap.xml"){
    res.writeHead(200,{"content-type":"application/xml"});
    return res.end("<urlset><loc>https://example.test/</loc></urlset>");
  }
  if(req.url==="/embed"){
    res.writeHead(200,{"content-type":"text/html"});
    return res.end("x".repeat(3156590));
  }
  res.writeHead(200,{"content-type":"text/html","set-cookie":"fixture=1",
    link:"<https://example.test>; rel=preconnect"});
  res.end('<!doctype html><title>Test</title><script>location="/unwanted"</script>'+
    '<img src="/image"><iframe src="/frame"></iframe><link rel="stylesheet" href="/style">');
});
fixture.listen(0,"127.0.0.1");
await once(fixture,"listening");
const base="http://127.0.0.1:"+fixture.address().port;
try {
  await browserCheck(async (read,session,browser)=>{
    const get=(path,mib=2)=>navigate(browser,base+path,AbortSignal.timeout(10000),mib*1024*1024);
    const home=await get("/");
    assert.equal(home.status,200);
    assert.match(home.body,/<title>Test/);
    assert.match(home.headers.link,/rel=preconnect/);
    assert.match((await get("/sitemap.xml")).body,/<loc>https:\/\/example.test\/<\/loc>/);
    await assert.rejects(get("/redirect"));
    await assert.rejects(get("/embed"));
    assert.equal((await get("/embed",4)).body.length,3156590);
    assert.deepEqual(received,["/","/sitemap.xml","/redirect","/embed","/embed"]);
    console.log("Verified document, sitemap, isolation, redirect rejection and size bounds.");
  });
} finally {
  fixture.closeAllConnections();
  fixture.close();
}
