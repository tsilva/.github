import assert from "node:assert/strict";
import {pathToFileURL} from "node:url";
import {publisher} from "../../publish-r2-assets/unfinished/worker.mjs";
import {fields, projection, check} from "./scummbench.mjs";
import {endpoint} from "./independent.mjs";

// The Worker has no bindings. Only signed workflow claims supply the release
// identity. Neither a request body nor the caller can select the probe URLs.
async function observeRelease(request, read = fetch) {
  const reject = status => new Response(null, {status, headers:{"Cache-Control":"no-store"}});
  const url = new URL(request.url);
  const path = /^\/(before|after)\/([a-f0-9]{64})\/([a-f0-9-]{36})$/.exec(url.pathname);
  if (!path || url.origin !== endpoint || url.search || request.method !== "POST") return reject(404);
  const header = request.headers.get("Authorization");
  if (!header?.startsWith("Bearer ")) return reject(401);
  const token = header.slice(7);
  if (!await authorized(token, request.url, read)) return reject(403);
  const {sha, run_id:run, run_attempt:attempt} = parse(token.split(".")[1]);
  if (!/^[1-9]\d*$/.test(run) || attempt !== "1") return reject(403);
  const [,phase,manifest,nonce] = path;
  try {
    let checks = 0;
    await check(phase, sha, async (address, options) => {
      checks++;
      return read(address, {redirect:"manual", headers:options.headers, signal:options.signal});
    }, () => { throw Error("Challenge"); });
    assert.equal(checks, phase === "after" ? 13 : 11);
    return Response.json({phase,manifest,sha,run,attempt,nonce,checks,checkedAt:Date.now()},
      {headers:{"Cache-Control":"no-store"}});
  } catch {
    return reject(502);
  }
}

export async function render(pin) {
  // Share the reviewed OIDC verifier, never the publisher or bucket access.
  const source = await publisher("scummbench", pin);
  const verifier = source.slice(0,source.indexOf("const respond ="))
    .replace(/^const audience = .*;$/m, 'const endpoint = "' + endpoint + '";')
    .replace("function authorized(token, request", "function authorized(token, audience, request");
  assert(verifier.includes("claims.aud === audience") && verifier.includes("function authorized(token, audience, request"));
  assert(!verifier.includes("bucket") && !verifier.includes("SITE_ASSETS"));
  return [verifier,
    'const site = "https://scummbench.tsilva.eu";',
    'const feed = "https://scummbench-results.tsilva.eu/results/current.json";',
    'const id = "00000000-0000-4000-8000-000000000000";',
    'function assert(ok) { if (!ok) throw Error("Unexpected public response"); }',
    'assert.equal = (left,right) => assert(left === right);',
    'assert.match = (text,pattern) => assert(typeof text === "string" && pattern.test(text));',
    fields, projection, check, observeRelease,
    'export default { fetch(request) { return observeRelease(request); } };',
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(await render(process.argv[2]));
}
