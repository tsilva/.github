"""Fetch the pinned ScummBench commit in an owner-reviewed AgentSCUMM run."""

import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import urllib.request

AGENTSCUMM = "tsilva/agentscumm"
AGENTSCUMM_ID = 1437490232
OWNER_ID = 26742
SCUMMBENCH = "tsilva/scummbench"
SCUMMBENCH_ID = 1453828526
SCUMMBENCH_COMMIT = "8b7473d19cd3cf2c75c9d1a09f7e33b8dfc4cb7d"
GITHUB = "https://api.github.com"
KEY_ENV = "SCUMMBENCH_CI_GITHUB_APP_KEY"
FULL_SHA = re.compile(r"[a-f0-9]{40}")


class CheckoutError(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def github_id(value):
    text = str(value)
    if not text.isascii() or not text.isdecimal() or int(text) < 1:
        raise CheckoutError("Invalid reviewed numeric identifier.")
    return int(text)


def verify_run_context(env, event):
    """Require the owner and the expected AgentSCUMM repository and refs."""
    if (
        env.get("GITHUB_REPOSITORY") != AGENTSCUMM
        or event.get("repository", {}).get("id") != AGENTSCUMM_ID
        or event.get("repository", {}).get("owner", {}).get("id") != OWNER_ID
        or github_id(env.get("GITHUB_ACTOR_ID", "")) != OWNER_ID
        or not FULL_SHA.fullmatch(env.get("GITHUB_SHA", ""))
    ):
        raise CheckoutError("The workflow requires the owner's exact AgentSCUMM commit.")

    name = env.get("GITHUB_EVENT_NAME")
    if name == "push" and env.get("GITHUB_REF") == "refs/heads/main":
        return
    if name != "pull_request":
        raise CheckoutError("This event cannot read the private ScummBench checkout.")

    pr = event.get("pull_request", {})
    ref = f"refs/pull/{github_id(event.get('number', ''))}/merge"
    if (
        pr.get("base", {}).get("ref") != "main"
        or (pr.get("base", {}).get("repo") or {}).get("id") != AGENTSCUMM_ID
        or (pr.get("head", {}).get("repo") or {}).get("id") != AGENTSCUMM_ID
        or pr.get("user", {}).get("id") != OWNER_ID
        or env.get("GITHUB_REF") != ref
    ):
        raise CheckoutError("Private integration requires an owner-authored same-repo PR to main.")


def request(method, url, bearer, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    headers = {
        "Accept": "application/vnd.github+json",
        "Authorization": "Bearer " + bearer,
        "User-Agent": "AgentSCUMM-ScummBench-CI",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if data:
        headers["Content-Type"] = "application/json"
    ask = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.build_opener(NoRedirect()).open(ask, timeout=30) as reply:
            return {} if reply.status == 204 else json.loads(reply.read(1_048_576))
    except (OSError, ValueError):
        raise CheckoutError("The approved checkout service request failed.") from None


def base64url(value):
    return base64.urlsafe_b64encode(value).rstrip(b"=")


def sign_app_jwt(key, app_id, fingerprint, public_tmp):
    der = subprocess.run(
        ["openssl", "pkey", "-pubout", "-outform", "DER"], input=key,
        capture_output=True, check=True, timeout=20,
    ).stdout
    if hashlib.sha256(der).hexdigest() != fingerprint:
        raise CheckoutError("The signing key fingerprint is outside the reviewed configuration.")
    now = int(time.time())
    parts = [base64url(json.dumps(v, separators=(",", ":")).encode())
             for v in ({"alg": "RS256", "typ": "JWT"}, {"iat": now - 30, "exp": now + 480, "iss": app_id})]
    signed = b".".join(parts)
    path = public_tmp / "jwt-message"
    path.write_bytes(signed)  # Only the JWT header and unsigned claims are written here.
    signature = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", "/dev/stdin", str(path)], input=key,
        capture_output=True, check=True, timeout=20,
    ).stdout
    return (signed + b"." + base64url(signature)).decode("ascii")


def mint_checkout_token(env, key, work, http, signer):
    app = github_id(env["SCUMMBENCH_CI_APP_ID"])
    installation = github_id(env["SCUMMBENCH_CI_INSTALLATION_ID"])
    fingerprint = env["SCUMMBENCH_CI_APP_FINGERPRINT"]
    if not re.fullmatch(r"[a-f0-9]{64}", fingerprint):
        raise CheckoutError("A reviewed signing-key fingerprint is required.")
    app_jwt = signer(key, app, fingerprint, work)
    response = http("POST", f"{GITHUB}/app/installations/{installation}/access_tokens", app_jwt,
                    {"repository_ids": [SCUMMBENCH_ID], "permissions": {"contents": "read"}})
    if not isinstance(response.get("token"), str) or not response["token"]:
        raise CheckoutError("GitHub did not issue a checkout credential.")
    return response


def verify_installation_scope(response):
    permissions = response.get("permissions")
    repos = response.get("repositories")
    if (
        not isinstance(repos, list) or len(repos) != 1
        or repos[0].get("id") != SCUMMBENCH_ID or repos[0].get("full_name") != SCUMMBENCH
        or permissions not in ({"contents": "read"}, {"contents": "read", "metadata": "read"})
    ):
        raise CheckoutError("GitHub granted access outside the reviewed ScummBench scope.")


def fetch_private_commit(token, dest):
    if dest.exists():
        raise CheckoutError("The private checkout destination must be empty.")
    clean = {k: v for k, v in os.environ.items()
             if not k.startswith(("GIT_", "ACTIONS_ID_TOKEN_REQUEST_"))
             and k not in {"GH_TOKEN", "GITHUB_TOKEN", KEY_ENV}}
    clean.update({
        "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_TERMINAL_PROMPT": "0",
    })
    fetch_env = clean | {
        "GIT_CONFIG_COUNT": "2",
        "GIT_CONFIG_KEY_0": f"http.https://github.com/{SCUMMBENCH}.git.extraHeader",
        "GIT_CONFIG_VALUE_0": "Authorization: Basic " + base64.b64encode(("x-access-token:" + token).encode()).decode(),
        "GIT_CONFIG_KEY_1": "http.followRedirects", "GIT_CONFIG_VALUE_1": "false",
    }
    # Keep auth in the fetch subprocess environment. Do not retain it in Git configuration.
    subprocess.run(["git", "init", "--quiet", "--template=", str(dest)],
                   check=True, capture_output=True, timeout=20, env=clean)
    subprocess.run(["git", "-C", str(dest), "fetch", "--quiet", "--depth=1", "--no-tags",
                    f"https://github.com/{SCUMMBENCH}.git", SCUMMBENCH_COMMIT],
                   check=True, capture_output=True, timeout=120, env=fetch_env)
    subprocess.run(["git", "-C", str(dest), "checkout", "--quiet", "--detach", "FETCH_HEAD"],
                   check=True, capture_output=True, timeout=30, env=clean)
    actual = subprocess.check_output(["git", "-C", str(dest), "rev-parse", "HEAD"], text=True,
                                     stderr=subprocess.PIPE, timeout=20, env=clean).strip()
    if actual != SCUMMBENCH_COMMIT:
        raise CheckoutError("ScummBench did not resolve to the pinned commit.")


def prepare(env, event, key, *, http=request, signer=sign_app_jwt, fetch=fetch_private_commit):
    verify_run_context(env, event)
    if not key:
        raise CheckoutError("The protected environment signing key is missing.")
    with tempfile.TemporaryDirectory(dir=env["RUNNER_TEMP"]) as td:
        response = mint_checkout_token(env, key, Path(td), http, signer)
    del key
    token = response["token"]
    try:
        verify_installation_scope(response)
        fetch(token, Path(env["GITHUB_WORKSPACE"]) / "scummbench")
    finally:
        http("DELETE", GITHUB + "/installation/token", token)


if __name__ == "__main__":
    try:
        prepare(os.environ, json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()),
                os.environ.pop(KEY_ENV, "").encode())
    except (CheckoutError, AttributeError, KeyError, ValueError, TypeError, IndexError, OSError,
            subprocess.SubprocessError):
        raise SystemExit("Protected ScummBench checkout failed. No checkout credential or private source was logged.") from None
    print("Verified the pinned ScummBench checkout. The checkout token was revoked.")
