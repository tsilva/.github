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


def publish(repository, tag, build_commit, *, asset_directory='dist', notes_file='', release_title_file='',
            require_existing_tag=False, require_sdist=True, check_only=False):
    if not re.fullmatch(r'[0-9a-f]{40}', build_commit):
        raise SystemExit('Expected the full GitHub Actions build commit SHA.')
    subprocess.run(['git', 'check-ref-format', f'refs/tags/{tag}'], check=True)
    directory = Path(asset_directory)
    if directory.is_symlink() or not directory.is_dir():
        raise SystemExit('Expected an artifact directory.')
    artifacts = sorted(item for item in directory.glob('*') if not item.name.startswith('.'))
    if (not artifacts or any(not item.is_file() or item.is_symlink() for item in artifacts)
            or not any(item.suffix == '.whl' for item in artifacts)
            or (require_sdist and not any(item.name.endswith('.tar.gz') for item in artifacts))):
        expected = 'a wheel and source distribution' if require_sdist else 'a wheel'
        raise SystemExit(f'Expected regular package files including {expected}.')

    notes = Path(notes_file) if notes_file else None
    if notes and (notes.is_symlink() or not notes.is_file() or not notes.stat().st_size):
        raise SystemExit('Expected a nonempty regular file for the release notes.')

    title = tag
    if release_title_file:
        title_path = Path(release_title_file)
        if title_path.is_symlink() or not title_path.is_file():
            raise SystemExit('Expected a regular file for the release title.')
        title = title_path.read_text(encoding='utf-8').rstrip('\n')
        if not title.strip():
            raise SystemExit('Expected a nonempty release title.')

    current = tag_commit(repository, tag)
    if require_existing_tag and current is None:
        raise SystemExit(f'Release tag {tag} must already exist at {build_commit}.')
    if current is not None and current != build_commit:
        raise SystemExit(f'Refusing to publish {tag}. Expected tag target {build_commit}, found {current}.')
    if check_only:
        print(f'Validated release inputs for {tag} at {build_commit}. No GitHub writes performed.')
        return

    if current is None:
        # A create-only Git reference write cannot move a tag created by another job.
        subprocess.run([
            'gh', 'api', '--hostname', 'github.com', '--method', 'POST',
            f'repos/{repository}/git/refs', '-f', f'ref=refs/tags/{tag}', '-f', f'sha={build_commit}',
        ], check=False, stdout=subprocess.DEVNULL)
        current = tag_commit(repository, tag)
    if current != build_commit:
        raise SystemExit(f'Refusing to publish {tag}. Expected tag target {build_commit}, found {current}.')

    notes_arguments = ['--notes-file', str(notes)] if notes else ['--generate-notes']
    subprocess.run([
        'gh', 'release', 'create', '--repo', f'github.com/{repository}', '--verify-tag',
        '--target', build_commit, '--title', title, *notes_arguments, '--', tag,
        *(str(path) for path in artifacts),
    ], check=True)

    if tag_commit(repository, tag) != build_commit:
        raise SystemExit(f'The release tag {tag} no longer points to {build_commit}.')
    print(f'Verified release tag {tag} at {build_commit}.')


if __name__ == '__main__':
    publish(
        os.environ['GITHUB_REPOSITORY'], os.environ['RELEASE_TAG'], os.environ['GITHUB_SHA'],
        asset_directory=os.environ.get('ASSET_DIRECTORY') or 'dist',
        notes_file=os.environ.get('NOTES_FILE', ''),
        release_title_file=os.environ.get('RELEASE_TITLE_FILE', ''),
        require_existing_tag=os.environ.get('REQUIRE_EXISTING_TAG') == 'true',
        require_sdist=os.environ.get('REQUIRE_SDIST') != 'false',
        check_only=os.environ.get('CHECK_ONLY') == 'true',
    )
