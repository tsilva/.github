"""Resolve immutable repository identities to reviewed Sentry and Vercel destinations."""

import json
from pathlib import Path

import production_delivery as delivery

PROJECTS = json.loads(Path(__file__).with_name("sentry-projects.json").read_text())


def configuration():
    caller_id = delivery.required("GITHUB_REPOSITORY_ID")
    config = PROJECTS.get(caller_id)
    if (
        not config
        or str(config["githubRepositoryId"]) != caller_id
        or delivery.required("GITHUB_REPOSITORY_OWNER_ID") != "26742"
        or delivery.required("GITHUB_REPOSITORY") != config["repository"]
    ):
        raise delivery.DeliveryError("Repository has no pinned Production Sentry destination.")
    return config | {"vercelTeamId": "team_eE2Iv7IMqPOx8ZVN2xNfR2f0"}
