"""Check the registered Vercel destination for delivery without runtime keys."""

import sys

import production_delivery as delivery
import sentry_project


def verify():
    config = sentry_project.configuration()
    sha = delivery.context(config)
    delivery.verify_ci(config, sha)
    delivery.context(config)
    delivery.verify_vercel(config)
    print(f"Verified the pinned Vercel project for CI commit {sha}.")


if __name__ == "__main__":
    try:
        verify()
    except delivery.DeliveryError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    except Exception:
        print("Production project verification failed; private details suppressed.", file=sys.stderr)
        sys.exit(1)
