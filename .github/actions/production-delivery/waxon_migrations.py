"""Fixed Waxon migration operation. Never runs the caller's scripts or package manager."""

import base64
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

import production_delivery as delivery

KEY = "DATABASE_URL_UNPOOLED"
LEDGER = "drizzle.__drizzle_migrations"
# Never replay the original destructive migrations against a reset or unrelated DB.
BASELINE = 8


def require(condition):
    if not condition:
        raise ValueError("migration guard rejected input")


def source():
    config = delivery.configuration()
    require(config["repository"] == "tsilva/waxon"
            and config["githubRepositoryId"] == 1252573192
            and config["infisicalProjectId"] == "ad93d013-8087-4bcb-bf12-63ef33e13282"
            and config["identityId"] == "672c01c3-c025-40f9-b89b-5abcc03e8261"
            and KEY in config["secretNames"]
            and KEY not in config.get("configNames", [])
            and KEY not in config.get("secretPaths", {})
            and delivery.required("GITHUB_EVENT_NAME") in ("workflow_dispatch", "workflow_run"))
    return {**config, "secretNames": [KEY], "configNames": [], "secretPaths": {}}


def contents(sha, path):
    response = delivery.request(
        "GET", f"{delivery.GITHUB}/repos/tsilva/waxon/contents/drizzle-v2/{path}?ref={sha}",
        delivery.required("GH_TOKEN"),
    )
    require(response["type"] == "file" and response["encoding"] == "base64")
    return base64.b64decode(response["content"].replace("\n", ""), validate=True)


def reviewed(sha):
    manifest = json.loads(Path(__file__).with_name("waxon-migrations.json").read_bytes())
    journal = json.loads(contents(sha, "meta/_journal.json"))
    require(journal["dialect"] == "postgresql" and journal["version"] == "7"
            and len(journal["entries"]) == len(manifest) >= BASELINE)
    rows = []
    for index, (entry, pin) in enumerate(zip(journal["entries"], manifest)):
        tag, stamp = pin["tag"], pin["when"]
        require(entry["idx"] == index and entry["tag"] == tag and entry["when"] == stamp
                and re.fullmatch(r"[0-9]{4}_[a-z0-9_]+", tag)
                and type(stamp) is int and (not rows or stamp > rows[-1][1]))
        sql = contents(sha, tag + ".sql")
        require(hashlib.sha256(sql).hexdigest() == pin["sha256"])
        rows.append((pin["sha256"], stamp, sql.decode()))
    return rows


def connection(value):
    url = urlsplit(value)
    query = parse_qs(url.query, strict_parsing=True)
    require(url.scheme in ("postgres", "postgresql") and url.username and url.password
            and re.fullmatch(r"[a-z0-9.-]+\.neon\.tech", url.hostname or "")
            and "-pooler" not in url.hostname and url.port in (None, 5432)
            and re.fullmatch(r"/[a-zA-Z0-9_-]+", url.path) and not url.fragment
            and query.get("sslmode") in (["require"], ["verify-full"])
            and set(query) <= {"sslmode", "channel_binding"}
            and query.get("channel_binding", ["require"]) == ["require"])
    return dict(PGHOST=url.hostname, PGPORT="5432", PGDATABASE=url.path[1:],
                PGUSER=unquote(url.username), PGPASSWORD=unquote(url.password),
                PGSSLMODE="verify-full", PGSSLROOTCERT="/etc/ssl/certs/ca-certificates.crt",
                PGCHANNELBINDING="require", PGCONNECT_TIMEOUT="10",
                PGOPTIONS="-c statement_timeout=120000 -c lock_timeout=10000")


def execute(env, sql):
    # No shell, connection string argument, inherited OIDC token or provider output.
    result = subprocess.run(
        ["/usr/bin/psql", "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1"],
        input=sql.encode(), env=env, capture_output=True, timeout=150, check=True,
    )
    return result.stdout.decode().splitlines()


def history(env):
    return execute(env, f"BEGIN READ ONLY; SELECT hash,created_at FROM {LEDGER} "
                        "ORDER BY created_at,id; COMMIT;")


def apply(env, rows, authorize):
    expected = [f"{digest}|{stamp}" for digest, stamp, _ in rows]
    current = history(env)
    require(len(current) >= BASELINE and current == expected[:len(current)])
    if len(current) == len(expected):
        return 0
    authorize()
    # Recheck the complete prefix under an exclusive lock before applying pending SQL.
    prefix = ",".join(f"'{row}'" for row in current)
    sql = [f"""BEGIN;
LOCK TABLE {LEDGER} IN ACCESS EXCLUSIVE MODE;
DO $guard$ BEGIN
IF (SELECT array_agg(hash || '|' || created_at ORDER BY created_at,id) FROM {LEDGER})
    IS DISTINCT FROM ARRAY[{prefix}] THEN RAISE EXCEPTION 'ledger changed'; END IF;
END $guard$;"""]
    for digest, stamp, statement in rows[len(current):]:
        # Only the pinned and reviewed SQL can execute. No psql meta-commands.
        require("\\" not in statement)
        sql.extend([statement, f"INSERT INTO {LEDGER} (hash,created_at) VALUES ('{digest}',{stamp});"])
    execute(env, "\n".join([*sql, "COMMIT;"]))
    require(history(env) == expected)
    return len(expected) - len(current)


def main():
    config = source()
    sha = delivery.context(config)
    delivery.verify_ci(config, sha)
    rows = reviewed(sha)
    delivery.context(config)
    env = connection(delivery.infisical_secrets(config)[KEY])
    delivery.context(config)
    count = apply(env, rows, lambda: delivery.context(config))
    print(f"Verified {len(rows)} Waxon migrations, applied {count}.")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Waxon migration check failed. Private provider details suppressed.")
