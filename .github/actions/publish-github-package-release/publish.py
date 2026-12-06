"""Publish the current Actions run's package artifacts at its exact commit."""

import json
import os
import re
import subprocess
from pathlib import Path
from urllib.parse import quote


def api(endpoint):
    return json.loads(subprocess.check_output(['gh', 'api', '--hostname', 'github.com', endpoint], text=True))


def tag_commit(repository, tag):
    ref_name = f'refs/tags/{tag}'
    url = f'repos/{repository}/git/matching-refs/tags/{quote(tag, safe="")}'
    # The matching-refs endpoint returns prefixes as well as exact matches.
    ref = next((entry for entry in api(url) if entry['ref'] == ref_name), None)
    if ref is None:
        return None

    target = ref['object']
    while target['type'] == 'tag':
        target = api(f"repos/{repository}/git/tags/{target['sha']}")['object']
    if target['type'] != 'commit':
        raise SystemExit(f'Release tag {tag} must point to a commit.')
    return target['sha']


def publish(repository, tag, build_commit):
    if not re.fullmatch(r'[0-9a-f]{40}', build_commit):
        raise SystemExit('Expected the full GitHub Actions build commit SHA.')
    subprocess.run(['git', 'check-ref-format', f'refs/tags/{tag}'], check=True)
    artifacts = sorted(item for item in Path('dist').glob('*') if not item.name.startswith('.'))
    if (not artifacts or any(not item.is_file() or item.is_symlink() for item in artifacts)
            or not any(item.suffix == '.whl' for item in artifacts)
            or not any(item.name.endswith('.tar.gz') for item in artifacts)):
        raise SystemExit('Expected regular package files including a wheel and source distribution.')

    current = tag_commit(repository, tag)
    if current is None:
        # A create-only Git reference write cannot move a tag created by another job.
        subprocess.run([
            'gh', 'api', '--hostname', 'github.com', '--method', 'POST',
            f'repos/{repository}/git/refs', '-f', f'ref=refs/tags/{tag}', '-f', f'sha={build_commit}',
        ], check=False, stdout=subprocess.DEVNULL)
        current = tag_commit(repository, tag)
    if current != build_commit:
        raise SystemExit(f'Refusing to publish {tag}. Expected tag target {build_commit}, found {current}.')

    subprocess.run([
        'gh', 'release', 'create', '--repo', f'github.com/{repository}', '--verify-tag',
        '--target', build_commit, '--title', tag, '--generate-notes', '--', tag,
        *(str(path) for path in artifacts),
    ], check=True)

    if tag_commit(repository, tag) != build_commit:
        raise SystemExit(f'The release tag {tag} no longer points to {build_commit}.')
    print(f'Verified release tag {tag} at {build_commit}.')


if __name__ == '__main__':
    publish(os.environ['GITHUB_REPOSITORY'], os.environ['RELEASE_TAG'], os.environ['GITHUB_SHA'])
