# Cloudflare Worker delivery

Keep each application Worker in its owning repository. Reuse shared publisher source and tested site policies here. Each publisher retains its own script and one site's bucket. A site release can upload approved assets through a publisher without permission to replace its code.

## Select the release path

[workers.json](../.github/actions/production-delivery/workers.json) maps a script to an owning repository, its numeric GitHub ID and an adapter. Independent applications and isolated infrastructure stay outside this registry. They cannot use this publisher. Keep their tests, migrations, runtime synchronization and stricter release gates in the owning project. A source location alone gives no authority to deploy.

For shared modules the registry includes a reviewed SHA-256 of the exact JavaScript bytes. When present, `workflow` and `revision` describe the job authorized to use the Worker. This asset workflow pin can differ from the pin used to **release Worker code**. Review the published caller, any nested reusable workflow, the active Worker and rollback compatibility together before changing either pin.

Keep domains, routes, triggers, bindings, compatibility settings and operational checks under version control. The shared workflow only replaces code on a pre-existing, fully enrolled Worker. It cannot create scripts or change routes, schedules, storage, credentials or migrations. Use dedicated delivery for additional bindings, queues, Durable Objects, migrations, multiple modules or traffic splits.

## Review and enroll

1. Confirm the live account, script, signed request policy, bucket, runtime, route and current version using read-only evidence. Check for dashboard drift. Reproduce the proposed module and compare it with the approved source. Review differences before updating any expected digest. Existing renderer commands are local review tools only.
2. Check the [publisher policy](../.github/actions/publish-r2-assets/publisher-policy.mjs), project registration, caller restrictions, asset types, cache headers, rejected requests and previous-release compatibility. Run the tests below. Use isolated synthetic storage for write tests.
3. Separately authorize the provider access and enrollment. [worker-grants.json](../.github/actions/production-delivery/worker-grants.json) starts empty. A missing grant blocks publication. Key each reviewed entry by the exact registered Worker name.

| Field | Required evidence |
|---|---|
| `account` | Verified 32-character Cloudflare account ID |
| `previous` | UUID of the single version currently receiving 100% of traffic and approved for recovery |
| `date` and `flags` | Existing runtime compatibility date and exact compatibility flags |
| `bucket` | Unique existing `SITE_ASSETS` R2 bucket name, or JSON `null` for a binding-free adapter |
| `vault` and `identity` | Dedicated Infisical project and machine identity UUIDs |
| `subject` | Exact repository prefix of the verified GitHub OIDC subject before the Production environment suffix |

The NESvibes publisher also checks the registered `REVISION` binding. Keep secret values out of the registry. Allow only `CLOUDFLARE_WORKER_TOKEN` from the designated project's `prod` root. Require approved, isolated Worker edit access. Stop if the available provider scope is broader than approved. Never reuse an application reader, a Vercel credential or a fleet-wide token.

Restrict the identity server-side to the exact GitHub issuer, audience, owner, repository ID, subject, Production environment, caller path on main, owner dispatch and immutable reusable `job_workflow_ref`. Review this trust after publishing the shared commit and before enabling a caller. Changes to trusted revisions need fresh review.

## Install the caller

From the reviewed shared checkout, set `WORKER` to the registered script name and `PIN` to the full published commit of this repository. Generate the caller for review.

```sh
python3 -B .github/actions/production-delivery/worker_release.py caller "$WORKER" "$PIN"
```

Place the exact output in `.github/workflows/release-<script-name>.yml` in the owning repository. Review any existing file before replacing it. The caller passes only `worker` and `revision`. The revision must equal the full SHA on `uses`. Run actionlint and the owning repository's checks. Publishing a caller, granting access and dispatching a release require separate authorization.

## Release and recover

The publisher checks the existing public endpoint before downloading the module or requesting Infisical access. Both the initial check and the check after promotion identify the client as `production-delivery`. An unexpected response, including an edge challenge, blocks verification. Inspect the active version and endpoint before retrying.

Dispatch once as the owner on the latest main commit after its push CI passes. The build job checks the exact caller bytes, tests the registry and uploads one raw module without deployment credentials. The Production job resolves its trusted checkout from GitHub OIDC. It checks the source, artifact ID, run, attempt and digest without executing the downloaded module. It validates the active version, bindings and runtime, stages a version, then repeats the checks before moving traffic.

Retain the run, attempt, caller commit, shared revision, artifact ID, module digest, candidate and previous version IDs. A candidate record alone proves no promotion. Check the active version and endpoint probes, then separately verify the owning service's signed access, public URLs, cache policy and rollback assets where applicable. Keep this evidence with the release. Review the new active version as `previous` before the next release.

If promotion or verification is uncertain, stop and inspect traffic. Use the approved recovery procedure only after confirming the old code still works with the current bindings, data and callers. Verify traffic and behavior again. Reserve dashboard edits for explicitly authorized emergency recovery and reconcile them in Git before the next release.

## Local verification

Use Node 24, Python 3 and actionlint from the repository root. Tests use synthetic provider responses. They cannot verify hosted permissions or live traffic.

```sh
node --test .github/actions/publish-r2-assets/publisher-registry.test.mjs
python3 -B -m unittest discover -s .github/actions/production-delivery -p 'test_worker_release.py'
actionlint .github/workflows/worker-release.yml
```
