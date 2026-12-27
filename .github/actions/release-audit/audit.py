"""Read GitHub promotion evidence and compare small, successful audit receipts."""
import io
import json
import os
import re
import subprocess
import sys
import zipfile
from pathlib import Path
from urllib.parse import urlsplit

CATEGORIES = ("performance", "accessibility", "best-practices", "seo")
RECEIPT = "lighthouse-baseline-v1"
REPORT = Path(".internal/evidence/lighthouse-ci/summary.json")


def api(path, binary=False):
    data = subprocess.check_output(["gh", "api", "repos/" + os.environ["GITHUB_REPOSITORY"] + "/actions/" + path],
                                   timeout=25)
    return data if binary else json.loads(data)


def promoted(get=api):
    # A docs-only push can be newer than the live deployment. A post-promotion
    # failure also leaves a release live, so inspect the promotion job itself.
    name = "Production / publish / promote" if os.environ.get("GITHUB_REPOSITORY") == "tsilva/curriculum-vitae" else "publish / promote"
    for page in range(1, 5):
        runs = get(f"workflows/production-delivery.yml/runs?branch=main&per_page=25&page={page}")["workflow_runs"]
        for run in runs:
            if str(run["id"]) == os.environ.get("GITHUB_RUN_ID") or (
                    run.get("event") == "workflow_dispatch" and run.get("display_title") == "Audit public HTML cache"):
                continue
            if run["head_branch"] != "main" or run["event"] not in ("workflow_run", "workflow_dispatch"):
                continue
            rid, attempt = int(run["id"]), int(run["run_attempt"])
            # Yomiru's automatic runs sync configuration only.
            if os.environ.get("GITHUB_REPOSITORY") == "tsilva/yomiru" and not re.fullmatch(
                    r"Release Yomiru [0-9a-f]{40}", run.get("display_title", "")):
                continue
            if run["status"] != "completed":
                raise ValueError("Production delivery in progress. Retry after it completes.")
            # Retrying just a failed page check does not create a new deployment.
            # GitHub can copy earlier jobs into a new attempt with a new job ID
            # and run_attempt, but their original execution times are preserved.
            start = run["run_started_at"]
            for attempt in range(attempt, max(0, attempt - 10), -1):
                result = get(f"runs/{rid}/attempts/{attempt}/jobs?per_page=100")
                if result["total_count"] != len(result["jobs"]):
                    raise ValueError("Incomplete promotion evidence")
                jobs = [job for job in result["jobs"] if job["run_id"] == rid and job["run_attempt"] == attempt
                        and job["head_sha"] == run["head_sha"] and job["conclusion"] == "success"]
                promotion = next((job for job in jobs if job["name"] == name), None)
                if promotion:
                    if attempt != run["run_attempt"]:
                        start = get(f"runs/{rid}/attempts/{attempt}")["run_started_at"]
                    if promotion["started_at"] >= start:
                        return f"gha-{rid}-{attempt}"
                    if attempt == 1:
                        raise ValueError("Invalid promotion timestamp")
                    continue
                names = {job["name"] for job in result["jobs"]}
                # A nested release may be skipped on an already-live retry.
                # Only look back in this exact run, never invent a promotion.
                if (os.environ.get("GITHUB_REPOSITORY") == "tsilva/yomiru" and attempt > 1
                        and any(job["name"] == "inspect" for job in jobs)
                        and any(job["name"] == "publish" and job["conclusion"] == "skipped"
                                for job in result["jobs"])):
                    continue
                if name in names or "publish / verify-pages" not in names:
                    break
            if run["conclusion"] == "success" and not any(
                job["name"] in ("Check for documentation or test changes",
                                "eligibility / Check for documentation or test changes",
                                "Check for documentation-only changes") and any(
                    step["name"] == "Record intentional delivery skip" and step["conclusion"] == "success"
                    for step in job["steps"]) for job in jobs):
                raise ValueError("Missing promotion or explicit delivery skip")
        if len(runs) < 25:
            break
    raise ValueError("No confirmed Production promotion")


def previous(url, get=api):
    artifacts = get(f"artifacts?name={RECEIPT}&per_page=30")["artifacts"]
    for item in sorted(artifacts, key=lambda a: a["created_at"], reverse=True):
        if item["expired"] or item["size_in_bytes"] > 16384 or item["name"] != RECEIPT:
            continue
        run = get("runs/" + str(int(item["workflow_run"]["id"])))
        if (run["path"] != ".github/workflows/lighthouse-ci.yml" or run["head_branch"] != "main"
                or run["event"] not in ("schedule", "workflow_dispatch") or run["conclusion"] != "success"):
            continue
        data = get("artifacts/" + str(int(item["id"])) + "/zip", binary=True)
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            if archive.getinfo("baseline.json").file_size > 4096:
                raise ValueError("Oversized audit receipt")
            record = json.loads(archive.read("baseline.json"))
        if record["url"] == url and record["attempt"] == run["run_attempt"] and record["run"] == run["id"]:
            return record
    return None


def plan(event, deployment, prior):
    if event not in ("schedule", "workflow_dispatch"):
        raise ValueError("Expected schedule or manual dispatch")
    return event == "workflow_dispatch" or not prior or prior["deployment"] != deployment


def compare(report, expected, prior):
    samples = report["samples"]
    if report["deployment"] != expected or len(samples) != 3:
        raise ValueError("Expected three samples from the selected deployment")
    sample, = [sample for sample in samples if sample["representative"]]
    scores = {}
    lines = ["| Category | Score | Previous | Change |", "| --- | ---: | ---: | ---: |"]
    for category in CATEGORIES:
        score = sample["scores"][category]
        if type(score) not in (int, float) or not 0 <= score <= 1:
            raise ValueError("Invalid Lighthouse score")
        current = scores[category] = round(score * 100)
        before = int(prior["scores"][category]) if prior else None
        delta = f"{current - before:+d}" if prior else "-"
        lines.append(f"| {category} | {current} | {before if prior else '-'} | {delta} |")
        if prior and current < before:
            print(f"::warning::Lighthouse {category} decreased from {before} to {current}.")
    return scores, "\n".join(lines)


def main(mode):
    env = os.environ
    url = env["AUDIT_URL"]
    target = urlsplit(url)
    if (target.scheme != "https" or not target.hostname or target.username is not None
            or target.query or target.fragment or re.search(r"\s", url)):
        raise ValueError("Expected a public HTTPS page")
    temp = Path(env["RUNNER_TEMP"])
    prior_file = temp / "prior-audit.json"
    if mode == "plan":
        deployment = promoted()
        prior = previous(url)
        prior_file.write_text(json.dumps(prior))
        audit = plan(env["GITHUB_EVENT_NAME"], deployment, prior)
        with open(env["GITHUB_OUTPUT"], "a") as out:
            print(f"deployment={deployment}\naudit={str(audit).lower()}", file=out)
        summary = f"Auditing {deployment}." if audit else f"Already audited {deployment}. Skipping Lighthouse."
    elif mode == "record":
        deployment = env["EXPECTED"]
        scores, summary = compare(json.loads(REPORT.read_text()), deployment, json.loads(prior_file.read_text()))
        record = dict(url=url, deployment=deployment, scores=scores,
                      run=int(env["GITHUB_RUN_ID"]), attempt=int(env["GITHUB_RUN_ATTEMPT"]))
        (temp / "baseline.json").write_text(json.dumps(record))
    else:
        raise ValueError("Unexpected audit mode")
    print(summary)
    with open(env["GITHUB_STEP_SUMMARY"], "a") as out:
        print(summary, file=out)


if __name__ == "__main__":
    main(sys.argv[1])
