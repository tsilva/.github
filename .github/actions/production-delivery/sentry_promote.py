"""Promote the exact staged prebuilt after the Sentry job succeeds."""

import sys
import time

import production_delivery as delivery

CONFIG = {
    "repository": "tsilva/embeddingviz",
    "githubRepositoryId": 1228841811,
    "vercelProjectId": "prj_2Nu7WItUtZ7nUkLlQawAdsdi9zyt",
    "vercelProjectName": "embeddingviz",
    "vercelTeamId": "team_eE2Iv7IMqPOx8ZVN2xNfR2f0",
}
DOMAIN = "embeddingviz.tsilva.eu"


def promote():
    if delivery.required("GITHUB_REPOSITORY_OWNER_ID") != "26742":
        raise delivery.DeliveryError("Unexpected repository owner; no promotion.")
    sha = delivery.context(CONFIG)
    delivery.verify_ci(CONFIG, sha)
    project = CONFIG["vercelProjectId"]
    deployment = delivery.required("SENTRY_STAGED_DEPLOYMENT")
    if not delivery.deployment_id(deployment):
        raise delivery.DeliveryError("Invalid staged deployment ID; no promotion.")
    delivery.verify_vercel(CONFIG)
    staged = delivery.vercel_request(CONFIG, "GET", f"/v13/deployments/{deployment}")
    expected = {
        "id": deployment,
        "projectId": project,
        "readyState": "READY",
        "target": "production",
        "prebuilt": True,
        "alias": [],
    }
    metadata = staged.get("meta") or {}
    if (
        any(staged.get(key) != value for key, value in expected.items())
        or metadata.get("prebuiltCommit") != sha
        or metadata.get("prebuiltRun") != delivery.required("GITHUB_RUN_ID")
        or metadata.get("prebuiltAttempt") != delivery.required("GITHUB_RUN_ATTEMPT")
    ):
        raise delivery.DeliveryError("The staged deployment is outside this exact commit and run attempt.")
    path = f"/v4/aliases/{DOMAIN}"
    alias = delivery.vercel_request(CONFIG, "GET", path)
    if alias.get("alias") != DOMAIN or alias.get("projectId") != project:
        raise delivery.DeliveryError("Production hostname is no longer assigned to the pinned project.")
    delivery.context(CONFIG)
    # Vercel accepts this request with an empty 201 or 202 response. The
    # Production alias below is the confirmation that promotion completed.
    delivery.vercel_request(
        CONFIG, "POST", f"/v10/projects/{project}/promote/{deployment}", read_json=False
    )
    for _ in range(24):
        alias = delivery.vercel_request(CONFIG, "GET", path)
        if (
            alias.get("alias") == DOMAIN
            and alias.get("deploymentId") == deployment
            and alias.get("projectId") == project
        ):
            print(f"{DOMAIN} is serving {deployment} for commit {sha}.")
            return
        time.sleep(5)
    raise delivery.DeliveryError("Timed out verifying the Production hostname.")


if __name__ == "__main__":
    try:
        promote()
    except delivery.DeliveryError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print("Production promotion failed; private details suppressed.", file=sys.stderr)
        sys.exit(1)
