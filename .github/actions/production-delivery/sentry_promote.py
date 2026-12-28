"""Promote the exact staged prebuilt after the Sentry job succeeds."""

import os
import re
import sys
import time

import production_delivery as delivery
import sentry_project

# Keep 24 reads per hostname and the last poll at 115 seconds of total sleep.
ALIAS_DELAYS = (0, 1, 2) + (5,) * 14 + (6,) * 7

def promote(gallery=None, *, initial=False):
    if gallery is None:
        config = sentry_project.configuration()
    else:
        if gallery["repository"] != "tsilva/demolab" or gallery["githubRepositoryId"] != 1497743468:
            raise delivery.DeliveryError("Unexpected gallery")
        config = gallery
    domains = config["productionDomains"]
    if not domains:
        raise delivery.DeliveryError("No Production hostnames are registered for this project.")
    sha = delivery.context(config)
    delivery.verify_ci(config, sha)
    project = config["vercelProjectId"]
    deployment = delivery.required("SENTRY_STAGED_DEPLOYMENT")
    if not delivery.deployment_id(deployment):
        raise delivery.DeliveryError("Invalid staged deployment ID; no promotion.")
    delivery.verify_vercel(config)
    staged = delivery.vercel_request(config, "GET", f"/v13/deployments/{deployment}")
    expected = {
        "id": deployment,
        "projectId": project,
        "readyState": "READY",
        "target": "production",
        "prebuilt": True,
        "alias": [],
    }
    metadata = staged.get("meta") or {}
    if "NEXT_MANIFEST" in os.environ:
        manifest = os.environ["NEXT_MANIFEST"]
        if not re.fullmatch("[a-f0-9]{64}", manifest) or metadata.get("publicManifest") != manifest:
            raise delivery.DeliveryError("Staged deployment does not match the published manifest.")
    if (
        any(staged.get(key) != value for key, value in expected.items())
        or metadata.get("prebuiltCommit") != sha
        or metadata.get("prebuiltRun") != delivery.required("GITHUB_RUN_ID")
        or metadata.get("prebuiltAttempt") != delivery.required("GITHUB_RUN_ATTEMPT")
    ):
        raise delivery.DeliveryError("The staged deployment is outside this exact commit and run attempt.")
    if initial:
        import vercel_fleet
        if not vercel_fleet.before_first_release(config):
            raise delivery.DeliveryError("A live deployment appeared during initial promotion.")
    else:
        for domain in domains:
            alias = delivery.vercel_request(config, "GET", f"/v4/aliases/{domain}")
            if alias.get("alias") != domain or alias.get("projectId") != project:
                raise delivery.DeliveryError("Production hostname is no longer assigned to the pinned project.")
    delivery.context(config)
    # Vercel accepts this request with an empty 201 or 202 response. The
    # Production alias below is the confirmation that promotion completed.
    started = time.monotonic()
    delivery.vercel_request(
        config, "POST", f"/v10/projects/{project}/promote/{deployment}", read_json=False
    )
    accepted = time.monotonic()
    print(f"Promotion accepted in {accepted - started:.2f}s.")
    for poll, delay in enumerate(ALIAS_DELAYS, start=1):
        if delay:
            time.sleep(delay)
        aliases = {
            domain: delivery.vercel_request(config, "GET", f"/v4/aliases/{domain}")
            for domain in domains
        }
        if all(
            alias.get("alias") == domain
            and alias.get("deploymentId") == deployment
            and alias.get("projectId") == project
            for domain, alias in aliases.items()
        ):
            print(f"Verified all aliases in {time.monotonic() - accepted:.2f}s (polls={poll}).")
            for domain in domains:
                print(f"{domain} is serving {deployment} for commit {sha}.")
            return
    print(f"Aliases still pending after {time.monotonic() - accepted:.2f}s (polls={len(ALIAS_DELAYS)}).")
    raise delivery.DeliveryError("Timed out verifying all Production hostnames.")


if __name__ == "__main__":
    try:
        promote()
    except delivery.DeliveryError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print("Production promotion failed; private details suppressed.", file=sys.stderr)
        sys.exit(1)
