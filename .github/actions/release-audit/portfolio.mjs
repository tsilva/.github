import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import sites from "./cache-sites.json" with {type:"json"};

const site=sites["curriculum-vitae"];
const urls=new Set(site.portfolio.map(path=>"https://www.tsilva.eu"+path));

// The Worker uses Cache API. Read its separate cache status
// only on the registered portfolio samples, never the homepage.
export function portfolioReader(read){
  return async (url,extra={})=>{
    const response=await read(url,extra);
    const target=new URL(url);
    if(!urls.has(target.origin+target.pathname))return response;
    const {headers,body}=response;
    const status=headers["x-portfolio-cache"];
    if(target.search || Object.keys(extra).length){
      assert.equal(status,undefined,"Portfolio Worker served a bypass variant");
      return response;
    }
    assert(["HIT","MISS"].includes(status),"Missing portfolio cache evidence");
    const release=headers["x-portfolio-release"];
    assert.match(release,/^gha-[1-9]\d*-[1-9]\d*$/);
    assert(body.includes('data-dpl-id="'+release+'"'),"Portfolio release mismatch");
    assert(body.includes('<link rel="canonical" href="'+url+'"'),"Wrong portfolio document");
    assert(body.includes(site.prefix+"/_next/static/") && body.includes("?dpl="+release+'"'),"Missing release assets");
    return {...response,headers:{...headers,"cf-cache-status":status}};
  };
}

const probe=fileURLToPath(new URL("./portfolio_redirect.py",import.meta.url));
async function getRedirect(url) {
  const {stdout}=await promisify(execFile)("python3",["-I","-B",probe,url],{
    env:{PATH:process.env.PATH},timeout:12000,maxBuffer:16384
  });
  const result=JSON.parse(stdout);
  return {status:result.status,headers:new Headers(result.headers)};
}

export async function checkRedirect(url,request=getRedirect){
  assert(urls.has(url),"Unregistered portfolio probe");
  const response=await request(url.slice(0,-1));
  assert(!response.headers.has("cf-mitigated"),"Unexpected portfolio challenge");
  assert.equal(response.status,308);
  assert.equal(response.headers.get("x-portfolio-cache"),"REDIRECT");
  const location=response.headers.get("location");
  assert(location===url || location===new URL(url).pathname,"Unexpected portfolio redirect");
  assert(!response.headers.has("set-cookie"));
}
