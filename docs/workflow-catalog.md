# Workflow catalog and release requirements

## Reusable workflows

| Workflow | Purpose |
|---|---|
| `ci.yml` | Callable Python CI interface for repositories with a uv project |
| `test.yml` | Install with uv and run pytest |
| `node-pnpm-ci.yml` | Set up Node and pnpm, install from the lockfile, and run the caller's checks |
| `dependency-review.yml` | Check introduced dependencies for high or critical vulnerabilities |
| `locked-dependency-review.yml` | Scan tracked lockfiles and Go modules for known vulnerabilities with OSV-Scanner |
| `secret-scanning.yml` | Scan added commits or checked-out files for committed secrets |
| `agentscumm-ci.yml` | Run owner-reviewed AgentSCUMM integration checks against the pinned private ScummBench gateway |
| `release.yml` | Compose testing with a GitHub release |
| `python-release-build.yml` | Check the version tag and prepare verified Python distributions for caller-owned publishing |
| `create-release.yml` | Create a GitHub release without publishing a Python package |
| `sync-description.yml` | Validate the marked README tagline and sync the repository description |
| `production-ci-check.yml` | Verify completed CI for the exact Production commit and run the caller's delivery boundary tests |
| `sitefactory.yml` | [Deliver public previews](../.github/actions/production-delivery/README.md#sitefactory-previews) with verified assets and separate alias groups |
| `worker-release.yml` | [Build and release one enrolled Cloudflare Worker](worker-delivery.md) from an exact owner dispatch |
| `vercel-fleet.yml` | [Broker registered Production deployments](../.github/actions/production-delivery/README.md#registered-production-delivery) with isolated jobs and verified receipts |
| `vercel-fleet-import.yml` | [Import a registered Vercel binding](../.github/actions/production-delivery/README.md#temporary-vercel-fleet-import) with temporary owner authorization |
| `embeddingviz-delivery.yml` | [Stage and promote EmbeddingViz](../.github/actions/production-delivery/README.md#embeddingviz-production-broker) through the pinned Infisical broker |
| `production-vercel-project-check.yml` | Verify exact-commit CI and the pinned Vercel destination for callers with no runtime keys to sync |
| `parity-reader.yml` | [Deliver fixed, verified private inputs](../.github/actions/production-delivery/README.md#private-parity-inputs) to the same-run `parity-inputs` action |
| `gradlab-host.yml` | [Deliver registered host bindings](../.github/actions/production-delivery/README.md#gradlab-host-bindings) to a one-time recipient |
| `gradlab-modal.yml` | [Verify or deploy the registered GradLab evaluator](../.github/actions/production-delivery/README.md#gradlab-modal-delivery) on owner dispatch |
| `cv-sync-publish.yml` | [Verify or publish generated CV data](../.github/actions/production-delivery/README.md#cv-data-publication) using only the registered App installation |
| `automation-import.yml` | [One-time, owner-dispatched environment import](../.github/actions/production-delivery/README.md#one-time-automation-import) into an empty dedicated project |
| `automation-repository-import.yml` | [One-time, owner-dispatched repository import](../.github/actions/production-delivery/README.md#one-time-automation-import) into an empty dedicated project |
| `production-delivery.yml` | Sync approved Production secrets and deploy the exact CI-passing commit, or run [Waxon migrations](../.github/actions/production-delivery/README.md#waxon-database-migrations) with `waxon_migrations_only: true` |
| `vercel-prebuilt.yml` | Build and stage an exact-commit Vercel artifact |
| `production-sentry-static-prebuilt.yml` | Build a Vercel artifact with Sentry error monitoring and release source maps for browser JavaScript |
| `production-sentry-fleet-prebuilt.yml` | Build and stage a Vercel artifact, upload its encrypted source maps through the trusted Sentry reader, then promote the verified deployment |
| `production-prebuilt-pipeline.yml` | Run the standard Production sequence in one call: CI check, secret scan, runtime sync, then the Sentry prebuilt release |
| [`daily-lighthouse.yml`](caller-guide.md#daily-production-audits) | Audit a changed Production release daily or run manually |
| `lighthouse-ci.yml` | Audit a live public page and publish representative Lighthouse scores |
| `protected-lighthouse-ci.yml` | Audit protected Production pages using Vercel Trusted Sources and report category scores |

The [R2 prebuilt workflow](caller-guide.md#stage-a-prebuilt-r2-release)
stages one unaliased Vercel deployment while transferring an incremental
asset manifest and encrypted source maps. Registered callers can select
Next.js extraction and run verification alongside the isolated publishers.

The opt-in [publish-r2-assets action](caller-guide.md#publish-immutable-r2-assets)
checks an exact build manifest and uploads only missing public files. It runs in a
separate Production job before promotion. Standard deployments stay unchanged.

Use the [verify-release-source action](../.github/actions/verify-release-source/action.yml)
immediately after a full-history checkout in each release job. Pin the action
to a reviewed commit. Set `dispatch-branch` to the project's fixed release
branch (`main` or `turbo`) and pass `${{ inputs.ref }}` as `dispatch-sha`.
On a tag push the checkout must match the event SHA. A manual run must start
on the specified branch and check out the requested full commit from that
branch's history. The caller owns tag selection and permission to publish.

The composite `check-version` action reads a static or Hatch-managed project version and reports whether its Git tag already exists.

## Release requirements

### Verified HTML cache policy

Reserve the run title `Audit public HTML cache` for read-only scheduled
and manual audits. Use `Production delivery` for Next.js release runs
to preserve the exact configuration identity. Keep the approved reader
pin independent of nonprivileged caller changes. Reuse an existing zone
rule when the request filters and TTL agree. Review the Free rule budget
before adding a rule and test all hostnames affected by shared changes.
Keep each expression within the dashboard editor's 4,000-character limit.
Compare the saved expression with its reviewed digest after each edit.

Registered sites call `cache-contract.yml` as `cache` from the exact main
`production-delivery.yml` workflow. Run it alongside staging on publishing
runs. For read-only checks use `audit: true` on a daily schedule and manual
cache-only dispatch. Exclude both triggers from delivery, synchronization
and purge jobs. Use the run title `Audit public HTML cache` to distinguish
these checks from a release. Keep Lighthouse independent of these checks.

NESVibes pins `nesvibes.yml`, `nesvibes-cache.yml` and
`refresh-public-pages.yml` together. Register the normalized caller digest
and review the exact broker, cache reader and hostname purge revisions.
Deploy `.github/actions/nesvibes/worker.mjs` with `REVISION` set to that
commit and only the `SITE_ASSETS` R2 binding for `nesvibes-site-assets`.
The uploader accepts a Production OIDC token for the registered caller.
Use GET and HEAD CORS for `https://nesvibes.tsilva.eu` on the asset domain.
The prebuilt job packages the post-Sentry module graph and individual ROMs.
Install the standalone `monitor.mjs` as `nesvibes-edge-monitor` with its
single `__REVIEWED_SHA__` replaced by the same full commit. Keep the monitor
on its workers.dev hostname with no bindings or site routes. It accepts
only the reviewed GitHub identities and requests fixed public paths without
forwarding credentials. Verify cache hits and synthetic bypasses in preview.
The shared R2 verifier checks every observed object against the sealed
manifest. Both the monitor and the runner identify public reads as
`NESVibes-Release-Verification`. Only a confirmed Cloudflare challenge
triggers an independent read of the same allowlisted target from the runner.
If both HTTP observers receive a challenge, the locked release browser checks
the same HTML probe in a fresh context. It verifies the headers sent on the
network and blocks redirects, scripts and subresources. The usual freshness,
cache and bypass checks still apply. For Speed Brain, the browser always
requests the game page and its prefetch. Both must return HTTP 200 and a
cache hit for the expected release. A verification-only retry requires the
original promotion and purge evidence plus two new cache hits for that
release. It does not claim another eviction. Same-repository pull requests on
`codex/nesvibes-*` branches exercise the browser against the public homepage
and sample game routes before rollout. Challenge pages, redirects, response
cookies and integrity failures never count as evidence.
Verify immutable bytes before promotion and check all published pages
against the release marker after the hostname purge. A stage-only run
uploads and verifies assets without promoting or invalidating the site.

Riftburn uses owner dispatch for website releases. Run the existing
arena workflow separately only for an authorized server change. Prepare
Vite tools during sync, then require both the shared sync check and the
local registration check. A successful prior promotion can supply a transfer
hint on the first attempt. Full transfers and retries require no hint.
Verify every object even on incremental releases. Match the early artifact
IDs, digest and transfer mode to the completed stage before promotion.
After promotion purge only the website hostname `riftburn.tsilva.eu`.
This clears variants keyed by Origin without evicting the separate asset
host. Both the post-promotion and daily checks require a warm copy of the
expected release with and without the explicit site Origin header.

The shared zone has five ordered request rules and two response rules.
The request rules cover versioned public files and the catalog, the one-year
200-only ScummVM runtime exception, an application bypass, explicit immutable
game and subtitle assets, and anonymous public pages. Keep the bypass ahead
of the public exceptions. A version parameter alone must never re-enable
a private page. The response rules retain the ScummWEB edge lifetime and
prevent storage of failed Next.js asset reads on the reviewed hosts.

Allow anonymous GETs with `Sec-Purpose: prefetch` to reuse eligible HTML.
On nested pages accept `Purpose: prefetch` only alongside that browser header.
Keep the existing cookie, authorization, query, range, Origin and Next.js
data exclusions. Cloudflare Speed Brain can refuse a cold prefetch with
HTTP 503 without contacting the origin. After a normal request warms a
sample page, require a prefetch HIT for the promoted release. Rewarm on a
refusal in case the edge changed. Repeated refusals fail verification.

Before a coordinated change, save both ordered policies, verify the current
release on every route and check for active deliveries. Prepare and test
the updated pins first. Establish replacement matches before removing
redundant ones. During the cutover a partial policy blocks promotion.
Verify the final policy on an owner-dispatched audit before releasing the
fleet. If validation fails, restore the reviewed settings and order with
the matching pins. Verify each warm replacement and every bypass again.

Yomiru's daily audit reads the exact public manifest with the site Origin.
Only an explicit Cloudflare challenge permits the promoted commit's cached
index, with a successful hosted publisher step matching the exact attempt and digest. The HTML, JS
and CSS must still load live. Missing evidence, a digest mismatch or a
different promotion stops the check.

- Register the repository ID, public hostname, routes, release adapter, asset
  prefix, origin header source and reviewed purge job in
  [cache-sites.json](../.github/actions/release-audit/cache-sites.json).
  Use one day at Cloudflare and browser revalidation. Reuse an existing
  eligibility rule for sites with identical policy. Review both cache phases
  in execution order. Each digest in `cache-expressions.json` is the SHA-256
  of the corresponding trimmed UTF-8 expression. Copy the full text from
  the expression editor. Preserve internal line breaks and indentation.
  The dashboard preview can collapse whitespace. A rule change requires
  review of method matching (including PURGE), exclusions, order, scope
  and overrides before updating any digest. Never auto-accept drift.
  The sixth request rule covers only anonymous GET and HEAD requests for
  public modules under `assets-onlyfans.tsilva.eu/site-assets/bundle/<version>/*.mjs`.
  It excludes queries, cookies, authorization headers and deeper paths.
  Cloudflare bypasses caching unless the origin supplies a cache lifetime.
- Authorize only the immutable `cache-rules.yml` reader in Infisical.
  It reads zone cache settings without a checkout. Only the redacted
  policy projection leaves the job. Keep purge and publisher credentials
  separate. The check never creates rules or changes zone settings.
- Next and CV callers set `cache-contract: true`. Other adapters run
  `release-audit` with `mode: cache-gate` before promoting. The gate
  requires successful preflight for this repository, SHA, run and attempt.
  The same observer checks the new release after confirmed promotion and
  purge. While waiting, two anonymous contexts per route collect additional
  warm observations. Prefer a HIT for the new release at a previously
  warmed Cloudflare location before expiry. If routing changes completely,
  require two consecutive rounds of HITs for the promoted release from
  both browser contexts before the old entries expire. The optional HTTPS
  connection may drop, but any response it returns must also pass.
  A stale response rules out this fallback. Report the routing change
  separately because it cannot prove eviction at the previous location.
  Keep every bypass and application bundle check mandatory.
- A failed preflight must leave aliases unchanged. After promotion check
  the active deployment before recovery. Never count an expired entry or
  a challenge as successful invalidation. On rollback repeat the targeted
  purge and verify the restored release, cached pages and assets.

### Registered Next.js releases and CV caching

Pin `next-release.yml` to a reviewed commit after exact-commit CI, secret
scanning and runtime synchronization. AIGrounds, ModelArchViz and LLAME pass
`project_id`, `project_name`, `production_domains`, `public_environment`,
`promote` and the existing Vercel secret. A staging run leaves aliases alone.
The build sets `NEXT_R2=true`, seals maps before extracting static assets,
and records the public manifest SHA-256 in Vercel metadata. After public verification
the publisher passes a bounded, compressed copy of the exact index to
promotion. A successful promotion rechecks its digest and saves the index
for automatic releases. A missing or invalid hint falls back to sending
all bytes. A cache hit never replaces authenticated object checks. Retry with a complete run
if a previously stored file is missing. Both paths verify all required
objects, public responses and the trusted Sentry upload before promotion.

For AIGrounds, ModelArchViz, LLAME and the CV, run a main-push CI job named
`Production snapshot` with `secret-scanning.yml` and `current_files: true`.
Call `release-eligibility.yml` as `eligibility` on successful exact main CI
or manual delivery. Require successful completion and the `publish` output.
A missing or partial snapshot triggers a fresh scan. Only skip documentation
and direct tests since the last confirmed promotion.

Start `deliver` (the pinned runtime sync) and `publish` (`next-release.yml`
with `parallel-preparation: true`) together after eligibility. Set
`full-handoff: true` unless the `incremental` output permits a delta.
Both profiles verify every public dependency. The CV calls `cv-next.yml`
as `Production` instead and retains its separate approved refresh job.
Preserve these job names for exact-attempt verification.

Only credential-free preparation overlaps synchronization. The observer
identifies immutable artifacts after sync. Publication can leave unreferenced
objects and source maps if staging fails. Promotion requires matching artifact
IDs, manifest, completed staging and upload evidence. Browser preparation
can overlap promotion. Public navigation waits for alias verification and
any required purge. Retry an incomplete handoff with a full release.

For local review only, render a compatible publisher with `node .github/actions/publish-r2-assets/next-worker.mjs PROJECT REVIEWED_SHA`.
For an existing publisher, verify the live Worker, its bucket and the current
release workflow before changing trust. With the new reviewed broker SHA as
`REVIEWED_SHA`, append `transition` to the render command to allow the exact
previous `next-release.yml` revision alongside `broker-next.yml`. The two
workflow names and their revisions must stay paired. After a successful
broker promotion and live verification, render with `broker` instead and
verify the deployed source again. Omitting the mode renders only the legacy
publisher for the supplied revision where supported. Broker-only projects require explicit `broker` mode. Release code through [Worker delivery](worker-delivery.md).

Bind only the matching Standard bucket as `SITE_ASSETS`. Keep the Worker
pin aligned with the caller. Use the site-specific HTTPS asset host, allow
GET, HEAD and Range from its site, and expose Content-Range and ETag.
Keep every manifest and asset required for rollback and existing sessions.
The publisher starts public checks after confirmed storage. The same job
checks the public manifest, files, anonymous Next.js responses and applicable
ranges. Only an explicit challenge can trigger a second hosted read.
Unverified bytes or a second challenge block promotion. No local watcher
or owner receipt authorizes a release. Keep owner-only dispatch requirements
for the website releases that require them.

For AIGrounds and ModelArchViz, enable `purge-homepage: true` only after
authorizing the same immutable `refresh-next.yml` revision in Infisical.
Keep the caller job named `publish`. The default preserves uncached origins.
The trusted job checks promotion evidence and maps each registered ID to
one fixed homepage. Browser setup overlaps promotion but navigation waits
for the matching purge. Enable anonymous HTML caching only after a successful
purge. Use a 24-hour Cloudflare lifetime, browser revalidation and the same
hostname invalidation and live checks on rollback. Check a previously
warm entry before expiry, the new release and a subsequent HIT.

LLAME uses the same Next.js release inputs with its own pinned
`refresh-llame.yml` and reader. Publish compatibility pins to existing
callers first. Extend the existing application bypass, verify a homepage
purge with caching still disabled, then include LLAME in the existing
anonymous homepage rule and enable the cache gate. Only the exact
`/onnxruntime/ort-wasm-simd-threaded.asyncify.wasm` binary in LLAME's
digest namespace can exceed 16 MiB, up to 24 MiB. The exported application
must reference the immutable worker module, which in turn must reference
the exact runtime pair. Keep the module loader on the document origin,
preserve CORS and test a worker startup before accepting a rollout.

Before enrolling LLAME, update the existing callers' cache contract pins.
Extend the failed-asset response rule to include `assets-llame.tsilva.eu`
alongside the two existing hosts. Keep `/site-assets/`, status 400 and
above, and `no-store`. Verify two reads of a unique missing asset bypass
the cache. Check the release manifest separately. The LLAME replacement
check keeps a second HTTPS connection alongside the browser observers,
so a routing change can still produce a same-location HIT pair. A fresh
browser HIT remains mandatory.

For ScummWEB, AIGrounds, ModelArchViz and LLAME, keep the pinned publisher's
URL purge and add `invalidate` after `publish`. Pin `refresh-public-pages.yml`
and `cache-contract.yml` to the same reviewed revision. The isolated reader
confirms the promotion in the same attempt, then purges the site's hostname.
This includes new and retired page paths without purging asset hosts.
Use the same hostname purge when restoring an earlier release.

Only anonymous HTML with explicit edge freshness is eligible. Install the
purgers on all four sites before expanding the shared rule. The preflight
also recognizes the previous rule during migration. After activation,
run the read-only cache audit, which requires the expanded rule. Check
representative routes from each family for a warm HIT on the exact promoted
release. Never cache API responses, cookie or authorization variants,
Next.js navigation payloads or ScummWEB's in-app browser rewrites.

For curriculum-vitae, call `refresh-cv.yml` as `refresh` after a successful
Production promotion. Authorize the exact purge workflow revision in
Infisical first. Pin the cache contract, `broker-cv.yml` and `refresh-cv.yml` together.
For callers still using `cv-next.yml`, pin
`next-release.yml` to the exact revision trusted by the CV asset publisher.
Change that pin only when rotating the publisher's authorization. Keep
the publisher bound to its existing bucket.
Use the Next receipt workflow with the job name `Production / publish / assets`.
The web subdirectory supplies the prebuilt output. Publish showcase MP4 and WebP
files by digest and Next assets by immutable path on `curriculum-vitae-r2.tsilva.eu`.
Check byte ranges before promotion. Preserve gallery keys and previous release
objects for old links and rollback. Roll back the caller and publisher pin together.

The anonymous homepage and allowlisted portfolio HTML can cache for 24 hours
with browser revalidation. The CV Worker handles portfolio pages and slash
redirects. Exclude queries, cookies, credentials, ranges and framework requests.
Warm the homepage and one registered page from each collection before promotion.
Purge only `www.tsilva.eu` after promotion or rollback, including retired paths.
Verify fresh cache hits, redirects, bypasses and the matching asset release.
Detach the portfolio routes and purge before reverting to a homepage-only pin. Use `daily-lighthouse.yml` with `shared-browser: true`
for scheduled and manual score audits.

### Static gallery releases

DemoLab uses the registered `static-gallery.yml` handoff alongside
`vercel-prebuilt.yml` with `static-gallery: true`. The caller supplies
`tools/package_gallery.py` and an exact-commit CI check. Both jobs build the
same static inputs and independently compute the public manifest. The
publisher has no checkout and can create and check immutable objects only.
Require a full public receipt for that digest, plus the same digest in the
staged Vercel metadata, before promotion. The optional saved index is a hint.
A missing object blocks incremental delivery. Dispatch a full transfer to
recover it.

Start the checkout-free publisher alongside packaging with the pinned
`gallery-handoff` action. It waits for the exact attempt's successful
`publish / prepare / prepare` job and one matching public artifact.
Pass its artifact and manifest outputs to `publish-r2-assets`. Keep the
original preparation, storage and staging jobs as promotion dependencies.
Allow incremental handoff only on the first automatic attempt. Use the
verified hosted Node 26 installation when available and pinned setup otherwise.

Use the registered `static` verifier with the shared browser, pinned
hostname purge, warm cache contract and separate daily Lighthouse workflow.
Keep `refresh-demolab.yml` at its approved OIDC revision when updating
`cache-contract.yml`. Only advance both together when rotating the
exact purge workflow revision in the OIDC trust.
After promotion, purge only `demolab.tsilva.eu` to cover the homepage and
all current or removed demo pages. The R2 hostname stays warm. DemoLab
checks the published catalog against the live pages after each release.
During rollout the promotion preflight accepts the exact previous page rule.
Update all caller pins before activation. Run the daily audit on each site
to require the new rule and check prefetches on sites with sample routes.
Keep direct download links working and verify archive checksums, media ranges
and filenames on the public CDN.

On the shared homepage rule compare the excluded header names using
`lower(http.request.headers.names[*])[*]`. Deploy compatibility pins before
changing the rule. DemoLab requires the updated expression. Its checks send
mixed-case HTTP/1.1 requests in addition to the browser probes. A persistent
connection supplies another location observation. Apply the same browser
and routing checks as for the other public pages.

## Early Hints

Set a stable HTTP `Link` header with `rel=preconnect` for the public asset
origin on pages that use it. Keep the final response header even when
Cloudflare sends a 103. Fast cache hits can finish before the 103 lookup.
Never place personalized data, signed URLs or release-specific filenames in
a preconnect hint.

Keep the public asset prefix, site ID, host and purge coverage in
`cache-sites.json`. Use the deployment cache checks to verify freshness and
cache behavior on promotion and rollback. No separate page crawl is required.
