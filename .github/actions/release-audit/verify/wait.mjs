import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const cv = process.env.GITHUB_REPOSITORY === "tsilva/curriculum-vitae";
const uncachedNext = new Map([["tsilva/aigrounds","1176162073"],["tsilva/modelarchviz","1253290016"]]);
const promotion = cv ? "Production / publish / promote" : "publish / promote";
const singlePurge = ["tsilva/demosim","tsilva/minariviz","tsilva/dedrive","tsilva/waxon","tsilva/aipit","tsilva/dontflinch","tsilva/nesvibes","tsilva/modelviz","tsilva/embeddingviz"].includes(process.env.GITHUB_REPOSITORY);
const purge = singlePurge ? "invalidate / purge" : cv ? "refresh / purge" :
  process.env.GITHUB_REPOSITORY === "tsilva/llame" ? "publish / refresh-llame / purge" : "publish / refresh-pages / purge";

function completed(jobs, name, run, attempt, sha) {
  const found = jobs.filter(job => job.name === name);
  assert(found.length <= 1, "Ambiguous " + name);
  const job = found[0];
  if (!job) return;
  assert(job.run_id === run && job.run_attempt === attempt && job.head_sha === sha, "Wrong release job");
  if (job.status !== "completed") return;
  assert.equal(job.conclusion, "success", name + " did not succeed");
  assert(job.started_at && job.completed_at >= job.started_at, "Invalid job timestamps");
  return job;
}

function scummweb(hostnamePurge) {
  return hostnamePurge && process.env.GITHUB_REPOSITORY === "tsilva/scummweb" &&
    process.env.GITHUB_REPOSITORY_ID === "1194484994";
}

export async function inspect({run, attempt, sha, hostnamePurge=false}, get) {
  const base = "runs/" + run + "/attempts/";
  const list = async n => {
    const result = await get(base + n + "/jobs?per_page=100");
    assert(result.total_count <= 100, "Too many jobs for the release verifier");
    return result.total_count === result.jobs.length ? result.jobs : null;
  };
  const jobs = await list(attempt);
  if (!jobs) return;
  const promoted = completed(jobs, promotion, run, attempt, sha);
  const {GITHUB_REPOSITORY: repo, GITHUB_REPOSITORY_ID: id} = process.env;
  const needsPurge = !(process.env.NEXT_ORIGIN_ONLY === "true" &&
    uncachedNext.has(repo) && uncachedNext.get(repo) === id);
  if (!promoted) return;
  const requireHost = hostnamePurge && !singlePurge;
  const verifiedPurges = (snapshot, n) => {
    const refreshed = needsPurge ? completed(snapshot, purge, run, n, sha) : promoted;
    if (!refreshed) return false;
    if (needsPurge) assert(refreshed.started_at >= promoted.completed_at, "Purge predates promotion");
    if (requireHost) {
      const invalidated = completed(snapshot, "invalidate / purge", run, n, sha);
      if (!invalidated) return false;
      assert(invalidated.started_at >= refreshed.completed_at, "Hostname purge predates the page purge");
    }
    return true;
  };

  // A probe-only retry can replace both nested jobs with skipped wrappers.
  // Never mix purges from different attempts or substitute for a failed job.
  const copied = !verifiedPurges(jobs, attempt);
  if (copied && !(attempt > 1 && scummweb(hostnamePurge))) return;
  let snapshot = jobs;
  for (let n = attempt; n > Math.max(0, attempt - 10); n--) {
    if (n !== attempt) {
      snapshot = await list(n);
      if (!snapshot) return;
      const original = completed(snapshot, promotion, run, n, sha);
      assert(original && original.started_at === promoted.started_at &&
        original.completed_at === promoted.completed_at, "Unconfirmed original promotion");
    }
    if (copied && !verifiedPurges(snapshot, n)) {
      if (snapshot.some(job => job.name === purge || job.name === "invalidate / purge")) return;
      for (const wrapper of ["publish / refresh-pages", "invalidate"]) {
        const matches = snapshot.filter(job => job.name === wrapper);
        if (matches.length !== 1) return;
        const job = matches[0];
        if (job.run_id !== run || job.run_attempt !== n || job.head_sha !== sha ||
            job.status !== "completed" || job.conclusion !== "skipped") return;
      }
    }
    const start = (await get(base + n)).run_started_at;
    assert(start, "Missing attempt start");
    if (promoted.started_at >= start) {
      if (copied && !verifiedPurges(snapshot, n)) return;
      return "gha-" + run + "-" + n;
    }
  }
  throw Error("No matching promotion attempt");
}

export async function waitForPurge(identity, get, pause = sleep, now = Date.now) {
  const start = now();
  const demolab = process.env.GITHUB_REPOSITORY === "tsilva/demolab" &&
    process.env.GITHUB_REPOSITORY_ID === "1497743468";
  // The cache probe starts before staging. Standalone page jobs run after
  // their purge and can ship with only the verify directory checked out.
  if (identity.cacheProbe) {
    const sites = JSON.parse(readFileSync(new URL("../cache-sites.json", import.meta.url), "utf8"));
    const repo = process.env.GITHUB_REPOSITORY;
    const name = repo?.split("/")[1];
    const site = sites[name];
    assert(site && repo === "tsilva/" + name && site.id === process.env.GITHUB_REPOSITORY_ID,
      "Unregistered cache probe");
  }
  const timeout = (identity.cacheProbe ? 30 : 11) * 60_000;
  let polls = 0;
  while (now() - start < timeout) {
    polls++;
    try {
      const version = await inspect(identity, get);
      if (version && now() - start < timeout) {
        console.error("Confirmed release evidence", version, "polls", polls, "elapsed ms", now() - start);
        return version;
      }
    } catch (error) {
      if (!error.transient) throw error;
      console.error("Temporary GitHub status lookup failure");
    }
    const fastPolls = demolab ? 42 : 20;
    const elapsed = now() - start;
    if (elapsed >= timeout) break;
    const delay = elapsed >= 120_000 ? 10_000 : polls < fastPolls ? 1500 : 5000;
    await pause(Math.min(delay, timeout - elapsed));
  }
  throw Error("Timed out waiting for confirmed promotion and purge after " + timeout / 60_000 + " minutes");
}

async function get(path) {
  try {
    const { stdout } = await promisify(execFile)("gh",
      ["api", "repos/" + process.env.GITHUB_REPOSITORY + "/actions/" + path],
      { timeout: 10000, maxBuffer: 4194304 });
    return JSON.parse(stdout);
  } catch (error) {
    if (/HTTP (401|403|404)/.test(error.stderr || "")) throw Error("Cannot read this workflow attempt");
    throw Object.assign(Error("GitHub status unavailable"), { transient: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_SHA } = process.env;
  // Only this line goes to the browser process. An error closes the pipe empty.
  console.log(await waitForPurge({run: Number(GITHUB_RUN_ID), attempt: Number(GITHUB_RUN_ATTEMPT), sha: GITHUB_SHA,
    cacheProbe: process.argv[2] === "--cache-probe",
    hostnamePurge: process.env.REQUIRE_HOSTNAME_PURGE === "true"}, get));
}
