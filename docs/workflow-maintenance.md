# Maintain shared workflows

Use `@main` for read-only shared CI jobs. Changes to `main` pass required PR checks. Test an external caller against the candidate commit before promoting changes to the caller contract. Caller repositories pick up a shared fix on their next run.

Use a reviewed full commit SHA for privileged workflow calls. The [Production delivery trust contract](../.github/actions/production-delivery/README.md#verify-and-maintain) describes how to move the authorized Infisical pin and verify the rollout. Keep caller triggers, required check names, and environment policy in each repository.

Prebuilt Sentry callers can follow `production-runtime-sync.yml@main` and
`production-sentry-prebuilt.yml@main`. These entry points delegate to reviewed
commit SHAs. Infisical continues to authorize the pinned runtime sync job. To
advance that implementation, authorize the new exact SHA before merging the
shared pin update through a PR. Existing callers then pick it up on their next
Production delivery.

## Update the Actions dependency lockfile

Secret scanning, Dependency Review, and Lighthouse CI are enrolled in `.github/workflows/actions.lock`. GitHub runs each locked step action at the recorded commit. Other workflows can retain inline SHA pins as they adopt the lockfile. Reusable workflow calls and tools installed by scripts use their own pinning policies.

For dependencies managed by Dependabot, review both the workflow and lockfile changes in its PR. For manual changes, install the [GitHub Actions lockfile CLI](https://github.com/github/gh-actions-lock) and run these commands from the repository root.

```sh
gh actions-lock .github/workflows/secret-scanning.yml .github/workflows/dependency-review.yml .github/workflows/lighthouse-ci.yml
gh actions-lock --verify .github/workflows/secret-scanning.yml .github/workflows/dependency-review.yml .github/workflows/lighthouse-ci.yml
```

When onboarding another workflow, add it to the verifier's workflow list. Review any changes to the resolved commit, owner ID, and repository ID. The [GitHub lockfile guide](https://docs.github.com/en/actions/how-tos/secure-your-work/lock-workflow-dependencies) covers action allowlists, local composites, and updates to moved tags.

## PyPI Trusted Publishing

Keep the PyPI publish job in each package's top-level release workflow and maintain its existing `pypi` environment. Run builds in a job with read-only permissions. Download the built distributions in the publish job and call `pypa/gh-action-pypi-publish` directly with `id-token: write`. Reuse toolchain setup or standard build and artifact steps where the package's checks match.

The `publish-pypi.yml` reusable workflow and the PyPI mode of `release.yml` are legacy entry points. [PyPI Trusted Publishing](https://docs.pypi.org/trusted-publishers/troubleshooting/#reusable-workflows-on-github) requires a top-level workflow. Existing GitHub-only release callers can continue using `publish_to_pypi: false`.

## Site CI with a setup-node pnpm cache

Use the `corepack-pnpm` composite after Node setup when a caller needs to keep
the setup-node pnpm cache or explicitly activate the package's pnpm version.
Pass the existing cache key paths and choose `prefer-offline` for callers that
already use it. Leave `cache-dependency-path` empty to skip cache restoration.
The composite always installs from a frozen lockfile with scripts disabled.

## Lighthouse reports tied to a deployment

Use the `deployment-lighthouse` composite in an existing read-only audit job
when each sample must attest to the same deployment. Check out the successful
Production workflow's exact commit, install locked dependencies, and pass the
deployment ID from that workflow's run and attempt. The caller implements
`scripts/lighthouse-ci.mjs`, including URL and deployment validation, scoring,
and redaction before writing any file under `.internal/evidence/lighthouse-ci/`.
Use `if: always()` on the composite and pass `job.status == 'success'` as `run-audit` so it
can collect evidence after a failure. The action uploads those files to GitHub
Actions for seven days.

## Python CI with project extras

If the existing CI job installs optional project extras and audits with
`pip-audit`, set `install-extras` and `use-pip-audit` on `python-uv-checks`.
Keep the caller's extras and audit tools in the frozen lockfile. A caller can
continue running import checks and package builds after the shared steps.

## Documentation-only delivery skips

Use the pinned `r2-prebuilt/changes` action with `docs-only: 'true'` in the
read-only changes job. Map `skip_delivery` to the caller's `docs_only` output.
Keep the named intentional skip step so the next run can find the last
confirmed promotion. Manual releases, test changes, incomplete comparisons
and missing promotion evidence require full delivery. Keep exact CI, secret
scanning, cache and promotion gates in the caller. Review the normalized
caller digest and authorize the new broker revision before rollout.

## Python release setup

Use `setup-python-uv` with the existing Python and uv versions. Set
`uv-only: 'true'` when Python is selected before a version check. Preserve
the original condition and cache policy. Pass `enable-cache: 'auto'` for
setup-uv's event-sensitive default and `prune-cache: 'true'` only for
packages that already prune. Keep package checks and publication local.

## Python release artifacts

After the repository's version checks and uv setup, call
`python-release-artifacts` to build a wheel and source distribution, validate
both archives, and store them for the existing release jobs. Set
`ignore-uv-config` for callers that already use `uv build --no-config`. Pass
the existing upload decision if a caller validates packages even when no
release is due. Keep trusted publication and any additional release checks
in the caller workflow.

## GitHub releases for Python packages

Call `publish-github-package-release` from the package's existing GitHub
release job with `contents: write`. Pass the tag from the job that built and
uploaded `python-package-${{ github.sha }}`. The action downloads that artifact
from the current run. It creates a missing tag at the build commit, checks the
commit behind an existing tag, and publishes only when the tag matches. Keep
the version checks, release conditions, and PyPI publishing job in the caller.

If the GitHub release job fails after creating the tag, rerun failed jobs while
the original artifacts are available. The action can reuse a tag at the build
commit without moving it.

## Owner maintenance policy

[Maintenance defaults](../.github/maintenance.json) extend the
[RepoMan owner settings](../.repoman.json) without changing the manifest
schema. Use the existing repository and hostname overrides for required
files and telemetry. A missing declaration or an expired observation
needs verification. Keep private repository names and access details out
of the public policy.

RepoMan compares each published caller with the latest protected main
revision. The comparison target is a candidate. New callers use the
reviewed bootstrap revision. Advance it through a policy review after
testing that revision. The inherited list identifies existing read-only
references that already follow main. Keep full pins on new calls and
retain pinned callers. Changes to deployment, identity, release, write
permissions, or a caller contract require separate review. An update
proposal never authorizes publication.

Use weekly grouped minor and patch proposals with the one-day cooldown
for Actions. Keep other ecosystems and security alerts enabled. Preserve
custom workflows, license decisions and protected sites. Check actual
provider bindings and release evidence separately from policy settings.
