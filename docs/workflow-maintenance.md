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
