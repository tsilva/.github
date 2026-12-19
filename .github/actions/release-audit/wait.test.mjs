import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { confirmedVersion, eachPage, navigationConfig } from "./verify/pages.mjs";
import { inspect, waitForPurge } from "./verify/wait.mjs";

const id = { run: 44, sha: "ab", attempt: 2 };
const promote = { name: "publish / promote", run_id: 44, run_attempt: 2, head_sha: "ab",
  status: "completed", conclusion: "success", started_at: "11:00", completed_at: "11:02" };
const purge = { ...promote, name: "publish / refresh-pages / purge", started_at: "11:03", completed_at: "11:04" };
const list = (...jobs) => ({ total_count: jobs.length, jobs });
const get = (snapshot, original = promote) => path => {
  assert(path.startsWith("runs/44/attempts/"));
  const old = path.includes("/1/");
  if (path.includes("/jobs?")) return old ? list({ ...original, run_attempt: 1 }) : snapshot;
  return { run_started_at: path.endsWith("/1") ? "10:59" : "11:05" };
};

test("a partial retry must resolve the exact original promotion", async () => {
  assert.equal(await inspect(id, get(list(promote, purge))), "gha-44-1");
  assert.equal(await inspect(id, get(list({ ...promote, started_at: "11:06", completed_at: "11:07" },
    { ...purge, started_at: "11:08", completed_at: "11:09" }))), "gha-44-2");
  await assert.rejects(inspect(id, get(list(promote, purge), { ...promote, started_at: "10:59" })));
  for (const version of ["", "gha-45-1", "gha-44-3", "gha-44-1\ngha-44-2"]) {
    await assert.rejects(confirmedVersion(version, "44", "2"));
  }
});

test("incomplete or pending jobs never open the gate, wrong or unsuccessful evidence fails", async () => {
  for (const snapshot of [list(), list(promote), list(purge), { ...list(promote, purge), total_count: 3 },
    list(promote, { ...purge, status: "in_progress" })]) {
    assert.equal(await inspect(id, get(snapshot)), undefined);
  }
  for (const change of [{ run_id: 43 }, { head_sha: "other" }, { run_attempt: 1 },
    ...["failure", "skipped", "cancelled", "timed_out"].map(conclusion => ({ conclusion }))]) {
    await assert.rejects(inspect(id, get(list({ ...promote, ...change }, purge))));
    await assert.rejects(inspect(id, get(list(promote, { ...purge, ...change }))));
  }
  await assert.rejects(inspect(id, get(list(promote, purge, purge))));
  await assert.rejects(inspect(id, get(list(promote, { ...purge, started_at: "11:01" }))));
});

test("retry transient status failures and enforce a bounded purge wait", async () => {
  let polls = 0;
  let clock = 0;
  const pause = async ms => { clock += ms; };
  const lookup = path => {
    if (++polls === 1) throw Object.assign(Error(), { transient: true });
    if (polls === 2) return list(promote);
    return get(list(promote, purge))(path);
  };
  assert.equal(await waitForPurge(id, lookup, pause, () => clock), "gha-44-1");
  await assert.rejects(waitForPurge(id, get(list(promote)), pause, () => clock), /Timed out/);
});

test("fast mode drains both pages on failure, limits concurrency and preserves legacy defaults", async () => {
  let inFlight = 0, peak = 0;
  const done = [];
  const visit = async i => {
    peak = Math.max(peak, ++inFlight);
    await Promise.resolve();
    done.push(i);
    inFlight--;
    if (i === 0) throw Error("stale");
  };
  await assert.rejects(eachPage([0, 1, 2], true, visit), /stale/);
  assert.deepEqual(done, [0, 1]);
  await eachPage([1, 2, 3], true, visit);
  assert.equal(peak, 2);
  peak = 0;
  await eachPage([1, 2], false, visit);
  assert.equal(peak, 1);
  const desktop = { settings: { maxWaitForLoad: 45000, pauseAfterLoadMs: 1000 } };
  assert.equal(navigationConfig(desktop).settings.pauseAfterLoadMs, 1000);
  assert.equal(navigationConfig(desktop, true).settings.maxWaitForLoad, 45000);
  assert.equal(navigationConfig(desktop, true).settings.pauseAfterLoadMs, 350);
  const action = readFileSync(new URL("./verify/action.yml", import.meta.url), "utf8");
  assert.match(action, /wait-for-purge:[\s\S]*?default: 'false'/);
  assert.match(action, /wait.mjs" \| env -u GH_TOKEN node/);
  assert.match(action, /cache-dependency-path: .*pnpm-lock.yaml/);
});

test("only registered origin HTML callers can proceed on exact promotion alone", async t => {
  const prior = [process.env.GITHUB_REPOSITORY,process.env.GITHUB_REPOSITORY_ID,process.env.NEXT_ORIGIN_ONLY];
  t.after(() => {
    for (const [i,key] of ["GITHUB_REPOSITORY","GITHUB_REPOSITORY_ID","NEXT_ORIGIN_ONLY"].entries()) {
      if (prior[i] === undefined) delete process.env[key];
      else process.env[key] = prior[i];
    }
  });
  for (const [site,repoId] of [["aigrounds","1176162073"],["modelarchviz","1253290016"]]) {
    process.env.GITHUB_REPOSITORY = "tsilva/" + site;
    process.env.GITHUB_REPOSITORY_ID = repoId;
    for (const value of ["", "false"]) {
      process.env.NEXT_ORIGIN_ONLY = value;
      assert.equal(await inspect(id,get(list(promote))),undefined);
      assert.equal(await inspect(id,get(list(promote,purge))),"gha-44-1");
      for (const change of [{conclusion:"failure"},{conclusion:"skipped"},{head_sha:"other"},{run_attempt:1}]) {
        await assert.rejects(inspect(id,get(list(promote,{...purge,...change}))));
      }
    }
    process.env.NEXT_ORIGIN_ONLY = "true";
    assert.equal(await inspect(id,get(list(promote))),"gha-44-1");
    assert.equal(await inspect(id,get(list())),undefined);
    await assert.rejects(inspect(id,get(list({...promote,conclusion:"failure"}))));
    process.env.GITHUB_REPOSITORY_ID = "1";
    assert.equal(await inspect(id,get(list(promote))),undefined);
  }
});

test("expanded page caching also requires this release's successful hostname purge",async()=>{
  const identity={...id,hostnamePurge:true};
  const host={...purge,name:"invalidate / purge",started_at:"11:05",completed_at:"11:06"};
  assert.equal(await inspect(identity,get(list(promote,purge))),undefined);
  assert.equal(await inspect(identity,get(list(promote,purge,host))),"gha-44-1");
  for(const change of [{head_sha:"other"},{run_attempt:1},{conclusion:"failure"},{started_at:"11:03"}]){
    await assert.rejects(inspect(identity,get(list(promote,purge,{...host,...change}))));
  }
});

test("ScummWEB can wait for a late hostname purge but never accept missing or failed evidence", async t => {
  const env = process.env;
  const keys = ["GITHUB_REPOSITORY", "GITHUB_REPOSITORY_ID"];
  const saved = keys.map(key => env[key]);
  t.after(() => keys.forEach((key, i) => {
    if (saved[i] === undefined) delete env[key];
    else env[key] = saved[i];
  }));
  env.GITHUB_REPOSITORY = "tsilva/scummweb";
  env.GITHUB_REPOSITORY_ID = "1194484994";
  const release = { ...id, hostnamePurge: true, cacheProbe: true };
  const host = { ...purge, name: "invalidate / purge", started_at: "11:06", completed_at: "11:07" };
  let clock = 0;
  const wait = snapshot => {
    clock = 0;
    return waitForPurge(release, path => get(snapshot())(path), async ms => { clock += ms; }, () => clock);
  };
  const late = () => clock < 13 * 60_000 ? list(promote, purge) : list(promote, purge, host);
  assert.equal(await wait(late), "gha-44-1");
  await assert.rejects(wait(() => list(promote, purge)), /Timed out/);
  assert.equal(clock, 30 * 60_000);
  await assert.rejects(wait(() => list(promote, purge, { ...host, conclusion: "failure" })), /did not succeed/);
  await assert.rejects(wait(() => list(promote, purge, { ...host, started_at: "11:01" })), /predates/);
  env.GITHUB_REPOSITORY_ID = "1";
  await assert.rejects(wait(late), /Unregistered/);
  assert.equal(clock, 0);
});

test("ScummWEB probe retries require the original ordered purge pair", async t => {
  const keys = ["GITHUB_REPOSITORY", "GITHUB_REPOSITORY_ID"];
  const saved = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, i) => {
    if (saved[i] === undefined) delete process.env[key];
    else process.env[key] = saved[i];
  }));
  process.env.GITHUB_REPOSITORY = "tsilva/scummweb";
  process.env.GITHUB_REPOSITORY_ID = "1194484994";
  const host = { ...purge, name: "invalidate / purge", started_at: "11:05", completed_at: "11:06" };
  const skipped = ["publish / refresh-pages", "invalidate"].map(name =>
    ({ ...promote, name, conclusion: "skipped" }));
  const current = [promote, ...skipped];
  const check = (original, retry = current) => inspect({ ...id, hostnamePurge: true }, path => {
    if (path.endsWith("/1/jobs?per_page=100")) return list(...original.map(job => ({ ...job, run_attempt: 1 })));
    if (path.endsWith("/2/jobs?per_page=100")) return list(...retry);
    return { run_started_at: path.endsWith("/1") ? "10:59" : "11:10" };
  });
  const complete = [promote, purge, host];
  assert.equal(await check(complete), "gha-44-1");
  assert.equal(await check([promote, purge]), undefined);
  assert.equal(await check(complete, [promote, skipped[0]]), undefined);
  assert.equal(await check(complete, [...current, { ...purge, status: "in_progress" }]), undefined);
  assert.equal(await check(complete, [promote, skipped[0], { ...skipped[1], head_sha: "other" }]), undefined);
  await assert.rejects(check([promote, purge, { ...host, conclusion: "failure" }]), /did not succeed/);
  await assert.rejects(check([{ ...promote, started_at: "10:58" }, purge, host]), /Unconfirmed/);
  await assert.rejects(check([promote, purge, { ...host, head_sha: "other" }]), /Wrong release/);
  await assert.rejects(check([promote, purge, { ...host, started_at: "11:03" }]), /predates/);
  await assert.rejects(check(complete, [...current, { ...purge, conclusion: "failure" }]), /did not succeed/);
  process.env.GITHUB_REPOSITORY_ID = "1";
  assert.equal(await check(complete), undefined);
});

test("AIGrounds keeps the hostname purge independent of browser verification", async t => {
  const keys = ["GITHUB_REPOSITORY", "GITHUB_REPOSITORY_ID", "NEXT_ORIGIN_ONLY"];
  const saved = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key, index) => {
    if (saved[index] === undefined) delete process.env[key];
    else process.env[key] = saved[index];
  }));
  process.env.GITHUB_REPOSITORY = "tsilva/aigrounds";
  process.env.GITHUB_REPOSITORY_ID = "1176162073";
  delete process.env.NEXT_ORIGIN_ONLY;
  const host = { ...purge, name: "invalidate / purge", started_at: "11:06", completed_at: "11:07" };
  let clock;
  function wait(snapshot, hostnamePurge = true) {
    clock = 0;
    return waitForPurge({ ...id, hostnamePurge, cacheProbe: hostnamePurge }, path => get(snapshot())(path),
      async ms => { clock += ms; }, () => clock);
  }
  const delayed = () => clock < 12 * 60_000 ? list(promote) :
    clock < 15 * 60_000 ? list(promote, purge) : list(promote, purge, host);
  assert.equal(await wait(delayed), "gha-44-1");
  assert(clock >= 15 * 60_000);
  await assert.rejects(wait(() => list(promote, purge)), /Timed out/);
  assert.equal(clock, 30 * 60_000);
  await assert.rejects(wait(() => list(promote, host)), /Timed out/);
  await assert.rejects(wait(() => list(purge, host)), /Timed out/);
  await assert.rejects(wait(() => list(promote, purge, { ...host, conclusion: "failure" })), /did not succeed/);
  await assert.rejects(wait(() => list(promote, purge, { ...host, run_attempt: 1 })), /Wrong release/);
  await assert.rejects(wait(() => list(promote, purge, { ...host, started_at: "11:02" })), /predates/);
  await assert.rejects(wait(delayed, false), /Timed out/);
  process.env.GITHUB_REPOSITORY_ID = "1";
  await assert.rejects(wait(delayed), /Unregistered/);

  const workflow = name => readFileSync(new URL("../../workflows/" + name + ".yml", import.meta.url), "utf8");
  const checks = workflow("cache-contract");
  const pages = checks.slice(checks.indexOf("\n  bundle-check:"));
  for (const source of [checks, workflow("nesvibes-cache")]) {
    assert.match(source, /timeout-minutes: \$\{\{ inputs.audit && 18 \|\| 38 \}\}/);
    assert.match(source, /if: \$\{\{ !inputs.audit \}\}[\s\S]*?wait.mjs" --cache-probe \| env -u GH_TOKEN/);
  }
  assert.match(pages, /needs: probe\s+if: >-\s+!cancelled\(\) && !inputs.audit && needs.probe.result == 'success'/);
  for (const [site, repoId] of [["aigrounds", "1176162073"], ["modelarchviz", "1253290016"], ["llame", "1174573273"]]) {
    assert(checks.split("REQUIRE_HOSTNAME_PURGE: ")[1].split("\n")[0].includes('"tsilva/' + site + '"'));
    assert(pages.includes("github.repository == 'tsilva/" + site + "' && github.repository_id == '" + repoId + "'"));
    assert(workflow("broker-next").split("\n  verify-pages:")[1].split("!contains(fromJSON(")[1].split(")")[0].includes(repoId));
  }
  assert.match(pages, /release-audit\/verify@[0-9a-f]{40}/);
  assert(pages.includes("pages: https://${{ github.event.repository.name }}.tsilva.eu/"));
  assert(pages.includes("asset-prefix: https://assets-${{ github.event.repository.name }}.tsilva.eu/site-assets/next"));
  assert.match(pages, /wait-for-purge: true/);
  assert.doesNotMatch(pages, /id-token: write|secrets\.|checkout@/);
  assert.match(workflow("refresh-cv"), /verify-pages:\s+needs: purge/);
});

test("every registered release can queue without weakening receipt checks", async t => {
  const sites = JSON.parse(readFileSync(new URL("./cache-sites.json", import.meta.url), "utf8"));
  const saved = process.env;
  t.after(() => { process.env = saved; });
  for (const [name, site] of Object.entries(sites)) {
    process.env = { ...saved, GITHUB_REPOSITORY: "tsilva/" + name, GITHUB_REPOSITORY_ID: site.id };
    delete process.env.NEXT_ORIGIN_ONLY;
    const { waitForPurge } = await import("./verify/wait.mjs?site=" + name);
    const cv = name === "curriculum-vitae";
    const single = site.purge.includes("/refresh-public-pages.yml@");
    const dual = ["aigrounds", "modelarchviz", "llame", "scummweb"].includes(name);
    const release = { ...id, attempt: 1, cacheProbe: true, hostnamePurge: single || dual };
    const first = { ...promote, run_attempt: 1, name: cv ? "Production / publish / promote" : promote.name };
    const page = { ...purge, run_attempt: 1, name: cv ? "refresh / purge" :
      name === "llame" ? "publish / refresh-llame / purge" : purge.name };
    const host = { ...page, name: "invalidate / purge", started_at: "11:05", completed_at: "11:06" };
    const receipts = [first, ...single ? [] : [page], ...single || dual ? [host] : []];
    let clock;
    function run(jobs) {
      clock = 0;
      const lookup = path => path.includes("/jobs?") ? list(...jobs()) : { run_started_at: "10:59" };
      return waitForPurge(release, lookup, async ms => { clock += ms; }, () => clock);
    }
    assert.equal(await run(() => clock < 15 * 60_000 ? [] :
      clock < 28 * 60_000 ? receipts.slice(0, -1) : receipts), "gha-44-1", name);
    assert(clock >= 28 * 60_000);
    await assert.rejects(run(() => receipts.slice(0, -1)), /Timed out/);
    assert.equal(clock, 30 * 60_000);
    for (const [change, error] of [[{ head_sha: "other" }, /Wrong release/],
      [{ run_attempt: 2 }, /Wrong release/], [{ conclusion: "cancelled" }, /did not succeed/],
      [{ started_at: "10:59" }, /predates/]]) {
      await assert.rejects(run(() => [...receipts.slice(0, -1), { ...receipts.at(-1), ...change }]), error);
      assert.equal(clock, 0);
    }
  }
});

test("DemoLab waits through queued delivery but still requires the matching page purge", async t => {
  for (const key of ["GITHUB_REPOSITORY", "GITHUB_REPOSITORY_ID"]) {
    const saved = process.env[key];
    t.after(() => {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    });
  }
  process.env.GITHUB_REPOSITORY = "tsilva/demolab";
  process.env.GITHUB_REPOSITORY_ID = "1497743468";
  let clock;
  function wait(snapshot) {
    clock = 0;
    return waitForPurge({ ...id, cacheProbe: true }, path => get(snapshot())(path), async ms => { clock += ms; }, () => clock);
  }
  // Promotion completed 10m43s after the preflight and purge completed at 11m09s.
  const delayed = () => clock < 643_000 ? list() : clock < 669_000 ? list(promote) : list(promote, purge);
  assert.equal(await wait(delayed), "gha-44-1");
  assert(clock >= 669_000);
  await assert.rejects(wait(() => list(promote)), /Timed out/);
  assert.equal(clock, 30 * 60_000);
  await assert.rejects(wait(() => list(promote, { ...purge, conclusion: "failure" })), /did not succeed/);
  await assert.rejects(wait(() => list(promote, { ...purge, head_sha: "other" })), /Wrong release/);
  await assert.rejects(wait(() => list(promote, { ...purge, started_at: "11:01" })), /predates/);
  process.env.GITHUB_REPOSITORY_ID = "1";
  await assert.rejects(wait(delayed), /Unregistered/);
  assert.equal(clock, 0);
});
