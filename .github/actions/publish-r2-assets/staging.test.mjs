import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

function job(workflow, name) {
  const file = new URL("../../workflows/" + workflow + ".yml", import.meta.url);
  const section = readFileSync(file, "utf8").split("\n  " + name + ":\n");
  assert.equal(section.length, 2, workflow + "/" + name);
  return section[1].split(/\n  [\w-]+:\n/)[0];
}

test("only the verified package reaches the broker on R2 releases", () => {
  const inline = job("broker-prebuilt", "stage");
  assert.match(inline, /!inputs.next_r2 && !inputs.static-gallery/);
  assert.match(inline, /!contains.*1185444888.*1238743750/);
  assert.match(job("broker-r2", "stage"), /if: github.repository_id == '1194484994' && !inputs.promote/);
  for (const name of ["broker-next", "broker-sentry", "modelviz", "nesvibes"]) {
    const stage = job(name, "verified-stage");
    const promote = job(name, name === "broker-sentry" ? "promote" : "promotion");
    const gate = name === "broker-next" ? "receipts" : "assets";
    assert(stage.includes("needs: [stage, " + gate + "]"));
    assert.doesNotMatch(stage, /always\(|cancelled\(|failure\(/);
    assert.match(stage, /operation: stage/);
    for (const key of ["manifest", "package", "previous"])
      assert(stage.includes(key + ": ${{ needs.stage.outputs." + key + " }}"));
    assert.match(promote, /needs: .*verified-stage/);
    for (const key of ["deployment", "digest"])
      assert(promote.includes(key + ": ${{ needs.verified-stage.outputs." + key));
  }
  assert.match(job("broker-next", "receipts"), /needs.assets.result == 'success'/);
  assert.match(job("broker-next", "promotion"), /if: inputs.promote/);
  assert.match(job("embeddingviz-delivery", "assets"), /needs: \[prepare, build\]/);
  assert.match(job("embeddingviz-delivery", "stage"), /'cdn' && needs.assets.result == 'success' && needs.build.outputs.manifest != ''/);
});

test("missing, partial, duplicated and stale receipts block staging", () => {
  const digest = "a".repeat(64);
  const receipt = {mode:"full", manifestSha256:digest, assets:4, uploaded:3, reused:1,
    publicChecks:4, fetched:4, carried:0};
  for (const [name, id] of [["broker-next", "receipts"], ["broker-sentry", "assets"]]) {
    const shell = job(name, id).match(/\[\[ "\$(?:EXPECTED|DIGEST)" =~ [^\n]+\n +jq -es [\s\S]+?<<< "\$RECEIPT"/)[0];
    const run = text => spawnSync("bash", ["-euc", shell],
      {env:{PATH:process.env.PATH, EXPECTED:digest, DIGEST:digest, RECEIPT:text}}).status;
    const valid = JSON.stringify(receipt);
    assert.equal(run(valid), 0);
    for (const bad of ["", valid + "\n" + valid, "null", "{", ...[
      {manifestSha256:"b".repeat(64)}, {publicChecks:3}, {reused:0}, {mode:"storage"}
    ].map(delta => JSON.stringify({...receipt,...delta}))]) assert.notEqual(run(bad), 0);
  }
});
