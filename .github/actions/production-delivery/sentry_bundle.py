"""Transfer only matching, encrypted JavaScript and source-map pairs."""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

MAX_BYTES = 192 * 1024 * 1024
MAX_FILES = 1024
MANIFEST = "delivery.json"
ASSET = re.compile(r"(?:[A-Za-z0-9_@.-]+/)*[A-Za-z0-9_@.-]+\.(?:[cm]?js)(?:\.map)?")
DEBUG_ID = re.compile(r"^//# debugId=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$", re.M)
SOURCE_MAP_URL = re.compile(rb"^//[#@] sourceMappingURL=([A-Za-z0-9_@.-]+\.map)[ \t\r]*$", re.M)
CSS_MAP = re.compile(r"(?:[A-Za-z0-9_@.-]+/)*[A-Za-z0-9_@.-]+\.css\.map")


class BundleError(Exception):
    pass


def receipt():
    return {
        key: os.environ[key]
        for key in ("GITHUB_REPOSITORY_ID", "GITHUB_SHA", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT")
    }


def artifact_name():
    run = receipt()
    return f"sentry-maps-{run['GITHUB_RUN_ID']}-{run['GITHUB_RUN_ATTEMPT']}.age"


def asset_name(name):
    return ASSET.fullmatch(name) and not {".", ".."}.intersection(name.split("/"))


def verify_pair(script, source_map, *, fill_debug_id=False):
    ids = set(DEBUG_ID.findall(script.read_text()))
    source = json.loads(source_map.read_bytes())
    map_ids = {source[key] for key in ("debugId", "debug_id") if key in source}
    if fill_debug_id and not map_ids and len(ids) == 1 and source.get("version") == 3:
        # Some Vite outputs carry the Debug ID only in the JavaScript. Match
        # the adjacent sidecar without changing the shipped JavaScript bytes.
        source["debug_id"] = source["debugId"] = next(iter(ids))
        source_map.write_text(json.dumps(source, separators=(",", ":"), ensure_ascii=False))
        return
    if source.get("version") != 3 or len(ids) != 1 or ids != map_ids:
        raise BundleError("A JavaScript asset and its source map lack a matching Debug ID.")


def transform_age(command, source, destination, identity=None):
    age = Path(os.environ["RUNNER_TEMP"]) / "sentry-age"
    try:
        subprocess.run(
            [str(age), *command, "--output", str(destination), str(source)],
            env={},
            input=identity.encode() + b"\n" if identity else b"",
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=90,
            check=True,
        )
    except (OSError, subprocess.SubprocessError):
        raise BundleError("Source-map encryption or decryption failed.") from None


def checked_asset(path, root, *, framework=False):
    name = path.relative_to(root).as_posix()
    valid = asset_name(name) or (
        framework and CSS_MAP.fullmatch(name) and not {".", ".."}.intersection(name.split("/"))
    )
    if not valid or not path.is_file() or path.resolve() != root / name:
        raise BundleError("The Vercel output contains an unexpected source-map pair.")


def referenced_pairs(root, scripts, maps):
    pairs = []
    claimed_maps = set()
    for script in sorted(scripts):
        if not asset_name(script.relative_to(root).as_posix()):
            continue
        checked_asset(script, root)
        with script.open("rb") as source:
            source.seek(max(0, script.stat().st_size - 8192))
            references = SOURCE_MAP_URL.findall(source.read(8192))
        if references:
            source_map = script.with_name(references[-1].decode("ascii"))
        else:
            source_map = script.with_suffix(script.suffix + ".map")
        if source_map not in maps:
            continue
        if source_map in claimed_maps:
            raise BundleError("Multiple JavaScript assets refer to one source map.")
        claimed_maps.add(source_map)
        pairs.append((script, source_map))
    return pairs


def pack(static, deployment, scratch, *, prepared=False, framework=False):
    if not static.is_dir() or static.is_symlink() or (prepared and framework):
        raise BundleError("Missing or incompatible Vercel source-map output.")
    static = static.resolve()
    deployment = deployment.resolve()
    output_maps = set(static.rglob("*.map"))
    if framework:
        for source_map in output_maps:
            checked_asset(source_map, static, framework=True)
        scripts = {
            path for path in static.rglob("*") if path.suffix in {".js", ".mjs", ".cjs"}
        }
        pairs = referenced_pairs(static, scripts, {m for m in output_maps if not m.name.endswith(".css.map")})
    else:
        pairs = [(source_map.with_suffix(""), source_map) for source_map in sorted(output_maps)]
    if not pairs:
        raise BundleError("The Vercel build produced no matching source-map pairs.")
    size = 0
    for script, source_map in pairs:
        for path in (script, source_map):
            checked_asset(path, static)
            size += path.stat().st_size
        if size > MAX_BYTES or len(pairs) > MAX_FILES // 2:
            raise BundleError("Source-map build output exceeds the handoff limit.")
        verify_pair(script, source_map, fill_debug_id=True)
    # The framework can emit CSS maps and maps for discarded chunks. Do not
    # transfer those maps and do not leave them in the staged deployment.
    allowed_maps = set() if prepared else output_maps
    if set(deployment.rglob("*.map")) != allowed_maps:
        raise BundleError("The Vercel output has source maps outside the supported bundle.")
    with tempfile.TemporaryDirectory() as work:
        archive = Path(work) / "maps.zip"
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
            bundle.writestr(MANIFEST, json.dumps(receipt()))
            for pair in pairs:
                for path in pair:
                    bundle.write(path, path.relative_to(static).as_posix())
        recipient = Path(__file__).with_name("sentry_handoff_recipient.txt").read_text().strip()
        transform_age(["--encrypt", "--recipient", recipient], archive, scratch / artifact_name())
    for source_map in output_maps:
        source_map.unlink()
    print(f"Sealed {len(pairs)} source-map pairs and removed maps from the deployment output.")


def unpack(scratch, assets, identity):
    assets = assets.resolve()
    encrypted = scratch / artifact_name()
    if not encrypted.is_file() or encrypted.is_symlink() or encrypted.stat().st_size > MAX_BYTES * 1.05:
        raise BundleError("The encrypted source-map artifact is missing or oversized.")
    archive = assets.parent / "maps.zip"
    transform_age(["--decrypt", "--identity", "-"], encrypted, archive, identity)
    with zipfile.ZipFile(archive) as bundle:
        items = bundle.infolist()
        names = {item.filename for item in items}
        if (
            len(items) != len(names)
            or not 3 <= len(items) <= MAX_FILES + 1
            or sum(item.file_size for item in items) > MAX_BYTES + 4096
            or MANIFEST not in names
            or bundle.getinfo(MANIFEST).file_size > 4096
            or json.loads(bundle.read(MANIFEST)) != receipt()
        ):
            raise BundleError("The source-map bundle does not match this repository, commit and run attempt.")
        files = names - {MANIFEST}
        scripts = {name for name in files if not name.endswith(".map")}
        if not all(asset_name(name) for name in files):
            raise BundleError("The source-map bundle contains unexpected paths.")
        for name in sorted(files):
            path = assets / name
            path.parent.mkdir(parents=True, exist_ok=True)
            with bundle.open(name) as source, path.open("xb") as target:
                shutil.copyfileobj(source, target)
    pairs = referenced_pairs(assets, {assets / name for name in scripts}, {assets / name for name in files - scripts})
    if len(pairs) != len(scripts) or len(pairs) * 2 != len(files):
        raise BundleError("The source-map bundle contains incomplete pairs.")
    for script, source_map in pairs:
        verify_pair(script, source_map)
    return len(pairs)


if __name__ == "__main__":
    try:
        root = Path(sys.argv[1]).resolve(strict=True)
        scratch = Path(os.environ["RUNNER_TEMP"])
        prepared = os.environ.get("PREPARED_BROWSER_MAPS") == "true"
        source = scratch / "sentry-browser-assets" if prepared else root / "static"
        framework = os.environ.get("FRAMEWORK_BROWSER_MAPS") == "true"
        pack(source, root, scratch, prepared=prepared, framework=framework)
    except BundleError as error:
        raise SystemExit(str(error)) from None
    except Exception:
        raise SystemExit("Cannot prepare the source-map bundle; private details suppressed.") from None
