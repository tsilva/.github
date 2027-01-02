# Cloudflare Worker delivery

Keep each application Worker in its owning repository. Reuse shared publisher source and tested site policies here. Each publisher retains its own script and one site's bucket. A site release can upload approved assets through a publisher without permission to replace its code.

## Select the release path

[workers.json](../.github/actions/production-delivery/workers.json) maps a script to an owning repository, its numeric GitHub ID and an adapter. Independent applications and isolated infrastructure stay outside this registry. They cannot use this publisher. Keep their tests, migrations, runtime synchronization and stricter release gates in the owning project. A source location alone gives no authority to deploy.

For shared modules the registry includes a reviewed SHA-256 of the exact JavaScript bytes. When present, `workflow` and `revision` describe the job authorized to use the Worker. This asset workflow pin can differ from the pin used to **release Worker code**. Review the published caller, any nested reusable workflow, the active Worker and rollback compatibility together before changing either pin.

Keep domains, routes, triggers, bindings, compatibility settings and operational checks under version control. The shared workflow only replaces code on a pre-existing, fully enrolled Worker. It cannot create scripts or change routes, schedules, storage, credentials or migrations. Use dedicated delivery for additional bindings, queues, Durable Objects, migrations, multiple modules or traffic splits.

## Application releases

[Application registrations](../.github/actions/production-delivery/application-workers.json)
bind each exact caller to its repository ID, existing version, module list and
unique key. Generate callers with `application_worker.caller(name, pin)` using
the reviewed commit of [the application workflow](../.github/workflows/application-worker.yml).
Release the rooms service separately before a frontend that needs a new protocol.

Dispatch on main with promotion off. This checks exact CI, builds without
deployment credentials, verifies the canonical package, inspects the active
version and bindings, and probes the public service. Review both the module
digests and package digest. On explicit approval dispatch at the same commit
with promotion enabled and the 64 hexadecimal digits of the package digest.
Reject drift and review any non-reproducible build before proceeding.

After an upload, retry only a missing new version for up to three additional
reads, waiting one, two and four seconds. Never retry a write, a different
provider error or a verification mismatch. Check the latest version again
before promotion. If the list still shows the verified predecessor, repeat
the read with the same bounded delays. Reject every other unexpected version.

For the pending Chatex and companion releases only, verify each candidate and
original source against its recorded package digest, annotations, runtime
and namespaces on both dispatches. Promote only that immutable version,
without uploading again. Remove these exceptions with the verified receipts.

Code-only releases preserve existing runtime secrets by name from the latest
version, which must be the active rollback version. They cannot rotate or
provision secrets. Block releases with pending runtime changes until the
owning application's approved synchronization has been verified. Preserve
Durable Object namespaces and migrations. Never give the deployment identity
access to application projects. Verify health again after promotion, including
the temporary room test for the companion. Retain the previous version and
follow the recovery process below. Register the new live version before another release.

The NESVibes asset publisher requires the registered `REVISION` binding on
the active version and every candidate, including versions used for recovery.

## Review and enroll

1. Confirm the live account, script, signed request policy, bucket, runtime, route and current version using read-only evidence. Check for dashboard drift. Reproduce the proposed module and compare it with the approved source. Review differences before updating any expected digest. Existing renderer commands are local review tools only.
2. Check the [publisher policy](../.github/actions/publish-r2-assets/publisher-policy.mjs), project registration, caller restrictions, asset types, cache headers, rejected requests and previous-release compatibility. Run the tests below. Use isolated synthetic storage for write tests.
3. Authorize provider access separately. [worker-access.json](../.github/actions/production-delivery/worker-access.json) pins one hosting account, one dedicated Infisical project and one project-only Viewer identity. A shared login can read every key in the project. Limit its contents to Worker deployment tokens, exclude other readers and integrations, and review all trusted uploaders together. Do not reuse the application reader or give the deployment relay access.
4. Create a separate Cloudflare Individual Workers Editor token for exactly one existing script per grant. In the Production root store it under `CF_WORKER_<SCRIPT>_TOKEN`, converting the script name to uppercase and replacing hyphens with underscores. Never share a token between scripts. Existing specialized application uploaders must enforce a fixed, distinct key and destination in their own reviewed code. No caller selects a credential, project or account.
5. Register the reviewed target in [worker-grants.json](../.github/actions/production-delivery/worker-grants.json). Missing entries block the release. A registration alone supplies no credential or provider permission.

| Field | Required evidence |
|---|---|
| `key` | Exact unique key name derived from the registered script |
| `previous` | UUID of the single version currently receiving 100% of traffic and approved for recovery |
| `date` and `flags` | Existing runtime compatibility date and exact compatibility flags |
| `bucket` | Unique existing `SITE_ASSETS` R2 bucket name, or JSON `null` for a binding-free adapter |
| `subject` | Exact repository prefix of the verified GitHub OIDC subject before the Production environment suffix |

The NESvibes publisher also checks the registered `REVISION` binding. The broker binds the script to the repository name, numeric ID and exact caller, verifies the complete module, then reads one key without imports or reference expansion. Treat compromise of the shared identity or a trusted uploader as affecting the entire deployment project. Disable affected access and rotate all exposed tokens before resuming releases.

Restrict OIDC server-side to the GitHub issuer, the Infisical audience, the registered owner, repository IDs, Production subjects, caller paths on main, owner dispatch, first attempts and immutable reusable workflow references. Use explicit alternatives for multiple reviewed values. Avoid wildcards. Each trusted job must enforce the exact combination for its target. Set token TTL and maximum TTL to five minutes and use count to one. Verify the live policy after the shared commit is published and before installing a caller. Review pin changes and retire obsolete trust after successor verification.

## Install the caller

From the reviewed shared checkout, set `WORKER` to the registered script name and `PIN` to the full published commit of this repository. Generate the caller for review.

```sh
python3 -B .github/actions/production-delivery/worker_release.py caller "$WORKER" "$PIN"
```

Place the exact output in `.github/workflows/release-<script-name>.yml` in the owning repository. Review any existing file before replacing it. The caller fixes `worker` and `revision`. Its only dispatch input is the boolean `promote`. The revision must equal the full SHA on `uses`. Run actionlint and the owning repository's checks. Publishing a caller, granting access and dispatching a release require separate authorization.

## Release and recover

The publisher checks the existing public endpoint before downloading the module or requesting Infisical access. Both the initial check and the check after promotion identify the client as `production-delivery`. An unexpected response, including an edge challenge, blocks verification. Inspect the active version and endpoint before retrying.

Dispatch as the owner on the latest main commit after its push CI passes. Leave `promote` off for the first run. This checks the active version, runtime, bindings and public response without staging or changing traffic. Only after a successful check and release authorization, dispatch with `promote` on for the same commit. The build job checks the exact caller bytes, tests the registry and uploads one raw module without deployment credentials. The Production job resolves its trusted checkout from GitHub OIDC. It checks the source, artifact ID, run, attempt and digest without executing the downloaded module. During promotion it verifies the active version, bindings and runtime, stages a version, then repeats the checks before moving traffic.

Retain the run, attempt, caller commit, shared revision, artifact ID, module digest, candidate and previous version IDs. A candidate record alone proves no promotion. Check the active version and endpoint probes, then separately verify the owning service's signed access, public URLs, cache policy and rollback assets where applicable. Keep this evidence with the release. Review the new active version as `previous` before the next release.

If promotion or verification is uncertain, stop and inspect traffic. Use the approved recovery procedure only after confirming the old code still works with the current bindings, data and callers. Verify traffic and behavior again. Reserve dashboard edits for explicitly authorized emergency recovery and reconcile them in Git before the next release.

## Local verification

Use Node 24, Python 3 and actionlint from the repository root. Tests use synthetic provider responses. They cannot verify hosted permissions or live traffic.

```sh
node --test .github/actions/publish-r2-assets/publisher-registry.test.mjs
python3 -B -m unittest discover -s .github/actions/production-delivery -p 'test_worker_release.py'
actionlint .github/workflows/worker-release.yml
```
