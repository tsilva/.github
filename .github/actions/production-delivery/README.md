# Trusted production delivery

This component executes only from a reusable workflow pinned to a full commit SHA.
Its fixed `apps.json` maps immutable GitHub repository IDs to Infisical Production
vaults, exact allowlisted key names, and Vercel/Cloudflare destinations. There are
no caller inputs for source projects, key names, destinations, commands or runners.

The privileged job checks out only this shared repository at the revision in the
GitHub-issued `job_workflow_ref` claim. It never checks out app code, installs app
dependencies, restores app caches, uploads artifacts or outputs secret values.
The caller's `ci.yml`, named `CI`, must pass on the exact latest main commit before synchronization.
The deployment helper rechecks that commit before writing and verifies the final
Vercel Production deployment is READY for that exact SHA. The reviewed direct
callers perform final verification in a separate completion-event job below.

## Shared Workers

Follow the [Worker delivery guide](../../../docs/worker-delivery.md) for registry checks, site isolation, caller generation and recovery. Local render commands below support code review only. Keep application-specific release checks in place.

## Turbo Toot first release

The owner dispatches Turbo Toot from main. The first release requires the
registered Vercel team and disconnected project, the verified production
domain and an empty destination. Recheck the empty destination at promotion.
A project with a live alias follows the normal replacement checks.

Render the publisher with `node .github/actions/publish-r2-assets/turbotoot-worker.mjs`.
Bind its `SITE_ASSETS` only to `turbotoot-assets`. The Worker accepts the
versioned game script and stylesheet, two fonts, two audio files and the
publication manifest. It verifies the owner, caller, job, commit, first
attempt and Production identity before any write.

The project registration alone grants no release access. Verify the pinned
caller, release policy, Production OIDC reader, Sentry upload and exact CDN
receipt before staging the prebuilt site.

## Only Fans registration

The owner can dispatch runtime synchronization for the disconnected Only Fans
project before its first deployment. The broker verifies the pinned caller,
exact main CI and Vercel destination before reading runtime settings. This
registration permits only synchronization. Staging and promotion require a
separate reviewed caller digest and asset enrollment. Artwork publication
credentials are excluded.

## Call contract

The entry workflow must be `.github/workflows/production-delivery.yml` in an
approved repository, triggered by successful `workflow_run` completion of main-push
`CI` or by `workflow_dispatch`. Automatic callers use `workflows: [CI]`,
`types: [completed]` and `branches: [main]`; they do not start delivery on `push`.
Every job is gated before runner allocation on a successful push CI from the same
immutable repository, the `ci.yml` path and the delivery run's exact SHA. The caller
keeps its secret-scanning prerequisite and concurrency group. Its reusable job
grants `contents: read`, `actions: read` and `id-token: write`. The fleet broker
uses GitHub OIDC on a fresh Production runner to read the registered deployment
credential. Keep deployment credentials out of application jobs.

### Chatex Worker

The owner-only `chatex-worker-import.yml` transfer requires the exact temporary
caller, successful main CI and an empty dedicated Production source. Grant
write access only during import. Remove the caller and import trust, and leave
the reader with Viewer access after verifying the in-memory comparison.

Pin `chatex-worker.yml` and `vercel-fleet.yml` to the same reviewed revision.
Both validate the production caller against the Chatex entry in
`fleet-releases.json`. Update that entry when the normalized caller changes.
The import workflow keeps its separate checksum.

The pinned `chatex-worker.yml` job accepts the artifact ID and SHA-256 digest
of a single compiled module from the current run. It validates the caller,
Worker configuration, run, attempt and module before reading the registered
Cloudflare token. It sends the module as data to the existing Worker. Only
the synchronization step reads the separate application key. Both operations
check the Worker bindings and health. Keep the prior version and its Durable
Object namespaces available for rollback. Configuration changes require
reviewing the matching `chatex-worker.json`. Stage-only requests skip both
operations. The Vercel sync for Chatex handles only public analytics configuration.

### Commit checks

The helper checks the event's repository IDs, workflow path, main branch, success,
run ID and attempt against GitHub's current CI metadata. `workflow_run` uses the
default-branch tip as `GITHUB_SHA`; a CI event for a different SHA is rejected,
and the SHA must still be the current head of main before writes. A newer run or
rerun attempt supersedes the old event. Manual/relay dispatches require the latest
main-push CI for that same SHA to have already succeeded. Pending or failed CI
fails immediately, without polling or retrieving application secrets.

Callers that build on GitHub can set `sync_only: true`. The shared job still
checks the exact commit and syncs its fixed Production allowlist. A separate
caller job must depend on that job, verify the prebuilt deployment and promote
it. That job receives no Infisical reader credentials.

Pin the reusable workflow to a reviewed 40-character SHA. Public callers require
a public shared repository. Private callers may use public shared workflows too.
Do not add app checkout, caller-controlled inputs, arbitrary scripts or dependency
installation to the trusted job.

Prebuilt callers can use the shared entry points at `@main`:

- `production-runtime-sync.yml` delegates to the pinned delivery job with
  `sync_only: true`. The optional Cloudflare token is used by the existing
  Cloudflare Worker destination.
- `production-vercel-prebuilt.yml` delegates to the pinned Vercel build and
  promotion job with source-map uploads disabled.
- `production-sentry-prebuilt.yml` delegates to the pinned Vercel build and
  promotion job with source maps enabled.
- `production-prebuilt-pipeline.yml` runs the whole standard sequence: CI
  check, secret scan, runtime sync and the Sentry prebuilt release, which it
  calls at a reviewed SHA admitted in Infisical. It applies the event
  condition to every stage itself, so its callers keep a single job. Reusable
  workflows inherit the caller's event, repository and `workflow_ref`, so the
  OIDC claims checked by Infisical are unchanged.

Keep the caller's existing workflow filename, permissions, triggers, inputs,
secret names and dependency order. The entry points set `sync_only` and
`source_maps`, so omit those two inputs from the caller. A repository with a
local prebuilt workflow can adopt just the shared runtime sync entry point.
Infisical still checks the exact `production-delivery.yml@SHA` on the inner
job. Authorize and test the new SHA before the shared pin update goes to
`main`. Keep admitted fallback revisions during the rollout.

## Event-driven Vercel completion

TubeScribe, Biginjapan and Shelfer are enabled by immutable repository ID in the
pinned map. Their Production domains are fixed in trusted code and independently
verified against Vercel. Big in Japan verifies `biginjapan.tsilva.eu`. Shelfer
verifies `shelfer.tsilva.eu`.
Prebuilt and Worker callers retain their existing verification and `sync_only`
contracts, including staged checks, source maps and promotion gates.
No caller input selects an event mode, runner, vault, project, domain or command.

After successful main-push CI (or an authorized manual/relay dispatch), the same
trusted job validates GitHub OIDC, syncs the allowlisted Production keys, then
submits the exact SHA to Vercel. Deployment metadata binds the submission to its
initiating run ID/attempt, shared implementation SHA, and successful CI run
ID/attempt. The job ends without polling. Its success confirms submission only.
For this phase, `environment.deployment: false` keeps Production secrets, branch
restrictions, required reviewers and wait timers, but avoids a premature green
GitHub deployment record. The final verification job creates that record.
Custom deployment-protection apps are incompatible with GitHub's opt-out and
fail closed; do not remove those protections to enable this path.

The callers also accept Vercel's `vercel.deployment.success`, `.error`, `.canceled`
and `.failed` repository dispatches, including `.ignored` and `.skipped`
cancellations. A successful event means Vercel has built
and automatically promoted the deployment; `deployment.ready` is deliberately
not accepted. Both workflow conditions and the helper require Vercel's immutable
bot ID, the configured caller's immutable repository/project IDs, Production,
and the exact current main SHA. The event URL and claimed aliases are never fetched or trusted.

Completion validates the protected job's GitHub-issued OIDC identity but does
not exchange it with Infisical, read app keys, synchronize variables or deploy.
It independently rechecks GitHub's latest exact-commit CI; Vercel's project,
team, repository link, READY state and successful domain assignment; the stored
receipt; and the original caller run, attempt and pinned reusable workflow.
Failed, cancelled, replaced or retried initiators are rejected. A callback may
arrive while the initiating run is finishing cleanup: an in-progress original
run is permitted only with the same verified receipt and trusted callee pin.
Finally, the pinned Production hostname must currently point to that exact
deployment ID. Superseded commits and deployments cannot be reported verified.

Completion has a separate concurrency group so callbacks cannot displace queued
deployment submissions. Biginjapan and Shelfer keep their committed-secret scan
as a required predecessor of submission. Their independent completion job never
checks out application code; it rechecks the same successful CI and delivery
receipt instead of rerunning the application scanner. Repeated callbacks are
read-only. Failure events never report READY. There is no scheduled polling or build-wait sleep. The optional
`verify_deployment_id` input supports a one-shot, read-only `workflow_dispatch`
recheck; an empty input retains ordinary deployment behavior. A lost completion
event therefore requires explicit recovery rather than an assumed success.

These short, standard-library-only direct-delivery jobs use the fixed `ubuntu-slim`
runner mapping and a 14-minute timeout. Other callers keep `ubuntu-24.04` and
their existing timeout. No runner is supplied by callers. Completion adds a
separate job, so savings depend on build duration and per-job billing rounding;
using the lightweight runner limits that overhead.

Enabling the reviewed revision requires appending its exact `job_workflow_ref`
pin to the existing Infisical policy before updating a selected caller. Preserve
all old pins, claim restrictions, grants and token lifetimes. Completion does not
need an additional identity, service credential, webhook service or GitHub App.

## Infisical trust policy

The reader must require all of these signed OIDC claims server-side:

- `repository_owner_id`: `26742`
- `repository_id`: the reviewed caller IDs assigned to that reader in `apps.json`
- `ref`: `refs/heads/main`
- `workflow_ref`: the approved caller production-delivery paths on main
- `job_workflow_ref`: the shared workflow path at its reviewed full commit SHA
- subject: the approved owner's `Production` environment context
- issuer: `https://token.actions.githubusercontent.com`
- audience: `https://app.infisical.com`

Token lifetime is at most 900 seconds. Local checks additionally verify caller
name/ID, environment, exact SHA and the actual `workflow_run` or
`workflow_dispatch` event claim before login. The local JWT
parser does not replace Infisical's signature verification or trust policy.

The shared reader needs Viewer access to the registered projects, including
Waldofinder. Require the exact trusted reusable workflow pins in Infisical.
The pinned job enforces each application's allowlist. Its Infisical token
has access across the registered projects, so keep it inside that job.
Retiring a mapping also
requires reconciling reader grants and OIDC policy. A map edit cannot revoke
access or change a pinned revision. App jobs do not receive the reader access
token. Maintainers of this shared code, the Infisical administrator, and an
administrator of a hosted runner execution remain trusted.

## GA4 for plain browser JavaScript

After provisioning the site's stream ID in its pinned Production source, the
enrolled sites can use `production-ga4-runtime-sync.yml` to synchronize it as
public Config. The entry point delegates to the exact reviewed workflow revision
and uses the site's existing Vercel destination.

For a caller listed in `ga4-apps.json`, call the reviewed full SHA of
`production-delivery.yml` with `ga4_config_only: true` and a Production Vercel
credential. This mode reads only `PUBLIC_GA_MEASUREMENT_ID` and syncs it to the
mapped Vercel Production project. Chatex runs it separately from its Worker
secret sync. ScummBench uses an isolated GA4-only project with the reviewed
shared GitHub OIDC reader.

The shared browser asset step accepts `PUBLIC_GA_MEASUREMENT_ID` through the
caller's public Production build settings. Enroll the key in the approved
delivery route as Config before requesting it in `public_environment`. Use a
dedicated web stream for the production hostname and disable enhanced
measurement. If the site sets a Content Security Policy, allow only the Google
tag loader and Analytics collection endpoints used by that stream.

The browser offers a visitor-controlled Google Analytics toggle on the
configured HTTPS hostnames. It loads the tag after opt-in. Let the tag send
one page view per document through its configuration. Do not send a second
manual page view. Report only the site root without application routes, query
strings, or referrers. Verify ordinary collection on the production hostname
after a visitor grants consent.

## Trusted Sentry upload canary

The pinned `production-sentry-upload.yml` workflow accepts only ModelViz's
manual Production delivery dispatch with `sentry_upload_canary` selected.
It checks the current successful main commit and generates a synthetic
JavaScript and source-map pair. It verifies matching Debug IDs before
requesting Infisical access. The existing Production reader fetches
`SENTRY_AUTH_TOKEN` from the dedicated `sentry-ci-production` project, then
the checksum-verified Sentry CLI uploads the pair to `tsilva/modelviz` and
waits for Sentry to process it.

Grant the existing shared reader Viewer access to the CI project. Extend its
server-side `job_workflow_ref` condition with the exact reviewed
`production-sentry-upload.yml@SHA` while keeping the existing claims, pins
and TTL. The caller still uses `production-delivery.yml` on main and the
protected `Production` environment. The reusable job additionally rejects
every caller except ModelViz before login. The reader retains the permissions
of its existing project grants, so keep caller code and caller-controlled
configuration outside the trusted job.

The canary prints the synthetic release label and Debug ID for checking the
Sentry Artifact Bundles tab. It uses no application checkout, build, GitHub
artifact transfer or Vercel deployment. Ordinary Production delivery keeps
using its existing workflow.

## Trusted Sentry release upload

The prebuilt job generates and verifies matching Debug IDs in JavaScript and
its maps. It seals them with the shared age recipient, removes plaintext maps
from the deployment output and sends only the encrypted artifact through
GitHub Actions. The trusted job binds the artifact ID, digest, repository,
commit, run and attempt to the exact successful build. It checks out no
application code.

The existing reader fetches `SENTRY_AUTH_TOKEN` and the separate age
`SENTRY_MAP_HANDOFF_IDENTITY` from Production at the root of
`sentry-ci-production`. The age identity is supplied over a process pipe.
Only the Sentry CLI receives the Sentry token. The pinned project mapping in
`sentry-projects.json` selects the Sentry and Vercel destinations by immutable GitHub repository ID.
The uploader waits for Sentry to process the maps and finalizes the exact
release before the separate promotion job can verify and promote the staged
deployment. Neither credential is available to the build, Vercel or the
running application.

The promotion action checks all aliases immediately after Vercel accepts
promotion, then waits one second and two seconds before backing off to
five and six seconds. It reports acceptance time, alias verification time
and poll count. The limit remains 24 checks per hostname and 115 seconds
of scheduled waiting before the last check. A timeout fails the job
without resubmitting promotion.

`production-sentry-fleet-prebuilt.yml` keeps plain JavaScript maps in runner
scratch storage and verifies that the prebuilt deployment contains no maps.
Framework callers that emit browser maps without Debug IDs inject them before
sealing. Next.js maps can have hashed filenames distinct from their scripts.
The handoff pairs those maps by the scripts’ local source-map references and
removes CSS maps and maps with no deployed script before staging. The separate
uploader accepts only the encrypted artifact.

ScummWEB uses the same handoff from its custom build. It includes browser and
Next.js server assets with compiler-generated Debug IDs, preserving them in
the JavaScript that is deployed. The handoff strips any maps copied into the
Vercel functions before staging. ScummWEB verifies the staged runtime and
function layout before the shared promotion job can verify the exact release.

Add reviewed callers and the exact trusted upload workflow pin to Infisical's
existing signed OIDC claim conditions. Keep the current owner, branch,
Production environment, issuer, audience and token lifetime restrictions.
When rotating the age identity, update its public recipient in the shared
build action and deploy the reviewed matching versions together.

Private credentials are written only to Production Secret variables. Explicit
public configuration uses Production Config variables. Require Separate Values
remains enabled; Preview and Development are never overwritten. The relay's own
credentials must be in a separate vault inaccessible to the application reader.

The Sentry source-map callers classify `SENTRY_AUTH_TOKEN` as build-only in
`apps.json`. Their prebuilt jobs use the
existing encrypted GitHub `Production` environment secret for Sentry releases
and source maps. The runtime sync rejects overlapping build and runtime
allowlists before contacting either provider.

For rollout, append the reviewed shared SHA to the existing OIDC policy and
update the affected callers before rotating the Infisical source or GitHub
Production copies. Earlier pins still synchronize the old key to Vercel. Once
all affected callers have moved, review and remove any legacy Vercel Production
binding separately. Keep the public DSNs, Sentry project settings and applicable
smoke-test credentials in their existing delivery paths.

Waldofinder syncs `OPENROUTER_API_KEY` as a Vercel Production Secret and
`PUBLIC_GA_MEASUREMENT_ID` as Config from Production `/` in
`waldofinder-production`. Waldofinder's separate GitHub Actions job builds and deploys the prebuilt
artifact after synchronization.

PaperClean reads `PAPERCLEAN_CONVERSION_ENABLED` from its Production vault
at `/` and delivers it as a private Vercel Production Secret. Preserve the
disabled state during migration. Enabling document processing requires a
separate operational decision.

TubeScribe syncs its bucket-scoped `AWS_ACCESS_KEY_ID` and
`AWS_SECRET_ACCESS_KEY` from Production `/` in `tubescribe-production`.
Both are Vercel Production Secrets for its private R2 archive. The Neon
Realtime entries use Production `/neon-realtime` in the same project.
The caller builds and promotes the prebuilt release after synchronization,
then runs Lighthouse against Production.

Yomiru syncs its published subtitle storage, private source archive, and
Practice chat settings from Production `/` in `yomiru-production`. The two R2
buckets use separate bucket-scoped credentials. The bucket names, endpoints,
`PUBLIC_R2_ORIGIN`, and `YOMIRU_OPENROUTER_CHAT_MODEL` are Config variables. The
two credential pairs and `OPENROUTER_API_KEY` are Production Secrets. Yomiru’s
existing release route uses the synchronized Production environment.

Reshoot's allowlist includes its Production `NEON_REALTIME_URL` as public
configuration and `NEON_REALTIME_SECRET` as a private Secret. These values come
only from Reshoot's isolated Production vault; no other app's allowlist changes.
Its `RESHOOT_PAYMENTS_MODE` and four `STRIPE_TEST_*` monthly Price/portal object
IDs are public configuration from that vault. `STRIPE_TEST_SECRET_KEY` and
`STRIPE_TEST_WEBHOOK_SECRET` remain private Production Secrets. These settings
support sandbox subscriptions only; live billing is disabled by the application.

Reshoot's native Clerk/Vercel integration owns `CLERK_SECRET_KEY` and
`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`. They are an explicitly approved exception to
the Infisical source policy and are excluded from this sync. The integration
supplies distinct Production and Preview keys; delivery must not overwrite them.

TubeScribe's regular runtime allowlist also reads `TUBESCRIBE_DATABASE_URL`
and `CRON_SECRET` from Production `/` in `tubescribe-production`. Both are
Production-only Vercel Secrets. Before adopting this revision, verify the
direct database destination and maintenance credential in Infisical and
authorize the exact workflow revision in the OIDC policy. The database
override takes precedence over Neon aliases. Keep native Neon and Clerk
bindings out of the sync and preserve the separate provider-key job.

TubeScribe reads `NEON_REALTIME_URL` and `NEON_REALTIME_SECRET` from the fixed
Production `/neon-realtime` folder in its existing vault. The URL is public
Config and the sealing key is a write-only Secret. Its public origin still
comes from the vault root. Only the pinned map can select another source
folder for an allowlisted key. The existing Clerk and separate runtime
bindings stay outside synchronization.

## Verify and maintain

Run `python3 -m unittest discover -s .github/actions/production-delivery -p 'test_*.py'`
and lint both workflow YAML files before publication. Never log provider response
bodies or dump the environment while debugging. Error messages are deliberately
sanitized.

For an update, publish and test the reviewed shared commit, append the new exact
shared SHA in Infisical while retaining previous pins, then update the selected
caller's trigger and pin together and verify a canary. Old-pin removal requires
separate authorization after reviewing the corresponding live callers. Never
temporarily remove the `job_workflow_ref`
condition. Test that a normal app job and an unapproved shared revision cannot
exchange their GitHub tokens. Changes to `apps.json` require source/destination
review and the same pin rollout as any other trusted-code change.

If the reader additionally binds `event_name`, allow `workflow_run` and
`workflow_dispatch` while preserving all other claims. Keep old pins authorized
until every live caller has moved; archived disabled callers remain disabled.
Existing prebuilt and Worker delivery jobs keep their dependency ordering and
receive no Infisical reader access. CI caches and artifacts are never consumed
by the trusted credential job.

### TubeScribe provider sync

For TubeScribe's staged Runvault rollout, the pinned delivery caller sets
`tubescribe_provider_keys_only`. The sync reads exactly `OPENROUTER_API_KEY`
from Production `/openrouter` and `APIFY_TOKEN` from Production `/apify`.
It verifies the TubeScribe repository and Vercel project and writes both keys
as sensitive Production variables. This operation does not deploy the site.
The separately pinned prebuilt workflow supports `tubescribe_runvault` to
build and verify the packaged executable in the web and Workflow functions.

## Waxon database migrations

Only Waxon's Production caller may select `waxon_migrations_only: true`
on a reviewed, OIDC-approved full SHA of `production-delivery.yml`.
Call it after sync and successful exact-commit CI, before publication.
Omit deployment tokens and all other operation inputs. Skip it for staging.

The job checks the exact main commit's Drizzle journal and SQL bytes through
the GitHub Contents API against `waxon-migrations.json` before reading only
`DATABASE_URL_UNPOOLED` from Waxon Production. It runs the runner's system
PostgreSQL client with a clean environment and certificate verification.
An up-to-date database requires only a read-only ledger check. Divergence
or fewer than the eight baseline migrations blocks publication.

For new migrations, review each SQL statement for transaction safety, data
impact and rollback. Append its journal tag, timestamp and SHA-256 of the
unchanged UTF-8 file to the shared manifest. Keep earlier entries immutable.
Do not use psql commands, explicit transaction boundaries or operations
incompatible with a transaction. Authorize the reviewed shared revision and
update the app's workflow pin alongside the matching journal and SQL. Pending
changes are applied under an exclusive ledger lock and checked again after
commit. On failure inspect the ledger before retrying. Reverting an application
deployment does not reverse a committed database change.

## One-time automation import

Use `automation-import.yml` for parity and oracle. Pass only
`R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` by name even though both
are environment secrets. Verify both are present only at the environment
scope before granting access. The fixed environment jobs resolve their own
bindings. Never inherit secrets.
For repository secrets use `automation-repository-import.yml` with the
explicit key mapping. Both require an owner dispatch on the current default
branch, from an exact `import-automation.yml` caller generated by
`automation_import.caller`. Use a reviewed full workflow SHA. Keep each
repository ID, environment, key set and dedicated project together in
`automation-projects.json`. The two parity jobs retain their GitHub environment
gates. No application checkout, caller inputs, caches or artifacts are used.

Verify the destination is empty with no other workload access or syncs.
Only during the attended import, authorize the exact caller and pinned job
in the GitHub identity's OIDC policy and grant write access to that empty
project alone. Create the complete set once and compare it in memory.
On every exit withdraw import trust and remove write authority. Review partial
state before any recovery. Never retry by overwriting a source, grant write
access to a populated project or leave the import workflow authorized.
Keep the original bindings until the isolated consumer has passed verification.

## CV data publication

Only the registered CV sync caller on current main can publish. Its build job
has no Infisical access. Pass the three public generated files as a gzipped,
base64-encoded JSON object in `data`. The trusted job limits compressed and
expanded sizes and writes only the three fixed paths. Neither the files nor
any application code execute in that job. The registry stores the hash of
the reviewed caller with the full shared revision replaced by `PIN` and the
hash of the registered App client ID. Authorize the exact job SHA in OIDC.

Use the owner dispatch with `verify_only` enabled before retiring the original
key. This validates the generated payload, exact caller and App installation
scope and revokes the short-lived token without branch or PR changes.
Scheduled publication checks the sync bot, files, exact head revision and
required checks before requesting a squash merge. No force pushes are used.

## GradLab Modal delivery

Pin `gradlab-modal.yml` to a reviewed commit. Only the registered GradLab
workflows on the current main revision can use this reader. The registry hashes
each entry file with the exact shared reference normalized to `@PIN`.
The verification caller always uses `verify_only: true`. It checks read access
to apps in `gradlab-eval` without deploying, cleaning up or calling a function.

The privileged entry point reads only the two Modal keys in the dedicated
Infisical project. An isolated provider process under a separate UID receives
them by pipe with an empty inherited environment. The reviewed wheel hashes,
resource settings, serialized wrappers and protected-app retirement rules live
here. Never load these from the caller. Update them with the runtime contract
and validate the dispatch inputs and receipt schema before changing the pin.
The container imports the evaluator from the immutable GradLab image.
Only validated readiness fields reach the unprivileged receipt job.

## Private parity inputs

Use the fixed `parity-inputs` action as the first step of a fresh macOS job
and run the pinned `parity-reader.yml` alongside it. Only the receiver can
write attestations at this stage. Keep the validation jobs read-only.
The broker checks the exact caller file and current revision, then verifies
a GitHub-hosted attestation binding the receiver's ephemeral public key to
this repository, workflow, commit, run and first attempt. Only the reviewed
reader revision is admitted by Infisical. It checks the fixed account, bucket
and environment before reading the registered pair.

The owner-approved signing source for both readers is the root of
`stableretro-parity` in Infisical Production. Rotate the two R2 keys together
and verify both consumers after rotation. The oracle can request only the
registered Breakout object. The parity job can request its two registered
objects. Enforce these lists before login and sign only the fixed paths.
Neither application receives the stored pair.

The reader's only upload is the encrypted handoff. The recipient holds the
private key in memory, consumes the envelope once and validates each object
against pinned sizes and hashes before starting any repository code.
Signed GETs expire after 90 seconds. They are bearer authorizations until
expiry and must stay inside the two processes. The caller deletes the sealed
artifact after use with a one-day retention fallback. Private files stay in
runner temporary storage and must be removed even when a check fails.

Run the owner-only download check before changing any existing bindings.
It exercises the same jobs without building wheels or publishing a release.
Update normalized workflow hashes and both reviewed asset lists together.
Test the delivery suite and run `node --test .github/actions/parity-inputs/*.test.mjs`.

## GradLab host bindings

Only the registered default-branch workflow may call `gradlab-host.yml`.
The administrator checks the exact push CI revision, creates a one-time
recipient on the managed host and registers its public key, random challenge,
expiry and run context as `HOST_RECIPIENT` in the tracking project. Use
Production at the root of each project in `host_scopes.json`. The control and
cleanup tokens have the same variable name but independent sources.

Give the pinned reader Viewer access to those projects for delivery only.
Use a fresh dispatch for each attempt. The caller cannot supply a project,
key, endpoint or recipient. The only output is a run-bound X25519 / HKDF /
AES-GCM envelope. Relay it through authenticated host transport to the waiting
recipient. Verify the challenge, deadline, exact schemas and every existing
binding in memory. An equal destination needs no rewrite. Stop on any drift.
Remove the registration, ciphertext artifact and project memberships even
if verification fails. Fallback artifact retention is one day.

### EmbeddingViz Production broker

Pin `embeddingviz-delivery.yml` to a reviewed commit in the registered
`production-delivery.yml` caller. It takes no inputs or secrets. The caller
digest replaces the four matching classification, cache, delivery and purge pins with `PIN`. Review caller changes together with
the digest. Authorize the exact job workflow revision in Infisical and give
the GitHub OIDC reader Viewer access to the isolated EmbeddingViz deployment
project. Its only binding is `VERCEL_TOKEN` at the Production root. Rotate the
project token there. Leave the historical verification and import workflows
outside OIDC trust.

The first job verifies current main, exact successful CI, caller, project and
live alias. It returns only public build configuration and release metadata.
The build has no Production environment or OIDC permission. The staging job
reconstructs static Build Output API v3 files in a clean directory, verifies the
same-run artifact digest and stages without assigning a domain. Only the pinned
client receives the deployment token during upload. Promotion requires successful
Sentry processing, matching deployment metadata and the original live alias.
The promoter then verifies the hostname. Use a fresh owner dispatch on main
with `stage_prebuilt` selected to test through Sentry and asset publication without promoting.

The immediate successor of the registered pre-migration commit can seed the
HTML marker and edge headers with the original caller before caching starts.
It requires a successful automatic CI run and the pinned origin caller digest.
Subsequent releases require the CDN caller. Bind `SITE_ASSETS` only to the
EmbeddingViz bucket and render its publisher with
`node .github/actions/embeddingviz/worker.mjs REVIEWED_SHA`. The 32 MiB limit
applies only to the hashed ONNX runtime. Verify the manifest and files over HTTPS before staging the HTML.
Require the warm cache gate, then promote, invalidate only
the application hostname and verify the replacement. The audit input is read-only.
Reruns and superseded revisions fail closed. Keep the prior READY deployment
available for rollback. The broker limits workflow operations, while the
underlying token retains its issuer permissions.

### Temporary Vercel fleet import

Only a registered owner dispatch from the exact reviewed
`vercel-token-import.yml` file on current main can import. Require successful
push CI and a verified READY Production deployment on every registered alias.
Grant the OIDC reader temporary Member access only on the current empty,
sync-free destination. Admit only the reviewed import pin and exact caller.
The workflow creates the single Production root binding and compares it in
memory. Never retry a nonempty destination. Remove import trust and write
access on every exit. Retain the original binding through verified promotion.

### Registered Production delivery

Pin the reviewed broker workflows to the same full shared commit. Register
each caller by repository ID, exact file digest, project, domain set, allowed
operations and isolated Production source. To calculate the digest, replace
only that shared commit in the reviewed caller with the three bytes PIN, then
hash the resulting file with SHA-256, including its final newline. Changes
to this caller require a matching registration review.

Grant the reader Viewer on the registered project with the deployment
credential at the Production root. Trust the exact vercel-fleet.yml revision
in Infisical. Rotate the project-scoped token there. Never forward a GitHub
deployment token to these workflows. The credential does not enter the build.
Only public build settings and project build metadata go to that job.
Keep Worker publication, database migration and Sentry grants separate.

The broker verifies current main and successful push CI before each operation.
The unprivileged build seals source maps and transfers the standalone Build
Output API directory with one day of artifact retention. Staging verifies
artifact ownership, size and digest, reconstructs the project link in a clean
directory and submits only the prebuilt output without assigning domains.
Promotion requires the expected prior alias, an unaliased READY deployment
and matching run, revision, attempt and artifact receipt. Retain the previous
live deployment for rollback. Use a new owner dispatch on main to retry.

For Next.js with R2, require successful synchronization before publication,
signed storage verification, matching manifests, Sentry and the registered
cache checks. Keep each bucket's publisher pinned to the reviewed broker-next
workflow revision before adopting the caller. Preserve the existing
post-promotion purge and live checks. Stage-only runs must skip promotion.

### Publish before staging

For R2 releases, the nested build returns a sealed package without submitting
it to Vercel. Staging can cause immediate requests for stylesheets and other
dependencies. A request before publication can cache a 404 independently of
the successful cross-origin verification request.

Require successful publication and verification for the exact build manifest
before calling the staging broker. Match any early handoff to the final build
outputs first. The parent workflow passes the same package, previous deployment
and manifest to the broker. Promote only the resulting deployment and digest.
Keep the source-map and release checks, including the signed-out SSO probe on
protected sites. Stage-only runs never promote.

ScummBench keeps this asset pipeline and its restricted file list. Only the
canonical site serves anonymous results. Check its published feed, fallback
and unavailable local routes before staging and after promotion. After
promotion, require the exact commit. The staging broker checks that the
generated Vercel URL redirects signed-out visitors to uncached SSO before
promotion. Keep both the Infisical broker and site asset publisher pinned
to reviewed revisions.

### Custom public asset releases

DemoLab, Riftburn, ScummWEB and Yomiru register both the main caller and
`prebuilt-delivery.yml`. Review both hashes for any change. Compute SHA-256
over each UTF-8 workflow with the shared broker revision replaced by `PIN`.
Do not change existing signed publisher or cache actions when updating these pins.

DemoLab compares an independently generated gallery manifest with the sealed build
manifest and the full CDN receipt. The other three builds hand off only
public assets, sealed maps and prebuilt output. The broker checks the expected
function inventory, including forbidden routes, and matches the public and
runtime manifest identifiers where applicable. These checks precede promotion.
ScummWEB stages without promotion through the main caller's `stage_prebuilt`
input. Riftburn requires owner dispatch. Yomiru requires the exact release
SHA for any operation beyond synchronization. A verified live release follows
the verification path without another deployment.

## Don't Flinch static build

The owner dispatches the caller on main with the shared job in sync-only mode.
The dedicated Infisical project supplies only `PUBLIC_GA_MEASUREMENT_ID` and
`PUBLIC_SENTRY_DSN` from the root of Production. Both are public Config. The
trusted job exchanges GitHub OIDC for project-specific Vercel Config access
with audience `https://vercel.com/dontflinch-config`. Bind the provider policy
to the exact shared workflow revision, caller, owner, branch and environment.
The pinned Vercel project stays disconnected from Git. Its separate deployment
policy cannot grant configuration writes.

### Verified public copies

See [verified static copies](../r2-prebuilt/verified-copies.md) for eligible
files, old URL checks, protected application checks and rollback instructions.

### ModelViz

Use the same reviewed revision of `vercel-fleet.yml`, `cache-contract.yml`,
`modelviz.yml` and `refresh-public-pages.yml` in the registered caller.
Set `stage-only: true` for prebuilt staging without promotion or invalidation.
The public artifact contains only the sealed Vite graph, pinned DistilGPT2
metadata and selected brand files. Local model input stays in the browser.

Render the publisher with `node .github/actions/modelviz/worker.mjs <reviewed-commit-sha>`
from the reviewed checkout. Bind only the dedicated R2 bucket as `SITE_ASSETS`.
The custom domain allows GET and HEAD from the production site. The asset job
checks every manifest entry before promotion. The cache probe then requires
the matching hostname purge, a fresh HTML HIT and the promoted browser bundle.

### Public applications with a single hostname purge

MinariViz, DeDrive, Waxon and The AI Pit use the registered Next.js broker
with full asset verification. Only the exact public paths in
`release-audit/cache-sites.json` are eligible. The AI Pit homepage sets a
country cookie and stays private. Waxon's versioned brand fonts keep their
application origin. Don't Flinch publishes only its public landing images
through the owner-dispatched publisher. Its monitoring script is built
separately on the application origin.

Bind each publisher to its own `SITE_ASSETS` bucket. Render the Next.js
publishers with `node next-worker.mjs PROJECT REVIEWED_SHA broker`, or the
owner-only publisher with `node dontflinch-worker.mjs`, from
`publish-r2-assets`. Verify public CORS for the registered site and reject
unrelated origins. Roll out compatible verifier pins before applying the
bypass, error no-store and anonymous HTML expressions in that order. Require
the complete policy for new sites. A successful promotion must precede
hostname invalidation and release verification. Roll back by releasing a
tested revert through the same gates.

### SiteFactory previews

The owner dispatches the registered caller on current main after push CI.
Pass the same-run static input artifact ID as `package` to the pinned
`sitefactory.yml`. Review the entire public input inventory before changing
its SHA-256. The builder rejects unregistered bytes and paths, rewrites the
asset graph, and keeps previously referenced script and stylesheet bytes
reachable. Generate the create-only publisher with
`node .github/actions/publish-r2-assets/sitefactory-worker.mjs REVIEWED_SHA`
and bind only the dedicated public preview bucket as `SITE_ASSETS`.

The broker takes only verified HTML from the publication job. It compares
the exact receipt before requesting deployment access. Both prebuilt
Previews must be READY before switching any alias. Keep both prior IDs for
recovery. Reassign only the three registered aliases to their respective
previous deployments on rollback and verify the proposal and launch separately.
Keep preview HTML private, no-store and noindex. No Production promotion,
host-wide purge, private portal upload or payment integration runs here.

### ScummBench release observer

On a confirmed Cloudflare challenge the shared Lighthouse runtime navigates
to the affected URL in a fresh context. The verifier pauses the original
response before rendering, checks for a single anonymous network response
and reads the body directly. Scripts, redirect targets and subresources
never load. The feed check also verifies the outgoing CORS origin.

If both the direct and browser checks receive a Cloudflare challenge,
the ScummBench job requests an independent observation. Deploy the output
of `node .github/actions/r2-prebuilt/protected/render-observer.mjs REVIEWED_SHA`
as the standalone `scummbench-release-observer` Worker without bindings.
Review the exact broker revision when updating pins. Keep the existing
site asset publisher separate. The observer never receives bucket access.

The Worker authenticates the GitHub job and checks 11 fixed public routes.
After promotion it repeats the homepage read and checks the replay document
twice, requiring a warm hit for each page.
The audience binds the phase, manifest and a fresh nonce. The job checks
that the receipt matches the commit, run, first attempt and requested
observation, with a maximum clock difference of one minute. After promotion
the public build must also match the commit. A failed check blocks success.
Protected projects retain their existing signed-out probes.

### ScummBench public pages and asset rollout

Keep the existing results publisher independent. The static asset publisher
accepts the two entries' explicit module and stylesheet graph, WOFF2 subsets
and favicon. The packager removes those copies from the Vercel artifact.
The hosted CDN check must pass for the entire manifest before staging.

Before adopting this revision, review the publisher and observer pins,
the broker's Infisical trust and the ScummBench-only hostname purge grant
for `refresh-public-pages.yml`. Deploy
`.github/actions/r2-prebuilt/protected/homepage.mjs` as a separate Worker
without bindings on exactly `https://scummbench.tsilva.eu/` and
`https://scummbench.tsilva.eu/replays.html`. Keep the zone's
shared rules unchanged. Verify route availability and Workers Free headroom.
Old releases lack the opt-in header and stay uncached. Never activate the
new site build with the previous asset allowlist.

Install the Worker before enabling the replay marker. Each anonymous shell has
its own cache key and `X-ScummBench-Page` value (`public-results-v1` for the
root, `public-replays-v1` for replays), a 24-hour edge lifetime and browser
revalidation. Requests with query strings, cookies, credentials, framework
headers or ranges bypass the cache. Confirm that run and live links bypass
both keys. Leave all other paths and the results feed outside these routes.
Update the independent observer with the corresponding broker revision.
It requires 11 checks before promotion and 14 afterward.
After promotion, require the same attempt's broker success and purge the
hostname before checking both release stamps, second-request hits and the
shared asset prefix. On rollback immediately purge the same hostname and verify
the selected build, including the second request for cache-enabled builds.
Keep the prior immutable object graph and the independent results feed.

### Only Fans

Only the registered owner can dispatch the reviewed caller on the current
main commit after CI passes. The settings job supplies two public browser
settings. The Sentry uploader receives encrypted browser maps. The interface
publisher validates the complete file set and CDN receipt before staging.
Render the publisher with the reviewed shared revision using
`node .github/actions/publish-r2-assets/unfinished/worker.mjs onlyfans REVISION`.
Bind only the separate site assets bucket as `SITE_ASSETS`. Never bind the
game catalogue. Pin both the fleet and Sentry OIDC workflows to that revision.

On the first deployment, the broker requires the verified project domain,
no live production target and no assigned alias. It repeats these checks
after staging and before promotion. Subsequent releases require the existing
live deployment and use the normal rollback target. If a first promotion
fails, keep the site offline and investigate before retrying.

Only Fans publishes an exact 21-file interface graph including the title
widths, portrait background, OF icon and share image. Keep the two delivery
callers, cache contract, publisher, Sentry and fleet reader on one reviewed
revision. Enroll the cache-rules and refresh-onlyfans workflow pins as well.
The first cache preflight accepts two uncached observations of the specific
pre-enrollment release. Later promotions require a warm homepage. Only the
canonical anonymous homepage is eligible for a one-day edge lifetime with
browser revalidation. The purge job verifies promotion in the same attempt,
then invalidates that URL. The cache probe checks release replacement and
request bypasses. Roll back by releasing reverted application code through
the same gates on main. Keep the delivery adapter intact. A direct alias
switch would skip invalidation and release evidence.
