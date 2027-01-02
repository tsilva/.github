// Only registered policies can supply source fragments. A caller supplies a
// reviewed SHA, never code, a URL, a workflow path or a bucket.
import assert from "node:assert/strict";
import {basename} from "node:path";
import {readFile} from "node:fs/promises";
import {policy} from "./publisher-policy.mjs";
import {registeredPublisher} from "./projects.mjs";

const dispatch = 'claims.event_name === "workflow_dispatch" && claims.actor_id === "26742"';
const ci = 'claims.event_name === "workflow_run" || ';
const shared = "tsilva/.github/.github/workflows/";
const legacy = "f1e8a12df2d794978cba945da202128d858d5f94";
const brokerOnly = ["demosim","minariviz","dedrive","waxon","aipit"];
const next = [...brokerOnly,"curriculum-vitae","llame","reshoot","aigrounds","modelarchviz"];
const specialized = new Map([["modelviz","modelviz"],["embeddingviz","embeddingviz-delivery"],["sitefactory","sitefactory"]]);

export async function render(name, family, pin, mode = "broker") {
  const {id, worker, project} = registeredPublisher(name);
  const fields = policy(name, family, project.allowNext);
  let event = dispatch, job;
  let sha = '/^[a-f0-9]{40}$/.test(claims.sha)';
  if (family === "direct") {
    assert(["turbotoot","dontflinch","yomiru","riftburn"].includes(name));
    if (name === "turbotoot") event += ' && claims.run_attempt === "1"';
    sha += " && claims.job_workflow_sha === claims.sha";
    job = `claims.job_workflow_ref === "tsilva/${name}/.github/workflows/public-asset-publish.yml@refs/heads/main"`;
  } else {
    assert.match(pin, /^[a-f0-9]{40}$/);
    let workflow;
    if (family === "next") {
      assert(next.includes(name) && ["broker","transition","legacy"].includes(mode));
      assert(mode === "broker" || !brokerOnly.includes(name));
      event = ci + "(" + dispatch + ")";
      if (mode === "legacy") workflow = "next-release";
      else {
        const pair = (path, revision) =>
          `(claims.job_workflow_sha === "${revision}" && claims.job_workflow_ref === "${shared}${path}.yml@${revision}")`;
        job = pair("broker-next",pin);
        if (mode === "transition") job += " || " + pair("next-release",legacy);
      }
    } else if (family === "protected") {
      assert(project.protectedAssets || name === "reshoot");
      workflow = name === "onlyfans" ? "onlyfans-assets" : name === "reshoot" ? "broker-next" : "broker-sentry";
      event = (name === "onlyfans" ? 'claims.run_attempt === "1" && ' : ci) + dispatch;
    } else {
      assert(family === "special" && specialized.has(name));
      workflow = specialized.get(name);
      if (name === "sitefactory") sha += ' && claims.run_attempt === "1"';
      else {
        const {files} = await import(`../${name}/package.mjs`);
        const names = ["publication.json", ...files.map(file => basename(file))];
        fields.names = JSON.stringify(names) + ".includes(match[2]) && ";
        event = ci + "(" + dispatch + ")";
      }
    }
    if (workflow) {
      sha += ` && claims.job_workflow_sha === "${pin}"`;
      job = `claims.job_workflow_ref === "${shared}${workflow}.yml@${pin}"`;
    }
  }
  const slots = {...fields, id, name, worker, event, sha, workflow:job};
  const template = await readFile(new URL("publisher.template",import.meta.url), "utf8");
  const source = template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    assert(Object.hasOwn(slots,key) && typeof slots[key] === "string");
    return slots[key];
  });
  assert(!source.includes("{{") && source.includes(project.publisher));
  return source;
}
