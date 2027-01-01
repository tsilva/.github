# Shared workflow caller guide

For a CI job that supplies its own checks, call
`tsilva/.github/.github/actions/setup-node-pnpm@<reviewed-sha>` as a step after
checking out the repository. It installs the declared pnpm version and uses the
committed lockfile with lifecycle scripts disabled. The reusable workflow also
uses this setup. Set `cache-dependency-path` to the lockfile path relative to the
repository root to enable the optional pnpm store cache. Repositories requiring
full commit SHAs must pin the step action to a reviewed commit.

For Node 22 or 24, set `reuse-hosted-node: true` on the reusable pnpm CI
workflow or `reuse-hosted-node: "true"` on the pnpm setup action to prefer
complete GitHub-hosted Linux x64 tool cache installations. The pinned setup
action handles other requests and cache misses. For a Node-only step use
[hosted-node](../.github/actions/hosted-node/action.yml) with `node-version`.
The CI workflow also accepts optional `sparse-checkout` patterns, one per line
in non-cone mode. Keep all check inputs available. Both options default off.

## Python release builds

For a package that publishes when its version tag is absent, call
`python-release-build.yml` after the package tests and any required scans.
Grant only `contents: read`. Set `uv-version` for a pinned uv binary and
`enable-cache` to preserve the package cache policy. The workflow returns
`tag` and `publish`. Require a successful build and `publish == 'true'`
before consuming `python-package-${{ github.sha }}` in the same run.
With `validate-existing: true`, an existing tag still triggers artifact
validation but never an upload. Keep custom version checks, retries,
release triggers and PyPI Trusted Publishing in the caller.

## Python and uv setup

Use the [setup-python-uv composite action](../.github/actions/setup-python-uv/action.yml)
inside an existing job after checkout. Pin it to a reviewed commit SHA.

```yaml
- uses: tsilva/.github/.github/actions/setup-python-uv@<reviewed-commit-sha>
  with:
    python-version: "3.13"
    working-directory: processor
    cache-dependency-glob: uv.lock
```

By default, the action puts Python on PATH with `actions/setup-python` and
enables uv's dependency cache. Set `uv-python: "true"` for jobs that select
their interpreter through `UV_PYTHON`. For jobs that select Python in their
own commands, set `uv-only: "true"` and omit `python-version` and `uv-python`.
The action installs uv and configures its cache while leaving interpreter
selection to the caller. Use `uv-version` for an exact tool
version. Use `enable-cache: "auto"` for event-sensitive caching or
`enable-cache: "false"` to disable it. Set `prune-cache: "true"` to prune
the cache before saving it. Use `save-cache`
and `cache-suffix` to retain an existing cache policy. The working directory
sets where setup-uv looks for configuration and resolves cache globs. Set
the working directory for later run steps in the caller job.

Keep dependency installation, lockfile validation, audits, tests, and builds
in the existing job. The reusable `test.yml` workflow uses the same setup
action and retains its own frozen uv test and audit sequence.

## Node and pnpm CI

Add a composite action at `.github/actions/node-pnpm-checks/action.yml` in the
caller repository. Put that repository's lint, tests, and build commands in
the action. The reusable workflow checks out the caller's revision and uses
Corepack to install the pnpm version declared in `packageManager` in
`package.json`. It installs dependencies with `--frozen-lockfile --ignore-scripts`
before calling the action on the same runner.

```yaml
jobs:
  application:
    uses: tsilva/.github/.github/workflows/node-pnpm-ci.yml@main
    with:
      node-version: "22"
```

Choose a Node release that bundles Corepack, such as Node 22 or 24.
`working-directory` defaults to the repository root and selects the directory
containing `package.json` and `pnpm-lock.yaml`. Set step working directories in
the composite action when its commands run in a subdirectory. Set
`workspace-filters` to a newline-delimited list if CI installs a subset of the
workspace packages. `timeout-minutes` defaults to 30. The checks run with
read-only repository access.

The [test caller](../.github/workflows/test-shared-workflows.yml) runs
`actionlint` and calls the Node, Dependency Review, and secret-scanning workflows
from the proposed revision on pull requests. The Node fixture checks that
the declared toolchain was installed and the locked workspace dependency is usable.

## Node and npm CI

Set `packageManager` to an exact `npm@X.Y.Z` version in `package.json` and commit
`package-lock.json`. The `node-npm-ci.yml` workflow installs that npm version and
runs `npm ci --ignore-scripts` before invoking the caller's composite action at
`.github/actions/node-npm-checks/action.yml`. Define the repository's audits,
lint, tests, and build in that action. Set `cache-dependency-path` to the
repository-relative lockfile path to enable the npm download cache.

Jobs with additional setup or browser checks can call the
`setup-node-npm` composite action directly so the checks run on the same runner
as their dependencies.

## Locked Python checks

Use the `python-uv-checks` composite action in an existing CI job after
checking out the repository and setting up Python and uv. It checks the
portable lock with `uv.toml`, installs all groups with the frozen lock,
runs Ruff and pytest, and audits the locked environment.

Ruff checks the current directory and pytest uses normal discovery by default.
Pass `ruff-paths` or `pytest-paths` for space-separated repository paths.
Set `preflight-first: true` to validate the lock before installation and
audit before lint and tests. Put any package build or project-specific smoke
checks after the shared action.

Set `locked-mode: true` for the established sequence that uses `--locked` and
`uv.toml` for every command, installs all groups, and runs Ruff, pytest and
pip-audit in that order. This mode handles those four commands as written.

## Minimum runtime dependency checks

Call [minimum-gymnasium-numpy](../.github/actions/minimum-gymnasium-numpy/action.yml)
after creating the locked test environment. Pass the Gymnasium and NumPy
version constraints used by the caller. The action installs the lowest
compatible direct versions into `.venv` and reports the versions from that
interpreter. Use `working-directory` when the project is in a subdirectory.
If the caller builds a native extension between installation and reporting,
set `operation` to `install`, build the extension, then call the action again
with `report`. Run the existing environment contract tests after the
report.

## Shared release and maintenance gates

Use [check-version](../.github/actions/check-version/action.yml) after checking
out the full tag history with Python 3.11 or newer available as `python`. It
reads a static or Hatch-managed project version and returns `version`, `tag`, and
`tag_exists`. Enable `check-remote-tag` if the caller also verifies an absent
tag against `origin`.

Use [verify-assets](../.github/actions/publish-github-package-release/verify-assets/action.yml)
after publishing a macOS GitHub release. Pass the tag, exact build commit,
and DMG filename. The action resolves the published tag, checks that the
release is published, downloads the DMG and its SHA-256 manifest, and compares
both with the validated candidate in `dist`. Keep release creation and
caller-specific title and notes checks in the caller.

Use `publish-github-package-release` in the GitHub Release job with
`contents: write`. Pass the tag chosen by the caller. By default the action
downloads `python-package-${{ github.sha }}` and generates release notes. Use
`asset-directory` and `notes-file` for an already-downloaded package bundle
and caller-generated notes. Pass `release-title-file` if the caller supplies
an explicit title. Set `require-existing-tag: true` for tag-triggered
releases. The action verifies that the remote tag points to the exact build
commit before publishing and checks it again afterward.
Pass `require-sdist: false` for packages whose release policy ships wheels
without a source distribution. This option still requires a wheel and checks
all included files.

Use `check-only: true` with `contents: read` to validate release inputs
without creating tags or releases. Keep PyPI and registry publishing in the
calling repository.

Use `release-secret-scan` in an existing release scan job to check out full
history and run Gitleaks. Set the Gitleaks environment options on the action
step when the caller already uses them.

Use `locked-uv-review` for a uv repository that checks its locked dependency cooldown against the 24-hour
minimum, audits frozen dependencies, and validates source declarations.
Check out the repository before calling this action.

Use `dependabot-patch-automerge` in an existing opt-in auto-merge job
guarded by the Dependabot pull request author and sender. Supply the existing
repository token. The action requests squash auto-merge only for patch updates.
Keep the trigger and job permissions in the caller.

## Scheduling pull request checks

For read-only CI or dependency review, group first attempts by workflow and
pull request. This lets a newer update cancel unfinished checks on an older
revision of the same PR. Give each workflow a unique prefix. Use a separate
group per matrix entry when setting concurrency on a job.

```yaml
concurrency:
  group: >-
    ci-${{ github.event_name }}-${{ github.event_name == 'pull_request' &&
    github.run_attempt == 1 && github.event.pull_request.number || github.run_id }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' && github.run_attempt == 1 }}
```

Pushes, merge groups, manual runs and retries use their own run IDs. Keep this
policy off deployment jobs and secret scans. If CI includes a scanner, put the
group on the independent test job. A push and a pull request can share a head
commit but cover different histories. A production snapshot checks files
present at that commit, including files untouched by the change.

If two required names represent exactly the same dependency comparison,
run it once and keep the second name on a read-only job with `if: always()`.
Require the upstream result to equal `success`. Different inputs, commit
ranges, permissions or policies require separate checks.

## Dependency review and secret scanning

Call `dependency-review.yml@main` as a job from CI triggered by `pull_request`,
`push`, or `merge_group`. It uses the caller's event to select the two commits
and fails on newly introduced high or critical advisories in runtime,
development, or unclassified dependencies.

Maintainers can run Dependency review manually on `tsilva/.github`'s `main`
branch to compare its current commit with its first parent.

Pass `timeout-minutes` if the caller needs a shorter limit than the default of
360 minutes. Set `fail-on-moderate: true` to retain a moderate severity floor.
Use `allow-ghsas` for a comma-separated list of reviewed advisory exceptions.
Record the reason for each exception in the caller workflow.

```yaml
jobs:
  review-dependencies:
    uses: tsilva/.github/.github/workflows/dependency-review.yml@main
```

Private repositories can call `locked-dependency-review.yml` when the GitHub
Dependency Review API is unavailable. Use the same `contents: read` permission
and pin the workflow to a reviewed commit SHA. It verifies the OSV-Scanner
binary and scans tracked pnpm, npm, uv, Yarn, Bun and Cargo lockfiles and
Go module manifests (`go.mod`) in the commit GitHub would test. Any reported
vulnerability or scan error fails the job.

A dependency-free root project can opt in with `allow-empty-pnpm-lockfile: true`
for pnpm or `allow-empty-npm-lockfile: true` for npm. The npm exception requires
a version 3 lock with only the root package and matching name and version.
The workflow accepts an empty graph only when the sole supported lockfile and
sole tracked package manifest both confirm the project declares no dependencies.
Other graphs go to the scanner.

Call `secret-scanning.yml@main` from a workflow in the repository you want to
scan. Set `on: [push, pull_request]` on the caller to scan branch pushes and pull
requests. The scanner uses the caller's commit range, falls back to reachable
branch history if the previous push tip is unavailable, and scans checked-out
files for other events. Pass `full_history: true` for an explicit full-history
scan or `current_files: true` to preserve a caller's existing snapshot scope
and count-only output on every event. Callers with an existing reviewed fixture
file can pass `reviewed_fixtures: true` to match fixtures by exact path, rule,
and SHA-256 digest. This repository's own scans always use
`.github/secret-scanning-exceptions.json`. Other summaries report file
locations and rule names with matched content withheld.

Seven reviewed historical examples in PopDesk and ModelArchViz are matched
inside the shared workflow by numeric repository ID, full commit SHA, path,
line, rule and match digest. This preserves the full history scan on new
branches. These records never apply to snapshot scans or new commits.
Keep historical exceptions subject to review in this repository.

```yaml
jobs:
  scan:
    uses: tsilva/.github/.github/workflows/secret-scanning.yml@main
```

Callers grant `contents: read`. Each caller's next run loads the current shared
workflow from `main`. A merge here runs this repository's checks and leaves
caller scheduling to their own triggers.

### Runner selection and checkout depth

The secret scanner and locked dependency review use `ubuntu-slim` for
eligible first attempts on pushes and same-repository pull requests when
GitHub reports a repository size from 1 to 102400 KiB. Larger or unknown
sizes, forks and retries use the full runner. A slim job that exceeds
[GitHub's 15-minute limit](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)
fails. Re-run it for the same commit to use the full runner.

Secret scans keep the full runner for new branches, force pushes, explicit
history scans and snapshots. Only snapshots use a shallow checkout. Locked
dependency checks that request more than 15 minutes or use the Ruby check
for an empty pnpm graph also keep the full runner.

## Lighthouse CI

Add a caller to the website repository and set `url` to its public production
page. Use its default branch in the push trigger. Pin the reusable workflow to
a reviewed commit SHA when reproducibility is required.

```yaml
name: Lighthouse CI
on:
  push:
    branches: [main]
  workflow_dispatch:
permissions: {}
jobs:
  audit:
    uses: tsilva/.github/.github/workflows/lighthouse-ci.yml@main
    with:
      url: https://example.com/
```

The workflow runs three desktop audits and writes the representative scores and
a temporary public report link to the Actions summary. It disables Actions
archive uploads and blocks standard Google Analytics requests during the audit.
Use an unauthenticated HTTPS URL without credentials, a query, or a fragment.
Set `sample_timings: true` under `with` to log per-sample performance timings,
main-thread work, and up to five long tasks and script CPU sources. Attribution
uses first-party categories and third-party hostnames. It omits resource paths
and query strings.

### Daily Production audits

For Next.js callers using the shared promotion pattern, put the schedule
in `.github/workflows/lighthouse-ci.yml` on main. Replace each placeholder
with a reviewed full commit SHA.

```yaml
name: Lighthouse CI
on:
  schedule:
    - cron: '17 4 * * *'
  workflow_dispatch:
permissions:
  contents: read
  actions: read
concurrency:
  group: production-lighthouse
  cancel-in-progress: false
jobs:
  audit:
    uses: tsilva/.github/.github/workflows/daily-lighthouse.yml@REVIEWED_FULL_SHA
    with:
      url: https://example.com/
```

The selector reads up to 100 recent main runs of `production-delivery.yml`.
It matches the successful `publish / promote` job to the run, attempt and
commit, walking past explicit delivery skips. Use deployment IDs of the form
`gha-RUN-ATTEMPT`. Ambiguous successful runs or a release in progress stop
the audit. Dispatch on main to force a new measurement. The caller supplies
an exact pnpm version, frozen dependencies and `scripts/lighthouse-ci.mjs`
using the [deployment audit contract](../.github/actions/deployment-lighthouse/action.yml).
Require three version-checked samples in `.internal/evidence/lighthouse-ci/summary.json`
with `deployment`, `samples[].representative` and numeric category `scores`.

Scheduled runs skip installation and measurement when a retained successful
receipt for that URL matches the deployment. Browser reports expire after
seven days. A separate small receipt lasts up to 90 days. Missing history
triggers measurement. A decrease in a representative category score emits
a warning. Review the report for measurement noise.

After each promotion, call the project's separately approved, immutable
Cloudflare purge workflow with fixed canonical URLs. Give only that job
OIDC access. Have the promote job export `gha-RUN-ATTEMPT` as its
`page-version` output. Once the purge succeeds, use a separate job
depending on both jobs with only
`contents: read` and this step. Keep the purge list and pages identical.

```yaml
- uses: tsilva/.github/.github/actions/release-audit/verify@REVIEWED_FULL_SHA
  with:
    deployment: ${{ needs.promote.outputs.page-version }}
    pages: |
      https://example.com/
      https://example.com/compatibility
    asset-prefix: https://cdn.example.com/site-assets/next
```

Make the standalone browser job depend on the successful page purge so
queued promotions and purges do not consume its navigation budget. To
verify the receipts independently, replace the `deployment` input with
`wait-for-purge: 'true'` and grant only `actions: read` and `contents: read`.
Keep Production secrets out of the browser. The reader requires unique
promotion and purge jobs in order for this run, attempt and commit, with
at most 100 jobs. Partial retries trace the original promotion timestamps
back up to ten attempts. Standalone checks allow up to eleven minutes for
receipts, subject to the browser job timeout.

The registered cache probe starts before promotion to check the previous
release. Both cache workflows allow 30 minutes for ordered receipts within
a 38-minute job, including setup and live checks. Independent audits keep
their 18-minute limit and do not wait for promotions. AIGrounds,
ModelArchViz and LLAME run their separate bundle checks after the probe
so browser scheduling cannot block hostname invalidation. Rerun the
checks after every new promotion.

If a probe-only retry shows both purge workflows
as skipped wrappers, ScummWEB requires the matching promotion timestamps
and both ordered purge receipts in the original attempt.
Two isolated desktop
collectors run concurrently, with shorter quiet periods after load and
independent retries. Check the startup, wait, navigation and asset timings
in the job log. Omit the option for sequential checks after the purge.

Omit `asset-prefix` for same-origin assets. The hosted check uses the
caller's locked Lighthouse desktop navigation collector without scoring or
saving browser traces. It requests each canonical
URL without a query and verifies the HTML deployment ID and actual Next
script and stylesheet versions, statuses and content types. The network
log supplies completed responses. A reference without a completed response
gets a direct, credential-free check only after its origin, path and release
match. A recorded failure always fails that navigation. A persistent
challenge or stale page fails the check after traffic has moved. Retry the
targeted purge and verification for the live release or roll back and
refresh the restored pages.

### Protected Vercel sites

Call `protected-lighthouse-ci.yml` at a reviewed commit SHA with
`contents: read` and `id-token: write` on the calling job. Trigger it after a
successful Production workflow run, or dispatch it manually on `main`. The
workflow derives the Production origin from the repository slug.

In Vercel, add a [Trusted Sources rule](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/trusted-sources)
for the GitHub Actions issuer. Match the repository ID, `refs/heads/main`, the
exact caller workflow, and the full SHA of the protected reusable workflow.
Use the site's HTTPS origin as `aud` and select Production as the destination.
When changing the workflow pin, update the matching Vercel rule as part of the rollout.

An anonymous probe must encounter Deployment Protection. The authenticated
audit attaches its short-lived identity only to the same origin and reports
three runs' category scores in GitHub Actions. Set `sample-timings: true` to
include timings. The workflow does not upload Lighthouse reports or screenshots.

Set `use-vercel-production-alias: true` when the repository's protected Vercel
alias serves the same live deployment and the public edge challenges the audit.
The audit measures the Vercel path and still requests the public site's OIDC
audience. The identity header is confined to the audited Vercel origin.

## PyPI Trusted Publishing

Keep the publishing job in the package repository's release workflow. Give it
the registered environment, usually `pypi`, and `id-token: write`. Build the
distributions in a separate job with read-only repository access. Download those
artifacts in the publishing job and call `pypa/gh-action-pypi-publish` there at a
reviewed commit SHA.

The shared [publish-pypi.yml](../.github/workflows/publish-pypi.yml) entry point
is deprecated for new integrations. PyPI Trusted Publishing requires a
top-level publishing job, and the publishing action does not support composite
actions. See [PyPI's workflow guidance](https://docs.pypi.org/trusted-publishers/troubleshooting/#reusable-workflows-on-github)
and the [publishing action documentation](https://github.com/pypa/gh-action-pypi-publish#non-goals).

## Trusted production delivery

The shared runtime entry point calls `production-delivery.yml` at a reviewed
full commit SHA. Immutable GitHub repository IDs select the fixed vault,
destination, and allowlist in
[apps.json](../.github/actions/production-delivery/apps.json). The privileged job
checks out only the shared implementation, rechecks successful `ci.yml` for the
exact current `main` commit, and uses GitHub OIDC to sync the approved Production
values from Infisical. The entry point sets `sync_only: true`, so a separate job
builds and verifies the prebuilt release.

TubeScribe and Shelfer use the shared Vercel prebuilt entry point. BigInJapan
builds and verifies its prebuilt artifact in a repository-owned job. All three
build in GitHub Actions and verify the live domain after promotion.

The [event-driven contract](../.github/actions/production-delivery/README.md#event-driven-vercel-completion)
describes the older Vercel-built release path and its authenticated completion
verifier.

Automatic callers use `workflow_run` with `workflows: [CI]`, `types: [completed]`
and `branches: [main]`, plus job conditions rejecting failed, forked and stale
events before a runner starts. Manual/relay dispatches remain supported, but
pending or failed CI fails immediately. Change the caller trigger and reviewed
shared SHA together using the trust contract's rollout procedure.

Call `production-ci-check.yml@main` for the read-only job that checks already
successful CI before a caller-owned Production sync. Preserve the caller's
existing event condition and job dependencies, and grant `contents: read` and
`actions: read`. The shared job verifies the exact current `main` commit against
the latest main-push `ci.yml` run and exercises the caller's
`.github/scripts/test_production_delivery.py` when the caller uses its own
delivery boundary tests. Callers that delegate their delivery boundaries to the
shared workflows can pass `verify-caller-boundaries: false`. The verifier then
uses the GitHub runner's repository identity and checks the same exact-commit CI
without checking out application code. The verifier uses the caller's read-only
GitHub token. The sync and promotion jobs keep their own checks.

The reusable `vercel-prebuilt.yml` workflow builds on a standard GitHub runner
and stages the artifact without assigning production domains. It checks the
project, build output, exact commit, and READY deployment before promotion.
Call it after the caller's existing production checks and secret sync, with a
reviewed public build-variable list. Promotion is opt-in. The build job uses the
caller's Production environment and receives no Infisical reader permissions.
The runner defaults to Node.js 24. For a Vercel project configured for Node.js
26, pass `node_version: '26'`. Delivery checks the requested major against
the project's current setting before reading build configuration.

Use `production-runtime-sync.yml@main` for trusted runtime synchronization.
It passes `VERCEL_TOKEN` and accepts the existing Cloudflare token for callers
with a Cloudflare Worker destination. For a shared prebuilt Vercel build, use
`production-vercel-prebuilt.yml@main`. For releases that upload Sentry source
maps, use the workflow below and keep the caller's CI gate and runtime sync
ahead of the build.

### Stage a prebuilt R2 release

Use [r2-prebuilt.yml](../.github/workflows/r2-prebuilt.yml) for registered
Next.js projects with a dedicated public R2 origin. Pin all components to
a reviewed full SHA. Existing Vercel workflows remain independent.

```yaml
stage:
  permissions:
    contents: read
    actions: read
  uses: tsilva/.github/.github/workflows/r2-prebuilt.yml@REVIEWED_FULL_SHA
  with:
    promote: true
    assets: true
    next: true
    previous-release: ${{ inputs.previous-release }}
  secrets:
    VERCEL_TOKEN: ${{ secrets.VERCEL_TOKEN }}
```

Register the GitHub ID, team and project, function constraints and HTML
entry in [projects.json](../.github/actions/r2-prebuilt/projects.json).
Register the matching site and CDN with the publisher below. Each project
needs its own trusted Worker binding and OIDC check. No registration grants
access to another project. The prebuilt job has read-only GitHub permissions
and no OIDC. It runs only on main in the caller's Production environment.
The verified build CLI must return the registered project's deployment URL
under the team's `-tsilvas-projects.vercel.app` suffix.

The caller supplies the following fixed build hooks from its own checkout.
Keep secrets out of the application build.

* `.github/actions/prepare-prebuilt` prepares locked dependencies, the
  verified Vercel CLI and application inputs. It receives `promote` and
  `next` as boolean strings. An optional `sparse-checkout` input sets non-cone
  patterns for the checkout. Include both hooks and all application inputs.
  Both hooks also receive the optional public asset-mode string for staged
  rollouts. Validate it against the supported modes before using it.
* For production, use the shared ScummWEB sync check described below or
  have `.github/staging/require-sync.mjs` check the exact
  trusted sync attempt with the read-only GitHub token. The next step,
  `.github/staging/public-config.mjs`, receives the Vercel token to verify
  the registered project and expose only explicitly public build settings.
* `.github/actions/build-prebuilt` receives `promote`, `assets` and `next`.
  Build into `.vercel/output`, prepare application-specific files and seal
  source maps for production into `$RUNNER_TEMP/sentry-maps-RUN-ATTEMPT.age`.
  Store any additional files and `publication.json` in
  `$RUNNER_TEMP/PROJECT-release-assets`. Projects with a runtime manifest
  must include their base plan and `static/runtime-storage.json`.
* With `next: true`, configure Next.js with the registered CDN plus
  `/site-assets/next` as asset prefix and `gha-RUN-ATTEMPT` as deployment
  ID. Extraction requires production and assets. It accepts the supported
  hashed Next chunks, manifests and WOFF2 fonts, validates the entry HTML,
  rewrites font queries by SHA-256 and removes the exported files from
  Vercel. Unknown layouts stop staging. The complete plan binds the
  deployment even when only changed files cross runners.

Use the [changes action](../.github/actions/r2-prebuilt/changes/action.yml)
in a read-only job named `Check for documentation or test changes` in
`production-delivery.yml`. Gate this job and delivery on the exact CI
workflow and main commit. A true `skip_delivery` output requires a successful
step named `Record intentional delivery skip` and no publication. The action
recognizes docs and direct test suites, supports an anchored
`extra-test-pattern`, and compares both names of renames. Supply the
project's additional release-sensitive paths in `full-check-pattern`
to opt into `storage_only`. Omit it for full verification. Missing snapshot
evidence (`verified`) requires a fresh scan. Only use `base` as the previous
release. Uncertain history defaults to full delivery.

Run [verify](../.github/actions/r2-prebuilt/verify/action.yml) in an isolated
job without checkout, in parallel with Sentry and R2 publication. Set
`DEPLOYMENT_ID`, `DEPLOYMENT_URL`, `RUNTIME_MANIFEST` and `PUBLIC_MANIFEST`
from the stage outputs `deployment`, `deployment-url`, `runtime-manifest`
and `manifest`. Pass `PROMOTE` and the Vercel token as step environment
variables. Use `sentry-artifact`, `public-assets` and `incremental` for the
publishers. Stage-only dispatch leaves `promote` and `next` false and
must still verify Vercel. The workflow never promotes directly.

Default to waiting for stage outputs. A caller that opts into early
artifact discovery must verify the exact repository, commit, run, attempt,
artifact IDs, manifest hash and transfer mode again before promotion.
Preserve the caller's OIDC identities. Require all applicable jobs and
the latest main commit before aliasing. Record the successful promotion as
`publish / promote`. Rerun the whole release on a failed handoff.

### Publish immutable R2 assets

Use [publish-r2-assets](../.github/actions/publish-r2-assets/action.yml) in a
dedicated GitHub-hosted Production job when an application already prepares
immutable public files. Pin the action to the reviewed full commit SHA.
Keep the existing job identity if the project's Worker checks the signed
`job_workflow_ref`. The action does not check out the caller or run its scripts.
On GitHub-hosted Linux x64 the publisher reuses a complete Node 24 installation
from the runner tool cache. Other runners and cache misses use the pinned
setup action. Both paths verify Node 24 and entry point support before download.
The standard prebuilt pipeline does not enable this action automatically.

The default artifact includes all bytes. Opt in with `incremental: "true"`
only when staging validates every file against the complete manifest before
omitting unchanged objects. The publisher checks every supplied file and
requires matching R2 checksums, sizes, content types and cache policies for
every omitted file before writing. A missing reference blocks publication.
Retry with the complete artifact for recovery. Both verification modes still
operate on the complete manifest.

```yaml
publish:
  needs: stage
  runs-on: ubuntu-24.04
  timeout-minutes: 15
  environment:
    name: Production
    deployment: false
  permissions:
    actions: read
    contents: read
    id-token: write
  outputs:
    receipt: ${{ steps.publish.outputs.receipt }}
  steps:
    - id: publish
      uses: tsilva/.github/.github/actions/publish-r2-assets@REVIEWED_FULL_SHA
      with:
        artifact-id: ${{ needs.stage.outputs.public-assets }}
        manifest: ${{ needs.stage.outputs.manifest }}
        verification: full
```

Register the immutable repository ID, exact repo, public site, asset hostname
and OIDC publisher in [projects.mjs](../.github/actions/publish-r2-assets/projects.mjs).
Each project needs isolated storage and a publisher that validates the signed
GitHub identity, allows only conditional creates, verifies stored checksums
and metadata, and implements the same batch verification protocol. A caller
cannot choose a bucket, credentials or endpoint. No R2 secrets go to the job.

The build job stages only public bytes. Upload one artifact containing
`publication.json` and files at their exact object keys. Supply its numeric
artifact ID and the SHA-256 of the original manifest bytes. The JSON has one
`objects` array of up to 1,024 entries. Each entry has exactly `key`, `url`,
`sha256`, `size`, `contentType` and `cacheControl`. Use lowercase SHA-256 hex,
the default 16 MiB object ceiling, and `public, max-age=31536000, immutable`.
DemoLab may declare `hero/<slug>.recordings-YYYY-MM-DD.mp4` objects up to
512,000,000 bytes as manifest-only inputs. Its authenticated Worker streams
`<slug>.mp4` from the matching public DemoLab release into a create-only R2
write with the expected size and SHA-256. Deploy the compatible Worker before
pinning the updated handoff and publisher. Ordinary uploads retain their limits.
Use `site-assets/<sha256>/<path>` with a matching `?v=<sha256>` on the registered
CDN. Projects approved for Next.js can also use the validated native keys
and deployment queries in [assets.mjs](../.github/actions/publish-r2-assets/assets.mjs).
Exclude secrets, user data, server code and source maps.

Run publication alongside deployment verification and Sentry upload.
Require successful publication before promotion and bind the manifest digest
to the deployment. The JSON receipt includes uploaded and reused counts.
A missing object triggers upload. A conflict or failed check stops the job.
The action saves the manifest before uploading missing assets and never deletes
objects. Keep prior versions available for rollback and existing clients.

The default `full` mode also verifies public responses. Only use `storage`
when a reviewed change filter rules out delivery changes. Both modes validate
local bytes and every stored object. A job that performs storage and public
verification in separate steps must require the second step to succeed for
the same manifest. A storage result, an operator dispatch or a supplied digest
alone cannot authorize the release.

### Standard prebuilt pipeline

Callers whose Production delivery is exactly CI check, secret scan, runtime
sync, then a Sentry prebuilt release can replace those four jobs with one call
to `production-prebuilt-pipeline.yml@main`. The pipeline applies the
`workflow_run` event condition to each stage, runs the shared secret scan
before any credentialed job, and passes only `VERCEL_TOKEN`. Its two
credentialed stages stay pinned to reviewed SHAs that Infisical already admits:
the runtime sync entry point pins the trusted delivery job, and the pipeline
pins `production-sentry-fleet-prebuilt.yml`. Moving that pin updates every
pipeline caller at once, so authorize the new revision in Infisical first.

Keep the caller's `production-delivery.yml` filename, triggers,
`stage_prebuilt` input, `contents: read` default and concurrency group. Grant
`contents: read`, `actions: read` and `id-token: write` on the calling job.

```yaml
jobs:
  production:
    name: Production
    permissions:
      contents: read
      actions: read
      id-token: write
    uses: tsilva/.github/.github/workflows/production-prebuilt-pipeline.yml@main
    with:
      project_id: prj_example
      project_name: example
      production_domains: '["example.tsilva.eu"]'
      public_environment: '["NEXT_PUBLIC_SENTRY_DSN","SENTRY_ORG","SENTRY_PROJECT"]'
      inject_browser_maps: true
      next_server_maps: true
      stage_prebuilt: ${{ inputs.stage_prebuilt == true }}
    secrets:
      VERCEL_TOKEN: ${{ secrets.VERCEL_TOKEN }}
```

The pipeline accepts the prebuilt inputs `root_directory`,
`inject_browser_maps`, `next_server_maps`, `svelte_server_maps` and
`verify_clerk_runtime`, plus `reviewed_fixtures` for the secret scan. Callers
with extra jobs between stages, a Cloudflare destination, `browser_sources`
or a custom build keep their explicit jobs.

### Vercel projects without runtime key sync

DeDrive, DemoSim, and EmbeddingViz use
[production-vercel-project-check.yml](../.github/workflows/production-vercel-project-check.yml)
at a reviewed full commit SHA before staging. The workflow rechecks
exact-commit CI and verifies the Vercel team, project, and linked GitHub
repository against the shared Sentry project register. It uses the Production
environment and the existing `VERCEL_TOKEN`, with read-only requests to GitHub
and Vercel. These callers have empty runtime key allowlists. This job uses
no Infisical access and makes no environment-variable changes. The separate
Sentry upload job keeps its existing credential route.

### Shared Sentry source-map uploads

Call `production-sentry-fleet-prebuilt.yml` at a reviewed full commit SHA
approved in Infisical. The workflow stages the prebuilt release and passes an
encrypted source-map artifact to `production-sentry-upload.yml`. Only that
trusted Production upload job reads the central `SENTRY_AUTH_TOKEN` from
the `sentry-ci-production` Infisical project using GitHub OIDC. Pass each app's
public Sentry DSN through `public_environment` for runtime error reporting. The
uploader resolves the Sentry project from the shared registry using the
caller's repository ID.

Pass `VERCEL_TOKEN` and allow `contents: read`, `actions: read`, and
`id-token: write` on the reusable workflow call. Set `promote: true` when the
workflow should promote the deployment after Sentry confirms processing for
the exact release. Plain JavaScript callers pass `browser_sources` as a JSON
list of paths relative to the app root, with the browser entry first. Next.js
callers emit browser maps when `SENTRY_MAP_HANDOFF` is true and set
`inject_browser_maps: true`. To include Next.js server maps, use
`next_server_maps: true` and run the verified `SENTRY_HANDOFF_CLI` with
`sourcemaps inject .` inside the server build
directory from Next.js's `runAfterProductionCompile` hook. This keeps the
Debug IDs identical in the encrypted bundle and the deployed functions.
The standard server-map handoff expects the default `.next` Production
build directory. SvelteKit callers can set `svelte_server_maps: true` and use
the verified CLI in the adapter hook before Vercel copies the compiled
server files. Vite callers can emit matching Debug IDs during their build
or ask the handoff to inject browser Debug IDs. Promotion verifies the
deployment and hostname against the shared Sentry project registry.

EmbeddingViz's `production-sentry-trusted-prebuilt.yml` wrapper also delegates
to the pinned uploader. Callers with a repository-owned build can pass the
encrypted artifact ID from the same run to `production-sentry-upload.yml` at
its reviewed SHA and require upload success before promoting a new deployment.
Follow the [trusted upload setup and rotation procedure](../.github/actions/production-delivery/README.md#trusted-sentry-release-upload)
when adding a caller or updating the pin.

Infisical requires the approved caller IDs, owner ID, main branch, Production
environment and **this reusable workflow at its pinned SHA**. App jobs cannot
obtain the shared reader directly. The reader still has access to all assigned
app vaults inside the trusted job; see the full
[trust contract and update procedure](../.github/actions/production-delivery/README.md).
Do not inherit all caller secrets: pass only `VERCEL_TOKEN` and, for Chatex,
`CLOUDFLARE_API_TOKEN`. Keep app code and dependency installation outside the
trusted job. Chatex deploys its Worker code in a separate job without OIDC access.

A standalone Cloudflare relay handles signed Infisical notifications and starts
the fixed app entry workflow. It does not receive application secret values or
provide the Infisical reader. Relay credentials live in an isolated vault and
Cloudflare account, outside the application reader's access.

## README tagline syncing

The README is authoritative. Place exactly one marker pair around its visible tagline inside the opening `<p align="center">` block, after the logo:

Use HTML comment markers named `repo-tagline:start` and `repo-tagline:end`,
with the visible tagline between them. Keep the literal marker pair only once
in the document, including examples.

Use plain text inside `<strong>`, escaping characters such as `&` as `&amp;`. Extraction preserves emojis, decodes HTML entities, normalizes whitespace, and rejects empty, malformed, duplicate, or over-350-character taglines without updating metadata.

Add a caller such as `.github/workflows/sync-description.yml`, adjusting `main` to the repository's actual default branch:

```yaml
name: Sync README tagline
on:
  push:
    branches: [main]
    paths: [README.md, .github/workflows/sync-description.yml]
  pull_request:
    branches: [main]
    paths: [README.md, .github/workflows/sync-description.yml]
  workflow_dispatch:
permissions:
  contents: read
jobs:
  validate:
    if: github.event_name == 'pull_request'
    uses: tsilva/.github/.github/workflows/sync-description.yml@main
    with:
      validate-only: true
  sync:
    if: github.event_name != 'pull_request'
    uses: tsilva/.github/.github/workflows/sync-description.yml@main
    secrets:
      description-token: ${{ secrets.README_DESCRIPTION_TOKEN }}
```

The shared interface accepts `readme-path` (default `README.md`), `validate-only` (default `false`), and the optional `description-token` secret. Sync runs require that secret; validation runs do not. Store a fine-grained PAT or GitHub App token with Contents read and Administration write for the caller repository as `README_DESCRIPTION_TOKEN`. The default Actions token cannot update repository descriptions.

Public repositories can call this workflow only when this shared repository is public. Private callers can also call this public repository when their Actions policy allows it. Verify that the workflow is published and accessible before installing callers. Examples use the existing `@main` convention; callers can pin a verified shared-workflow commit SHA instead.

Pull requests validate their proposed README without metadata writes or an administration token. Pushes and manual runs can update descriptions only from the default branch, using its latest README. Missing credentials, malformed taglines, and API failures fail the run visibly. Unchanged descriptions are successful no-ops. Require the validation check in branch rules if it must block merges.

## Vite releases with R2

Use the same pinned `r2-prebuilt.yml` workflow, `r2-prebuilt/observe` action,
Vercel verifier and immutable asset publisher for registered Vite and Next.js
projects. Register the numeric repository ID, Vercel project, function
inventory and dedicated public origin in the reviewed project registries.
Keep the local publisher workflow isolated and bind its signed identity to a
single bucket. The Yomiru publisher source is in
[`yomiru-worker.mjs`](../.github/actions/publish-r2-assets/yomiru-worker.mjs).
Use a custom domain with CORS for GET and HEAD from the site.

Vite callers build relative imports and provide a public.json map of safe
relative paths to immutable URLs and MIME types in the project release
directory. Use mode `public` for explicitly listed assets, then `all`
to move the sealed Vite graph. Each public file gets its SHA-256 URL.
The module directory hashes the entire sealed graph to preserve relative
imports and old tabs. An import map resolves entry imports to the same
versioned URL. Never include source maps or private configuration. Keep
prior manifests for all retained deployments and rollback versions.

Yomiru uses owner-only dispatch. The last confirmed live commit supplies
an optional cache hint. A partial retry sends complete bytes. Require
each omitted file to match storage before publication. Keep the purge
workflow pinned in the OIDC policy and in the caller. Use
`framework: vite` with `wait-for-purge: 'true'` for post-promotion
checks and `shared-browser: true` for daily scoring. The verifier
requires the promoted HTML marker, the exact manifest digest and completed
script and stylesheet responses. Preserve the existing daily and manual
audit modes. Never grant the browser job Production credentials.

On an initial Yomiru owner dispatch, set `parallel-preparation: true` to
start checkout, CLI validation, archive setup and public cache restores
alongside the trusted runtime sync. Run the sync independently of staging.
The shared job checks the exact run, attempt, commit and successful sync
step before invoking the caller's existing release check. Only then can it
read Production settings or build. Missing or failed evidence stops staging.
The wait reports elapsed milliseconds and request count. Leave this option
off for Yomiru retries and sequential releases.

ScummWEB sets the same option on promoted builds, including retries. The
shared check requires the unique successful Production sync and its actual
allowlisted secret delivery step in the current attempt. It replaces the
local sync script for this caller only. Keep the explicit sync dependency
on both the handoff and promotion jobs.

The ScummWEB preparation hook can run `bash "$SHARED_STAGING_TOOLS/install-cli.sh"`
alongside Sentry setup. Use `SHARED_CLI_KEY` for the verified CLI cache key
and save only after a successful installation. Keep the hook free of tokens.

### Incremental CDN verification

For registered publishers, name the storage step `Publish and verify immutable storage`.
Use `verification: storage` with `public-scope: routine` for eligible releases
and `public-scope: full` otherwise. Omission retains the original behavior.
Follow it with `Verify the exact public manifest and files` using
`publish-r2-assets/verify-public` or `verify-vite` at the same pin.
Pass the manifest digest, manifest path and storage receipt unchanged.
DemoLab instead passes this receipt to its download and media checker.

Require complete coverage for promotion. The receipt counts covered objects
in `publicChecks`, separates actual downloads (`fetched`) from prior proof
(`carried`), and binds both to the current digest. Every write and every
new or changed object needs a public check. Always check the public index.
Only an identical immutable key, digest, size, type and cache policy can carry.
Validate both canonical URLs, allowing Next.js to change the deployment ID.
The publisher still verifies every object in storage.

Keep the small scope artifact for seven days. It only becomes reusable
after a successful matching publisher, promotion and workflow. Missing,
expired, ambiguous or mismatched history selects full verification, as do
retries, delivery configuration changes and uncertain comparisons.
For CV portfolio caching, authorize the new delivery and purge revisions
before pinning `cache-contract.yml`, `broker-cv.yml` and `refresh-cv.yml` together.
Ensure no earlier delivery is in flight when attaching the CV Worker. Check
the two registered portfolio paths and homepage before dispatch. Follow
[the CV invalidation procedure](workflow-catalog.md) on rollback.

### Verified staging tooling and independent checks

The staging job installs Vercel from the shared npm lockfile with scripts
disabled and a one-day minimum release age. Both installs and cache hits
must match the reviewed Linux x64 tree digest. For an update, generate
the lockfile and run `npm ci` in a clean copy of the `r2-prebuilt/cli`
directory. Remove npm's generated `node_modules/.package-lock.json` and
compare `node cli-tree.mjs /path/to/node_modules` across independent installs
before updating the expected digest in `install-cli.sh`. The cache key
tracks these inputs. Vite saves the cache after the artifact handoff.

The hosted publisher verifies public URLs only after storage succeeds.
Check both anonymous and cross-origin Next.js requests, Vite relative imports
and applicable ranges. Only an explicit Cloudflare challenge can trigger an
independent read. Require the same status, headers, byte count and SHA-256
on that read. A second challenge or any other failure blocks promotion.
DemoLab retains its existing direct media checks.

For Yomiru, name the publisher's verification step
`Verify public CDN ${{ inputs.manifest }}`. A challenged page or daily
manifest read requires that successful step in the exact original attempt
and a matching index digest. Check each application response live.

### Protected sites with public dependencies

Keep unfinished sites behind Vercel Authentication on production and preview.
Never enable shared HTML caching, public page probes or purges on those hosts.
Use the registered broker with the same full revision for sync, staging and
promotion. Register the repository ID, exact caller digest and assets flag.
Use broker-sentry for the protected projects in
\`publish-r2-assets/unfinished/policy.mjs\` and broker-next for Reshoot.

Use the existing Cloudflare version rule for files outside the default cache
list. Bodybeat uses the bundle digest in `?v=` for its model, weights and
WebAssembly files. Chatex uses the QR module's SHA-256 for its import.
The manifest and client must request the same URLs. For these objects the
public probe requires a Cloudflare HIT within four reads, including when
using the hosted browser. Each read must pass content and header validation.

For Bodybeat, use the same reviewed revision for both delivery calls after
authorizing the reader and publisher. The build moves only the nine allowlisted
MediaPipe and MoveNet files out of the Vercel artifact after checking their
staged copies. Local builds keep the models. Require full CDN verification
before staging. Check the signed-in page's bundle URL and same-origin hand
worker, the nine public URLs and the absence of those paths in Vercel Resources.
Keep the previous deployment and immutable bundle together for rollback.
After restoring that deployment, repeat the signed-in and signed-out checks
against its own bundle.

Provision a separate public site-assets bucket with a custom domain and GET
and HEAD CORS for that application origin. Bind only that bucket as SITE_ASSETS.
Render the publisher with \`node .github/actions/publish-r2-assets/unfinished/worker.mjs REPOSITORY_NAME SHARED_COMMIT\`.
Keep its exact OIDC revision paired with the broker. Never bind customer storage.
Use Next's production asset prefix or a digest of the complete reviewed module
and stylesheet dependency set. Preserve same-origin worker entries. Exclude
pages, server code, private data, bundles containing it, user uploads and maps.
Verify anonymous SSO before and after the broker-sentry promotion, verify
signed-in rendering and CDN hits, and retain immutable objects for rollback.
Removing SSO requires explicit launch approval.

### Protected Reshoot delivery

Use parallel preparation, Clerk runtime verification, encrypted Sentry maps and
the existing Production sync. Leave HTML cache and purge inputs disabled.
Allow the 117 approved static gallery images and release-bound Next scripts,
stylesheets and fonts. Keep source photography and unrelated files private.

When changing the gallery, update the exact path and type allowlist, minimum
object count, fixtures and Worker together. Require a matching hosted verification result.
Verify signed-out HTML, release-bound dependencies and CDN references before
promotion. After alias confirmation, verify the expected SSO response on both
pages and the actual JS, CSS and font paths. Keep the separately pinned,
authenticated Lighthouse audit enabled.

For Reshoot, require non-cacheable responses from the app hostname even for
hashed files. After promotion, check the exact dependencies and both pages
against the protected Vercel production alias and the canonical hostname.
A canonical edge challenge requires a fresh hosted observation of the same
path. Never follow SSO redirects. Check their destination, return URL and
no-store policy. Public, cached, challenged or unverified responses fail.

## Static catalog pages

The Next.js packager converts only the public catalog pages of AIgrounds,
ModelArchViz and MinariViz. Catalog routes need a complete build-time
parameter list and disabled runtime fallback. The build compares HTML,
React payloads and segment bytes with the Next.js output before removing
matching prerender aliases. Missing or changed inputs stop packaging.
The AIgrounds iframe keeps its original URL. API functions, shared runtime
bundles, error pages and provider routes stay outside the conversion.

Run `node --test .github/actions/r2-prebuilt/static-pages.test.mjs` to check
the conversion. Verify the staged routes and React navigation, including
unknown paths, payload headers, anonymous cache hits, private bypasses and
the immutable asset manifest before promotion. Adopt only a reviewed
revision with matching broker and publisher registrations. Existing pins
continue using their original implementation.

## Avoiding redundant deliveries

The release classifier examines up to 15 prior successful candidates from the latest 50 successful main runs. It walks past explicit skips and reserved cache audits, then compares the full range once against the last confirmed promotion. This keeps a series of documentation or test changes from causing a periodic rebuild. Missing evidence, an ambiguous rename, a truncated comparison or an unrecognized job requires ordinary delivery. A manual release cannot be skipped by the classifier.

ScummBench can adopt the shared release eligibility workflow using an `eligibility` job. Keep its exact main and CI event checks, caller boundary tests, secret sync and broker promotion job name. Gate both synchronization and publication on a successful eligibility job with `publish` equal to `true`. Only the registered ScummBench identity adds direct `test/*.test.js` files to the existing test patterns. Fixtures, production files and mixed changes still deploy. Keep the public results verification and private route exclusions intact. Review and pin the workflow separately in each caller. Never update access automatically.

## Deployment size warnings

The fleet broker measures the final prebuilt tree after asset extraction, before signing in to stage it. EmbeddingViz measures its reconstructed static output. Sitefactory measures the launch and proposal previews separately. Review the staging job summary for the total, static and functions directory bytes plus peak Node.js, Python and other bundle sizes. Limits are advisory at 100 MB total, 25 MB static, 5 MB per Node.js bundle and 30 MB per Python bundle. MB means one million bytes. Growth of at least 1 MB and at least 10% against the live baseline also generates a warning, including a new category of at least 1 MB. These local file sizes differ from the storage Vercel meters.

The broker records six counts in deployment metadata under `prebuiltBytesV1`, in the order above, separated by hyphens. No file names or contents are included. Each candidate compares with the matching verified live alias target, including after rollback. An older deployment or invalid baseline gives absolute measurements only. A deployment with no recorded measurements cannot establish a zero baseline. Comparisons have no role in release authorization, artifact validation, retention or promotion.

Measurements count regular files at each archive path. Symlinks and their targets through aliases are skipped. The functions directory can include shared files outside individual bundles. Only physical `.func` directories under `functions/` count as bundles. Missing, invalid or oversized runtime metadata falls into the other category. Run `python3 -B -m unittest discover -s .github/actions/production-delivery -p 'test_*.py'` to check the reporting and delivery boundaries.
