import assert from "node:assert/strict";
import {readFileSync,writeFileSync,appendFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {registered,browserCheck,onlyFansBaseline,warm,variants,prepareObservers,replacement,wireReader,wireVariants,verifyRiftburnOrigin,verifyPrefetch} from "./edge.mjs";
import {nextPublisher,cvRefresh,demoRefresh,hostnameCoverage,localAdapter,checkPolicy,headerPolicy,coverage} from "./cache-policy.mjs";
import {portfolioReader,checkRedirect} from "./portfolio.mjs";
import {checkPages} from "./verify/pages.mjs";

const env=process.env;
const site=registered(env);
const urls=[...site.routes,...(site.portfolio??[])].map(route=>"https://"+site.host+route);
const summary=text=>appendFileSync(env.GITHUB_STEP_SUMMARY,text+"\n");
const file=join(env.RUNNER_TEMP,"warm-html.json");
const mode=process.argv[2];
const config=env.GITHUB_REPOSITORY;
const ref=env.GITHUB_SHA;
const read=path=>execFileSync("gh",["api","repos/"+config+"/contents/"+path+"?ref="+ref,
  "-H","Accept: application/vnd.github.raw+json"],{encoding:"utf8",timeout:12000});
function setup(){
  const policy=JSON.parse(env.POLICY);
  let enabled;
  try { enabled=checkPolicy(site,policy,mode==="before") }
  catch(e) {
    summary("### Cloudflare policy rejected for "+site.host+"\n\nReview the ordered request and response rules before retrying.");
    throw e;
  }
  if(site.config)headerPolicy(site,JSON.parse(read(site.config)));
  let caller=read(".github/workflows/production-delivery.yml");
  if(site.pageSources)hostnameCoverage(site,caller);
  if(localAdapter(caller))caller+="\n"+read(".github/workflows/prebuilt-delivery.yml");
  if(site.purge.includes("/refresh-next.") || site.purge.includes("/refresh-llame.")){
    assert(caller.includes("purge-homepage: true"));
    const {publisher,pin}=nextPublisher(site,caller);
    caller+="\n"+execFileSync("gh",["api","repos/tsilva/.github/contents/.github/workflows/"+publisher+".yml?ref="+pin,
      "-H","Accept: application/vnd.github.raw+json"],{encoding:"utf8",timeout:12000});
  }
  if(site.id==="1185444888"){
    const pin=caller.match(/workflows\/nesvibes\.yml@([a-f0-9]{40})/)[1];
    caller+="\n"+execFileSync("gh",["api","repos/tsilva/.github/contents/.github/workflows/nesvibes.yml?ref="+pin,
      "-H","Accept: application/vnd.github.raw+json"],{encoding:"utf8",timeout:12000});
  }
  if(site.id==="1238743750"){
    const pin=caller.match(/workflows\/modelviz\.yml@([a-f0-9]{40})/)[1];
    const refs=[...caller.matchAll(/workflows\/(?:modelviz|cache-contract|refresh-public-pages|vercel-fleet)\.yml@([a-f0-9]{40})/g)];
    assert.equal(refs.length,4);
    assert(refs.every(m=>m[1]===pin),"Mixed ModelViz delivery revisions");
    caller+="\n"+execFileSync("gh",["api","repos/tsilva/.github/contents/.github/workflows/modelviz.yml?ref="+pin,
      "-H","Accept: application/vnd.github.raw+json"],{encoding:"utf8",timeout:12000});
  }
  if(site.id==="1228841811"){
    const refs=[...caller.matchAll(/workflows\/(embeddingviz-delivery|cache-contract|refresh-public-pages)\.yml@([a-f0-9]{40})/g)];
    assert.deepEqual(refs.map(m=>m[1]),["cache-contract","embeddingviz-delivery","refresh-public-pages"]);
    const pin=refs[0][2];
    assert(refs.every(m=>m[2]===pin),"Mixed EmbeddingViz delivery revisions");
    caller+="\n"+execFileSync("gh",["api","repos/tsilva/.github/contents/.github/workflows/embeddingviz-delivery.yml?ref="+pin,
      "-H","Accept: application/vnd.github.raw+json"],{encoding:"utf8",timeout:12000});
  }
  assert(caller.includes("cache-contract: true") || caller.includes("mode: cache-gate"),"Missing promotion gate");
  const policySite=["1514899483","1126848827","1166859429","1172540229","1252573192","1176180208","1501986294"].includes(site.id) ?
    {...site,purge:site.purge.replace("@same-revision","@"+caller.match(/workflows\/cache-contract\.yml@([a-f0-9]{40})/)[1])} :
    site.id==="1185444888" ? {...site,purge:site.purge.replace("@same-revision","@"+caller.match(/workflows\/nesvibes\.yml@([a-f0-9]{40})/)[1])} :
    site.id==="1238743750" ? {...site,purge:site.purge.replace("@same-revision","@"+caller.match(/workflows\/modelviz\.yml@([a-f0-9]{40})/)[1])} :
    site.id==="1228841811" ? {...site,purge:site.purge.replace("@same-revision","@"+caller.match(/workflows\/embeddingviz-delivery\.yml@([a-f0-9]{40})/)[1])} :
    site.id==="751968666" ? cvRefresh(site,caller) :
    site.id==="1497743468" ? demoRefresh(site,caller) : site;
  const [path,revision]=policySite.purge.split("@");
  const [owner,project,...parts]=path.split("/");
  const source=execFileSync("gh",["api","repos/"+owner+"/"+project+"/contents/"+parts.join("/")+"?ref="+revision,
    "-H","Accept: application/vnd.github.raw+json"],{encoding:"utf8",timeout:12000});
  coverage(policySite,caller,source);
  if(site.id==="1497743468")summary("Purge covers the entire DemoLab hostname, including added and removed pages.");
  summary("### Cloudflare cache policy\n\nReviewed cache expressions and ordering match. Cloudflare TTL is "+site.ttl+"s. Purge coverage is "+urls.length+"/"+urls.length+".");
  if(site.pageSources || site.portfolio)summary("The hostname purge also covers added and retired pages on "+site.host+".");
  return enabled;
}
let expected;
const enabled=mode==="before"||mode==="daily" ? setup() : undefined;
if(mode==="daily"){
  expected=execFileSync("python3",["-c","from audit import promoted; print(promoted())"],
    {cwd:fileURLToPath(new URL(".",import.meta.url)),encoding:"utf8",timeout:90000}).trim();
  assert.match(expected,/^gha-[1-9]\d*-[1-9]\d*$/);
} else assert(["before","after"].includes(mode));
async function confirmed() {
  let value="";
  for await (const chunk of process.stdin)value+=chunk;
  const version=value.trim();
  assert.match(version,/^gha-[1-9]\d*-[1-9]\d*$/);
  assert(version.startsWith("gha-"+env.GITHUB_RUN_ID+"-") &&
    Number(version.split("-")[2])<=Number(env.GITHUB_RUN_ATTEMPT));
  return version;
}
delete env.GH_TOKEN;
delete env.POLICY;
env.SHARED_BROWSER="true";
env.FRAMEWORK=site.framework;
const baseline=mode==="after"?JSON.parse(readFileSync(file,"utf8")):{};
const records={};
async function drain(tasks) {
  const results=await Promise.allSettled(tasks);
  for(const result of results)if(result.status==="rejected")throw result.reason;
  return results.map(result=>result.value);
}
// One extra anonymous HTTP/1.1 connection stays open across the evidence
// wait. Browsers can silently route consecutive navigations to different PoPs.
const wire=site.framework==="static" || (mode==="after" && ["tsilva/llame","tsilva/curriculum-vitae"].includes(config))
  ? wireReader(site) : undefined;
const monitor=site.id==="1185444888" ? await import("../nesvibes/cache-browser.mjs") : null;
const check=monitor ? monitor.withCacheReader : browserCheck;
try {
await check(async (rawRead,rawSession,browserPrefetch)=>{
  const read=site.portfolio?portfolioReader(rawRead):rawRead;
  const session=site.portfolio?async()=>portfolioReader(await rawSession()):rawSession;
  const observers={};
  if(mode==="after"){
    // Run alongside the credentialed evidence waiter in its own process.
    // The preflight HIT is mandatory even if no extra location is reachable.
    await drain(urls.map(async url=>{
      assert(baseline[url],"Missing previous release");
      if(site.id==="1514899483" && baseline[url].bootstrap)return;
      observers[url]=await prepareObservers(url,baseline[url],session,site.portfolio && new URL(url).pathname!=="/" ? undefined : wire?.read);
    }));
    expected=await confirmed();
  }
  const priorPromotion=monitor && mode==="after" && expected!=="gha-"+env.GITHUB_RUN_ID+"-"+env.GITHUB_RUN_ATTEMPT;
  if(priorPromotion)summary("Rechecking "+expected+" after its confirmed promotion and purge. No new eviction was measured.");
  await drain(urls.map(async url=>{
    if(mode==="before" && site.id==="1514899483"){
      const now=records[url]=await onlyFansBaseline(read,url);
      summary("- "+url+(now.bootstrap?" verified uncached predecessor ":" "+now.pop+" HIT ")+now.release);
      return;
    }
    if(site.portfolio?.includes(new URL(url).pathname))await checkRedirect(url);
    const [{current:now,before,previousLocations},count]=await drain([
      priorPromotion?monitor.verifyPriorPromotion(observers[url],url,expected,env):
      mode==="after" && observers[url]?replacement(observers[url],url,expected,site.ttl):
        warm(read,url,expected).then(current=>({current})),
      mode==="before"?0:variants(read,url,site.framework),
      mode!=="before" && site.framework==="static" ? wireVariants(url) : undefined
    ]);
    if(site.id==="1499240245" && mode!=="before"){
      const origin=await verifyRiftburnOrigin(expected);
      summary("- "+url+" with Origin header "+origin.pop+" HIT "+origin.release);
    }
    records[url]=now;
    if(previousLocations){
      const notice="Cloudflare routing changed for "+url+" (previously "+previousLocations.join(", ")+
        "). Verified the promoted release in two consecutive rounds. Same-location eviction was not observed.";
      console.log(notice);
      summary("- "+notice);
    }
    summary("- "+url+" "+now.pop+" HIT "+now.release+" (Age "+now.age+"s), browser revalidation"+
      (before?", replaced "+before.release+" at "+before.pop+" before expiry":"")+
      (count?", "+count+"/"+count+" variants bypassed":""));
  }));
  if(mode!=="before" && site.samples){
    for(const path of site.samples){
      const url="https://"+site.host+path;
      const hit=await warm(read,url,expected);
      summary("- "+url+" "+hit.pop+" HIT "+hit.release);
    }
    const sample="https://"+site.host+site.samples[0];
    await variants(read,sample,site.framework);
    if(mode==="daily" || baseline.enabled){
      const hit=await (monitor ? browserPrefetch : verifyPrefetch)(site,expected);
      console.log("Prefetch",sample,hit.release,hit.cache,hit.pop);
      summary("- "+sample+" prefetch "+hit.pop+" HIT "+hit.release);
    }else{
      summary("Previous page rule active. Run the cache audit after enabling browser prefetch.");
    }
  }
});
} finally {wire?.close()}
if(mode==="before"){
  assert.equal(new Set(Object.values(records).map(r=>r.release)).size,1,"Mixed previous releases");
  writeFileSync(file,JSON.stringify({...records,enabled}));
} else if(mode==="after" && ["1126848827","1166859429","1172540229","1252573192","1176180208","1501986294", "1238743750","1228841811"].includes(site.id)){
  await checkPages(urls.map(url=>new URL(url)),site.prefix,expected,true);
  summary("Verified the promoted "+site.host+" pages and public asset references.");
} else if(mode==="daily"){
  if(config==="tsilva/yomiru"){
    assert.equal(env.CACHE_VERSION,expected,"Promotion changed during daily audit");
    env.YOMIRU_DAILY_VERSION=expected;
  }
  if(site.id==="1185444888"){
    const {verify}=await import("../nesvibes/verify.mjs");
    await verify(expected);
  } else await checkPages(urls.map(url=>new URL(url)),site.prefix,expected,true);
  summary("Live assets matched the recorded promotion on every route.");
} else summary("Promotion and purge confirmed. The separate release job verifies bundles.");
