"""Verify already successful CI using only the caller's read-only GitHub token."""

import json
import sys
from pathlib import Path

import production_delivery as delivery


CALLER_CONFIG = Path(".github/scripts/production-delivery.json")


def main():
    try:
        caller = json.loads(CALLER_CONFIG.read_text())
        repository_id = caller["githubRepositoryId"]
        if type(repository_id) is not int or str(repository_id) != delivery.required(
            "GITHUB_REPOSITORY_ID"
        ):
            raise ValueError()
        config = {"repository": caller["repository"], "githubRepositoryId": repository_id}
    except (OSError, KeyError, TypeError, ValueError):
        raise delivery.DeliveryError(
            "Caller delivery configuration does not identify this repository."
        ) from None

    sha = delivery.context(config)
    delivery.verify_ci(config, sha)
    delivery.context(config)
    print("CI passed for commit " + sha)


if __name__ == "__main__":
    try:
        main()
    except delivery.DeliveryError as error:
        sys.exit(str(error))
    except Exception:
        sys.exit("Production CI verification failed; details suppressed.")
