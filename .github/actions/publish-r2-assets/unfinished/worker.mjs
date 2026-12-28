import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {nextType,protectedNextType} from "../assets.mjs";
import {sampleType} from "../reshoot.mjs";
import {onlyFans,protectedSites,bundleType} from "./policy.mjs";

export async function publisher(name,pin) {
  const reshoot = name==="reshoot";
  const fans = name==="onlyfans";
  const [id,project] = fans ? ["1514899483",onlyFans] : reshoot ? ["1317499522",{repository:"tsilva/reshoot",allowNext:true,
    publisher:"https://reshoot-site-asset-publisher.eng-tiago-silva.workers.dev"}] :
    [...protectedSites].find(([,p])=>p.repository==="tsilva/"+name) ?? [];
  assert(id && /^[a-f0-9]{40}$/.test(pin));
  const workflow = fans ? "onlyfans-assets" : reshoot ? "broker-next" : "broker-sentry";
  const source = await readFile(new URL("../yomiru-worker.mjs",import.meta.url),"utf8");
  const code = source.replaceAll("1462854175",id)
    .replace("https://yomiru-site-asset-publisher.eng-tiago-silva.workers.dev",project.publisher)
    .replaceAll("yomiru",name)
    .replace('event: claims.event_name', fans ? 'event: claims.run_attempt === "1" && claims.event_name' :
      'event: claims.event_name === "workflow_run" || claims.event_name')
    .replace("claims.job_workflow_sha === claims.sha",'claims.job_workflow_sha === "'+pin+'"')
    .replace(/claims\.job_workflow_ref === "[^"]+"/,
      'claims.job_workflow_ref === "tsilva/.github/.github/workflows/'+workflow+'.yml@'+pin+'"')
    .replace(/export function viteType[\s\S]*?\n\}/,()=>[
      project.allowNext ? nextType.toString()+"\n"+protectedNextType.toString() : bundleType.toString(),
      reshoot ? sampleType.toString() : "",
      "function publicType(key) { return "+(project.allowNext ? 'nextType(key) || protectedNextType(key,"'+project.repository+'")' :
        'bundleType("'+project.repository+'",key)')+"; }",
    ].join("\n"))
    .replaceAll("viteType(","publicType(")
    .replace('return validPath("/" + key)?.[1];',()=>[
      'const match = validPath("/" + key);',
      '  if (!match) return null;',
      '  const expected = match[2] === "publication.json" ? "application/json" : '+(reshoot ? 'sampleType(match[2])' : 'null')+';',
      '  return expected && expected === contentType ? match[1] : null;',
    ].join("\n"));
  assert(code.includes(project.publisher) && code.includes(workflow+".yml@"+pin) &&
    code.includes('claims.job_workflow_sha === "'+pin+'"') && code.includes("const expected = match[2]") &&
    code.includes("onlyIf: new Headers") && !code.includes("yomiru"));
  return code;
}
if (import.meta.main) process.stdout.write(await publisher(...process.argv.slice(2)));
