<p align="center">
  <img src="logo.png" alt=".github" width="512"/>
  <br />
  <!-- repo-tagline:start -->
  <strong>🛠️ Shared reusable GitHub Actions workflows 🔧</strong>
  <!-- repo-tagline:end -->
</p>

<p align="center">
  <a href="https://github.com/tsilva/.github/actions/workflows/test-shared-workflows.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/tsilva/.github/test-shared-workflows.yml?branch=main&amp;label=CI" alt="Shared workflow tests status on main" /></a>
  <a href="https://github.com/tsilva/.github/releases/latest"><img src="https://img.shields.io/github/v/release/tsilva/.github?label=Release" alt="Latest GitHub release" /></a>
  <a href="https://github.com/tsilva/.github/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue" alt="MIT license" /></a>
</p>

Use these GitHub Actions workflows to run CI, review dependencies, publish releases and audit live sites. Your repository chooses when the workflow runs and which permissions it grants.

## Usage

To check dependency changes, add this job under `jobs` in an existing workflow triggered by `pull_request`. Grant the job read access to repository contents.

```yaml
jobs:
  review-dependencies:
    permissions:
      contents: read
    uses: tsilva/.github/.github/workflows/dependency-review.yml@d0f25c176cdf75aecd72364978e7f1e869adcd22
```

Open the pull request’s **Checks** tab. The review compares the base and head commits and fails on newly introduced high or critical advisories. For private repositories without access to the Dependency Review API, use the [lockfile scanner](docs/caller-guide.md#dependency-review-and-secret-scanning).

## Reusable workflows

- [Workflow catalog](docs/workflow-catalog.md) and [maintenance and pinning](docs/workflow-maintenance.md)
- [Python and uv](docs/caller-guide.md#python-and-uv-setup), [locked Python checks](docs/caller-guide.md#locked-python-checks) and [Node and pnpm](docs/caller-guide.md#node-and-pnpm-ci)
- [Lighthouse audits](docs/caller-guide.md#lighthouse-ci) and [README descriptions](docs/caller-guide.md#readme-tagline-syncing)
- [Trusted production delivery](docs/caller-guide.md#trusted-production-delivery) and [release and cache requirements](docs/workflow-catalog.md#release-requirements)

For Cloudflare Workers, follow the [Worker delivery guide](docs/worker-delivery.md) to review the registered `worker`, pin the shared `revision` and verify access before enabling `promote`.

For Turbo Toot, see the [first release and asset publisher requirements](.github/actions/production-delivery/README.md#turbo-toot-first-release).

For SiteFactory, follow the [preview release contract](.github/actions/production-delivery/README.md#sitefactory-previews) for verified R2 publication and separate Vercel aliases.

For Chatex, follow the [Worker delivery contract](.github/actions/production-delivery/README.md#chatex-worker) for the module handoff and runtime sync.

Pin privileged calls to a reviewed full commit SHA. Keep the [PyPI Trusted Publishing job](docs/caller-guide.md#pypi-trusted-publishing) in the package’s own release workflow.

## License

[MIT License](LICENSE).
