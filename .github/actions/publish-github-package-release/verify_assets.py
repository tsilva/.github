"""Verify the tag and downloadable DMG against the exact release candidate."""

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

from publish import tag_commit


def sha256(path):
    if path.is_symlink() or not path.is_file():
        raise SystemExit(f"Expected a regular release asset: {path.name}")
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify(repository, tag, build_commit, asset, candidate_directory):
    if not re.fullmatch(r"[0-9a-f]{40}", build_commit):
        raise SystemExit("Expected the full GitHub Actions build commit SHA.")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*\.dmg", asset):
        raise SystemExit("Expected a DMG filename.")
    subprocess.run(["git", "check-ref-format", f"refs/tags/{tag}"], check=True)
    if tag_commit(repository, tag) != build_commit:
        raise SystemExit("The published tag does not point to the validated build commit.")

    release = json.loads(subprocess.check_output(
        ["gh", "release", "view", "--repo", f"github.com/{repository}", "--json", "isDraft", "--", tag],
        text=True,
    ))
    if release.get("isDraft") is not False:
        raise SystemExit("Expected a published GitHub release.")

    checksum = asset + ".sha256"
    candidate = Path(candidate_directory)
    digest = sha256(candidate / asset)
    manifest = f"{digest}  {asset}\n".encode()
    candidate_manifest = candidate / checksum
    if (
        candidate_manifest.is_symlink()
        or not candidate_manifest.is_file()
        or candidate_manifest.read_bytes() != manifest
    ):
        raise SystemExit("The candidate checksum does not match the candidate DMG.")

    with tempfile.TemporaryDirectory(prefix="verified-github-release-") as directory:
        subprocess.run(
            [
                "gh", "release", "download", "--repo", f"github.com/{repository}",
                "--dir", directory, "--pattern", asset, "--pattern", checksum, "--", tag,
            ],
            check=True,
        )
        downloaded = Path(directory)
        published_manifest = downloaded / checksum
        if (
            published_manifest.is_symlink()
            or not published_manifest.is_file()
            or published_manifest.read_bytes() != manifest
            or sha256(downloaded / asset) != digest
        ):
            raise SystemExit("The published DMG or checksum differs from the validated candidate.")
    print(f"Verified published {asset} and its checksum for {tag} at {build_commit}.")


if __name__ == "__main__":
    verify(
        os.environ["GITHUB_REPOSITORY"],
        os.environ["RELEASE_TAG"],
        os.environ["BUILD_COMMIT"],
        os.environ["RELEASE_ASSET"],
        os.environ["CANDIDATE_DIRECTORY"],
    )
