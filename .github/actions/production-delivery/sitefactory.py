"""Static public previews. No portal files, caller code, or Production promotion."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from urllib.parse import urlencode

import production_delivery as api
import vercel_fleet as fleet
from vercel_broker import require

CFG = dict(repository="tsilva/sitefactory", githubRepositoryId=1501042727,
           subject="repo:tsilva@26742/sitefactory@1501042727",
           vercelProjectId="prj_emBaaW9w786Cq1XvXJA0mCrsGl1n", vercelTeamId=fleet.TEAM,
           vault="c929ed72-fc94-4e0f-89a6-906c6fdd4247")
CALLER = ".github/workflows/production-delivery.yml"
WORKFLOW = "sitefactory.yml"
CALLER_HASH = "18209f76247de5aea35d05b5f581aefb32fbaeb798705c53ac46dae4d27c185b"
INPUT_HASH = "13e685a1225c72198efc3d80984fd083b3801d4b8753f38030a2de06cf428d97"
CDN = "https://assets-sitefactory.tsilva.eu"
PUBLISHER = "https://sitefactory-preview-publisher.eng-tiago-silva.workers.dev"
HOSTS = {"jct-demo.tsilva.eu": "launch", "japansites-jct.tsilva.eu": "proposal",
         "japansites.tsilva.eu": "proposal"}
BASELINE = {"proposal": "dpl_EtX2BU7m1gCr34BCzHb4tP3qAdk3", "launch": "dpl_DmCATXavc6TFqNxkVZy4ED6d3fed"}
TYPES = dict(avif="image/avif", jpg="image/jpeg", webp="image/webp", mp4="video/mp4",
             pdf="application/pdf", js="text/javascript", css="text/css", txt="text/plain",
             woff2="font/woff2", json="application/json")
IMMUTABLE = "public, max-age=31536000, immutable"
REF = re.compile(r"/assets/([a-f0-9]{64}\.[a-z0-9]+)")
PAGE = re.compile(r"launch/index\.html|proposal/(?:index|try|checkout|guest|baseline|baseline/[a-zA-Z0-9]+)\.html")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":")).encode()


def identity():
    require(api.required("GITHUB_REPOSITORY") == CFG["repository"]
            and api.required("GITHUB_REPOSITORY_ID") == str(CFG["githubRepositoryId"])
            and api.required("GITHUB_REPOSITORY_OWNER_ID") == api.required("GITHUB_ACTOR_ID") == "26742"
            and api.required("GITHUB_TRIGGERING_ACTOR") == "tsilva"
            and api.required("GITHUB_EVENT_NAME") == "workflow_dispatch")
    return fleet.revision(CFG, CALLER, CALLER_HASH)


def release():
    run = api.required("GITHUB_RUN_ID")
    require(re.fullmatch("[1-9][0-9]{0,19}", run) and api.required("GITHUB_RUN_ATTEMPT") == "1")
    return "gha-" + run + "-1"


def inputs(root):
    inventory = hashlib.sha256()
    pages, assets = {}, {}
    for path in sorted(root.rglob("*"), key=lambda p: p.as_posix()):
        require(not path.is_symlink())
        if path.is_dir():
            continue
        name = path.relative_to(root).as_posix()
        require(path.is_file() and path.stat().st_size <= 32 * 1024**2)
        data = path.read_bytes()
        sha = digest(data)
        inventory.update(f"{name} {sha}\n".encode())
        if PAGE.fullmatch(name):
            pages[name] = data.decode()
        else:
            require(name == f"assets/{sha}{path.suffix}" and path.suffix[1:] in TYPES)
            assets[path.name] = data
    require(inventory.hexdigest() == INPUT_HASH)
    return pages, assets


def entry(data, suffix):
    sha = digest(data)
    filename = "publication.json" if suffix == "json" else "file." + suffix
    key = f"site-assets/{sha}/{filename}"
    return dict(key=key, sha256=sha, size=len(data), contentType=TYPES[suffix],
                cacheControl=IMMUTABLE, url=f"{CDN}/{key}?v={sha}")


def build(root):
    pages, assets = inputs(root)
    urls, objects, pending = {}, {}, set()

    def rewrite(text):
        result = REF.sub(lambda m: resolve(m[1]), text)
        require("/assets/" not in result)
        return result

    def resolve(name):
        if name in urls:
            return urls[name]
        require(name not in pending and name in assets)
        pending.add(name)
        data = assets[name]
        ext = name.split(".")[-1]
        if ext in ("css", "js"):
            # Old open tabs can still ask for the original hashed scripts.
            prior = entry(data, ext)
            objects[prior["key"]] = (prior, data)
            data = rewrite(data.decode()).encode()
        info = entry(data, ext)
        objects[info["key"]] = (info, data)
        urls[name] = info["url"]
        pending.remove(name)
        return info["url"]

    revision = re.compile(r'"revision":"([a-f0-9]{64})"')
    require(revision.findall(pages["launch/index.html"]) ==
            revision.findall(pages["proposal/checkout.html"]) and revision.search(pages["launch/index.html"]))
    html = {}
    for name, page in pages.items():
        # The old phone measurements apply to same-origin bytes only.
        if name == "proposal/index.html":
            page = re.sub(r'<button [^>]*id="compare-details".*?</dialog>',
                          "Scroll each site independently.", page, count=1, flags=re.S)
            require('id="compare-details"' not in page)
        html[name] = (rewrite(page) + f"\n<!-- {release()} -->\n").encode()
    require(urls.keys() == assets.keys())
    manifest = encode([objects[k][0] for k in sorted(objects)])
    info = entry(manifest, "json")
    objects[info["key"]] = (info, manifest)
    return html, list(objects.values()), info["sha256"]


def publisher_token():
    url = api.required("ACTIONS_ID_TOKEN_REQUEST_URL")
    url += ("&" if "?" in url else "?") + urlencode({"audience": PUBLISHER})
    return api.request("GET", url, api.required("ACTIONS_ID_TOKEN_REQUEST_TOKEN"))["value"]


def put_asset(item, data, token):
    headers = {"Content-Type": item["contentType"], "Authorization": "Bearer " + token,
               "X-Asset-SHA256": item["sha256"], "User-Agent": "production-delivery"}
    request = urllib.request.Request(PUBLISHER + "/" + item["key"], data, headers, method="PUT")
    opener = urllib.request.build_opener(api.NoRedirect())
    # Only replay the same immutable bytes. Never retry auth or content errors.
    for attempt in range(3):
        try:
            with opener.open(request, timeout=90) as response:
                require(response.status in (201, 204))
                return
        except urllib.error.HTTPError as error:
            error.close()
            if error.code not in (408, 429, 500, 502, 503, 504) or attempt == 2:
                raise api.ProviderHTTPError(error.code) from None
        except (TimeoutError, ConnectionError):
            if attempt == 2:
                raise
        time.sleep(2 ** attempt)


def upload(objects):
    token = publisher_token()
    started = time.monotonic()

    def check(group):
        result = api.request("POST", PUBLISHER + "/verify", token, [row for row, _ in group])
        missing = result["missing"]
        require(result["checked"] == len(group) and isinstance(missing, list)
                and all(type(i) is int and 0 <= i < len(group) for i in missing))
        return [group[i] for i in missing]

    def put(pair):
        item, data = pair
        put_asset(item, data, token)

    groups = [objects[i:i+24] for i in range(0, len(objects), 24)]
    with ThreadPoolExecutor(max_workers=5) as pool:
        missing = [obj for group in pool.map(check, groups) for obj in group]
        for i in range(0, len(missing), 48):
            if time.monotonic() - started > 150:
                token, started = publisher_token(), time.monotonic()
            list(pool.map(put, missing[i:i+48]))
        token = publisher_token()
        require(not any(pool.map(check, groups)))
    print("Verified storage", len(objects), "uploaded", len(missing), flush=True)


def get(url, headers, limit):
    request = urllib.request.Request(url, headers={"User-Agent": "SiteFactory release verifier", **headers})
    with urllib.request.build_opener(api.NoRedirect()).open(request, timeout=60) as response:
        require(response.status == 200 and not response.headers.get("cf-mitigated"))
        data = response.read(limit + 1)
        require(len(data) <= limit)
        return response.headers, data


def verify_asset(pair):
    item, _ = pair
    for attempt in range(5):
        try:
            headers, data = get(item["url"], {"Origin": "https://japansites-jct.tsilva.eu"}, item["size"])
        except urllib.error.HTTPError as error:
            if error.code not in (404, 502, 503, 504) or attempt == 4:
                raise
        else:
            require(digest(data) == item["sha256"] and len(data) == item["size"]
                    and headers.get_content_type() == item["contentType"]
                    and headers.get("Access-Control-Allow-Origin") == "*"
                    and headers.get("Cache-Control") == IMMUTABLE)
            if headers.get("CF-Cache-Status") == "HIT":
                return
        time.sleep(1 + attempt)
    raise ValueError("No verified cache hit")


def seal(html, manifest):
    return digest(encode(dict(release=release(), commit=api.required("GITHUB_SHA"), manifest=manifest,
                              files={k: digest(v) for k, v in html.items()})))


def publish(root, output):
    identity()
    html, objects, manifest = build(root)
    upload(objects)
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(verify_asset, objects))
    print("Verified exact CDN bytes and cache hits", len(objects), flush=True)
    for name, data in html.items():
        path = output / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    with open(api.required("GITHUB_OUTPUT"), "a") as out:
        print("manifest=" + manifest, file=out)
        print("receipt=" + seal(html, manifest), file=out)


def routes(kind):
    common = {"X-Robots-Tag": "noindex, nofollow, noarchive", "Referrer-Policy": "no-referrer",
              "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store",
              "CDN-Cache-Control": "no-store"}
    page = {**common, "X-Frame-Options": "DENY", "Link": "<" + CDN + ">; rel=preconnect"}
    rules = [dict(src=r"^/assets/([a-f0-9]{64})[.](js|css|txt|jpg|webp|pdf|mp4|avif|woff2)$",
                  status=307, headers={**common, "Location": CDN + "/site-assets/$1/file.$2?v=$1"})]
    home = "^/(?:index[.]html)?$"
    if kind == "proposal":
        home = "^/(?:index[.]html|japan-custom-tours/?|)$"
        frame = {**page, "X-Frame-Options": "SAMEORIGIN"}
        sandbox = ("default-src 'none'; img-src 'self' data: " + CDN + "; style-src 'unsafe-inline'; "
                   "frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox")
        for src, headers in [(r"^/(?:try|checkout)[.]html$", page),
                             (r"^/guest[.]html$", frame),
                             (r"^/baseline(?:/[A-Za-z0-9]+)?[.]html$", {**frame, "Content-Security-Policy": sandbox})]:
            rules.append({"src": src, "headers": headers, "continue": True})
    rules += [dict(src=home, headers=page, dest="/index.html"), dict(handle="filesystem"),
              dict(src="^/.*$", headers=common, status=404)]
    return dict(version=3, routes=rules)


def current():
    result = {}
    for host in HOSTS:
        item = api.vercel_request(CFG, "GET", "/v4/aliases/" + host)
        require(item["alias"] == host and item["projectId"] == CFG["vercelProjectId"]
                and not item.get("redirect"))
        result[host] = api.deployment_id(item["deploymentId"])
    return result


def preview(deployment):
    row = api.vercel_request(CFG, "GET", "/v13/deployments/" + api.deployment_id(deployment))
    require(row["projectId"] == CFG["vercelProjectId"] and row["id"] == deployment
            and row["readyState"] == "READY" and row["target"] in (None, "preview")
            and re.fullmatch(r"sitefactory-[a-z0-9-]+-tsilvas-projects[.]vercel[.]app", row["url"]))
    return row


def stage(kind, html, tags):
    args = [api.required("RUNNER_TEMP") + "/verified-vercel-cli/node_modules/.bin/vercel",
            "deploy", "--prebuilt", "--environment", "preview", "--archive=tgz", "--yes", "--non-interactive"]
    tags = dict(tags, sitefactoryPreview=kind)
    for k, v in tags.items():
        args.extend(["--meta", k + "=" + v])
    with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as home:
        target = Path(root) / ".vercel/output"
        target.mkdir(parents=True)
        (target / "config.json").write_bytes(encode(routes(kind)))
        for key, data in html.items():
            if key.startswith(kind + "/"):
                dest = target / "static" / key.split("/", 1)[1]
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(data)
        env = dict(PATH=os.environ["PATH"], HOME=home, CI="true", VERCEL_TELEMETRY_DISABLED="1",
                   VERCEL_ORG_ID=fleet.TEAM, VERCEL_PROJECT_ID=CFG["vercelProjectId"],
                   VERCEL_TOKEN=api.required("VERCEL_TOKEN"))
        result = subprocess.run(args, cwd=root, env=env, capture_output=True, timeout=360)
        if result.returncode:
            from fleet_delivery import upload_failure
            print("Preview submission failed", kind, result.returncode, upload_failure(result), flush=True)
            raise ValueError("Preview command failed")
        response = json.loads(result.stdout)
        require(response["status"] == "ok")
        deployment = api.deployment_id(response["deployment"]["id"])
    row = preview(deployment)
    require(not row.get("aliasError") and row.get("checksConclusion") != "failed"
            and row["prebuilt"] is True and not set(row.get("alias") or []).intersection(HOSTS)
            and all(row["meta"].get(k) == v for k, v in tags.items()))
    print("READY", kind, deployment, flush=True)
    return deployment


def assign(host, deployment):
    require(host in HOSTS)
    api.vercel_request(CFG, "POST", "/v2/deployments/" + api.deployment_id(deployment) + "/aliases",
                       {"alias": host})


# The edge may insert one Web Analytics script immediately before </body>.
# Only accept the known external script and inert attributes, with no body.
BEACON = re.compile(
    rb'<script(?P<attrs>(?:\s+(?:defer|src="https://static\.cloudflareinsights\.com/beacon\.min\.js(?:/v[a-zA-Z0-9]+)?"'
    rb'|integrity="sha512-[a-zA-Z0-9+/=]+"|crossorigin="anonymous"'
    rb"""|data-cf-beacon='[^'<>]+'|data-cf-beacon="[^"<>]+"))+)></script>(?=\s*</body>)"""
)


def body_match(data, expected_hash):
    if digest(data) == expected_hash:
        return "exact"
    match = BEACON.search(data)
    if not match or len(re.findall(rb"\s(?:src|data-cf-beacon)=", match["attrs"])) != 2 \
            or b" src=" not in match["attrs"] or b" data-cf-beacon=" not in match["attrs"]:
        return None
    prefix, suffix = data[:match.start()], data[match.end():]
    # Cloudflare may also append a newline after the injected script.
    for extra in (b"", b"\n", b"\r\n"):
        if suffix.startswith(extra) and digest(prefix + suffix[len(extra):]) == expected_hash:
            return "Cloudflare Web Analytics"
    return None


def preconnect(headers):
    link = re.compile(r'(?:^|,)\s*<' + re.escape(CDN) + r'/?\s*>\s*;\s*rel="?preconnect"?(?=\s*(?:;|,|$))')
    return any(link.search(value) for value in headers.get_all("Link", []))


def page_policy(headers):
    cache = headers.get("Cache-Control", "").lower()
    return ("no-store" in cache and "private" in cache
            and "noindex" in headers.get("X-Robots-Tag", "").lower()
            and headers.get("CF-Cache-Status") in ("DYNAMIC", "BYPASS")
            and headers.get_content_type() == "text/html")


def live_pages(kind):
    names = {"/": "index.html"}
    if kind == "proposal":
        names.update({"/japan-custom-tours": "index.html", "/guest.html": "guest.html",
                      "/checkout.html": "checkout.html", "/try.html": "try.html",
                      "/baseline.html": "baseline.html"})
    return names


def live(html):
    for host, kind in HOSTS.items():
        for route, key in live_pages(kind).items():
            expected = html[kind + "/" + key]
            marker = f"<!-- {release()} -->".encode()
            require(expected.count(marker) == 1)
            for attempt in range(10):
                headers, data = get("https://" + host + route, {}, 512 * 1024)
                if not page_policy(headers):
                    print("Invalid page policy", host, route, flush=True)
                    raise ValueError("Invalid public preview headers")
                checks = {"release": data.count(marker) == 1,
                          "content": bool(body_match(data, digest(expected))),
                          "preconnect": preconnect(headers)}
                if all(checks.values()):
                    break
                if attempt in (0, 9):
                    print("Preview mismatch", host, route, [k for k, ok in checks.items() if not ok],
                          "size", len(data), "expected", len(expected), flush=True)
                time.sleep(3)
            else:
                raise ValueError("Stale public preview")
        print("Verified", host, release(), flush=True)


def switch(old, new, html):
    require(new["proposal"] != new["launch"] and not set(new.values()).intersection(old.values()))
    expected = dict(old)
    try:
        for host, kind in HOSTS.items():
            require(current() == expected)
            assign(host, new[kind])
            expected[host] = new[kind]
        require(current() == expected)
        live(html)
        require(current() == expected)
    except Exception:
        # Never overwrite an independent alias change, even on a lost response.
        for host, kind in reversed(list(HOSTS.items())):
            if current()[host] == new[kind]:
                assign(host, old[host])
        require(current() == old)
        print("Previous aliases restored", flush=True)
        raise


def deploy(root):
    sha, pin = identity()
    manifest = api.required("PUBLIC_MANIFEST")
    require(re.fullmatch("[a-f0-9]{64}", manifest))
    html = {}
    for path in root.rglob("*"):
        require(not path.is_symlink())
        if path.is_dir():
            continue
        name = path.relative_to(root).as_posix()
        require(PAGE.fullmatch(name) and path.stat().st_size <= 512 * 1024)
        html[name] = path.read_bytes()
    receipt = seal(html, manifest)
    require(html and receipt == api.required("VERIFIED_RECEIPT"))
    print("Verified CDN receipt and sealed pages", receipt, flush=True)
    access = fleet.login(CFG, sha, pin, WORKFLOW, CALLER)
    os.environ["VERCEL_TOKEN"] = fleet.read(CFG, access)
    try:
        old = current()
        require(len(set(old.values())) == 2 and len({old[h] for h in HOSTS if HOSTS[h] == "proposal"}) == 1)
        for host, kind in HOSTS.items():
            previous = old[host]
            row = preview(previous)
            require(previous == BASELINE[kind] or
                    (row["prebuilt"] is True and row["meta"].get("sitefactoryPreview") == kind
                     and re.fullmatch("[a-f0-9]{64}", row["meta"].get("sitefactoryReceipt", ""))))
        print("Rollback targets", old, flush=True)
        tags = dict(prebuiltCommit=sha, prebuiltRun=api.required("GITHUB_RUN_ID"),
                    prebuiltRunAttempt="1", sitefactoryPublicManifest=manifest, sitefactoryReceipt=receipt)
        new = {kind: stage(kind, html, tags) for kind in ("launch", "proposal")}
        require(identity() == (sha, pin))
        switch(old, new, html)
    finally:
        os.environ.pop("VERCEL_TOKEN", None)


if __name__ == "__main__":
    import sys
    try:
        if sys.argv[1:] == ["publish"]:
            publish(Path(api.required("RUNNER_TEMP")) / "inputs", Path(api.required("RUNNER_TEMP")) / "sealed")
        elif sys.argv[1:] == ["deploy"]:
            deploy(Path(api.required("RUNNER_TEMP")) / "sealed")
        else:
            raise ValueError()
    except Exception as error:
        # Avoid provider messages and CLI output that may contain credentials.
        import traceback
        trace = traceback.extract_tb(error.__traceback__)
        if isinstance(error, (api.ProviderHTTPError, urllib.error.HTTPError)):
            status = error.status if isinstance(error, api.ProviderHTTPError) else error.code
            print("HTTP status", status, flush=True)
        print("Stopped:", type(error).__name__, [(t.name, t.lineno) for t in trace], flush=True)
        sys.exit(1)
