import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import publish


REPO = 'example/package'
TAG = 'v1.2.3'
BUILD = 'a' * 40
OTHER = 'b' * 40
TAG_OBJECT = 'c' * 40


class PackageReleaseTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(scratch.name)
        Path('dist').mkdir()
        Path('dist/package-1.2.3-py3-none-any.whl').write_bytes(b'wheel fixture')
        Path('dist/package-1.2.3.tar.gz').write_bytes(b'source fixture')
        Path('dist/.gitignore').write_text('*\n')
        self.ref = None
        self.competing_target = None
        self.fail_upload = False
        self.mutations = []
        self.asset_directory = 'dist'
        self.notes_file = ''
        self.release_title = TAG
        patch_api = patch.object(publish, 'api', side_effect=self.api)
        patch_run = patch.object(publish.subprocess, 'run', side_effect=self.command)
        patch_api.start()
        patch_run.start()
        self.addCleanup(patch_api.stop)
        self.addCleanup(patch_run.stop)

    def api(self, endpoint):
        if endpoint == f'repos/{REPO}/git/tags/{TAG_OBJECT}':
            return {'object': {'type': 'commit', 'sha': BUILD}}
        self.assertEqual(endpoint, f'repos/{REPO}/git/matching-refs/tags/{TAG}')
        prefix_match = {'ref': f'refs/tags/{TAG}4', 'object': {'type': 'commit', 'sha': OTHER}}
        return [prefix_match] if self.ref is None else [prefix_match, self.ref]

    @staticmethod
    def reference(sha, object_type='commit'):
        return {'ref': f'refs/tags/{TAG}', 'object': {'type': object_type, 'sha': sha}}

    def command(self, command, **kwargs):
        if command[:2] == ['git', 'check-ref-format']:
            self.assertEqual(command[2], f'refs/tags/{TAG}')
        elif command[:2] == ['gh', 'api']:
            self.assertEqual(command[4:], ['--method', 'POST', f'repos/{REPO}/git/refs',
                                           '-f', f'ref=refs/tags/{TAG}', '-f', f'sha={BUILD}'])
            self.mutations.append('create tag')
            self.ref = self.reference(self.competing_target or BUILD)
            if self.competing_target:
                return subprocess.CompletedProcess(command, 1)
        else:
            notes_args = ['--notes-file', self.notes_file] if self.notes_file else ['--generate-notes']
            self.assertEqual(command, [
                'gh', 'release', 'create', '--repo', f'github.com/{REPO}', '--verify-tag',
                '--target', BUILD, '--title', self.release_title, *notes_args, '--', TAG,
                f'{self.asset_directory}/package-1.2.3-py3-none-any.whl',
                f'{self.asset_directory}/package-1.2.3.tar.gz',
            ])
            self.mutations.append('publish release')
            if self.fail_upload:
                raise subprocess.CalledProcessError(1, command)
        return subprocess.CompletedProcess(command, 0)

    def test_creates_tag_at_build_commit_before_publishing(self):
        publish.publish(REPO, TAG, BUILD)
        self.assertEqual(self.ref['object']['sha'], BUILD)
        self.assertEqual(self.mutations, ['create tag', 'publish release'])

    def test_reuses_an_annotated_tag_for_the_build_commit(self):
        self.ref = self.reference(TAG_OBJECT, 'tag')
        publish.publish(REPO, TAG, BUILD)
        self.assertEqual(self.mutations, ['publish release'])

    def test_rejects_an_existing_tag_for_another_commit(self):
        self.ref = self.reference(OTHER)
        with self.assertRaisesRegex(SystemExit, 'Refusing to publish'):
            publish.publish(REPO, TAG, BUILD)
        self.assertEqual(self.mutations, [])

    def test_rejects_a_concurrent_tag_for_another_commit(self):
        self.competing_target = OTHER
        with self.assertRaisesRegex(SystemExit, 'Refusing to publish'):
            publish.publish(REPO, TAG, BUILD)
        self.assertEqual(self.mutations, ['create tag'])

    def test_accepts_a_concurrent_tag_for_the_build_commit(self):
        self.competing_target = BUILD
        publish.publish(REPO, TAG, BUILD)
        self.assertEqual(self.mutations, ['create tag', 'publish release'])

    def test_rerun_after_failed_upload_reuses_the_created_tag(self):
        self.fail_upload = True
        with self.assertRaises(subprocess.CalledProcessError):
            publish.publish(REPO, TAG, BUILD)
        self.fail_upload = False
        publish.publish(REPO, TAG, BUILD)
        self.assertEqual(self.mutations, ['create tag', 'publish release', 'publish release'])

    def test_prepared_assets_and_notes_preserve_an_existing_tag(self):
        self.ref = self.reference(TAG_OBJECT, 'tag')
        self.asset_directory = 'release-assets'
        self.notes_file = 'notes.md'
        Path('dist').rename(self.asset_directory)
        Path(self.notes_file).write_text('Reviewed notes')
        publish.publish(REPO, TAG, BUILD, asset_directory=self.asset_directory,
                        notes_file=self.notes_file, require_existing_tag=True)
        self.assertEqual(self.mutations, ['publish release'])

    def test_uses_the_caller_supplied_release_title(self):
        self.ref = self.reference(BUILD)
        self.release_title = 'Reviewed package release'
        Path('title.txt').write_text(self.release_title + '\n')
        publish.publish(REPO, TAG, BUILD, release_title_file='title.txt', require_existing_tag=True)
        self.assertEqual(self.mutations, ['publish release'])

    def test_empty_title_fails_before_tag_creation(self):
        Path('title.txt').write_text('\n')
        with self.assertRaisesRegex(SystemExit, 'nonempty release title'):
            publish.publish(REPO, TAG, BUILD, release_title_file='title.txt')
        self.assertEqual(self.mutations, [])

    def test_existing_tag_policy_rejects_missing_tag_without_writes(self):
        with self.assertRaisesRegex(SystemExit, 'must already exist'):
            publish.publish(REPO, TAG, BUILD, require_existing_tag=True)
        self.assertEqual(self.mutations, [])

    def test_missing_notes_fail_before_tag_creation(self):
        with self.assertRaisesRegex(SystemExit, 'nonempty regular file'):
            publish.publish(REPO, TAG, BUILD, notes_file='missing.md')
        self.assertEqual(self.mutations, [])

    def test_check_only_validates_without_creating_a_tag(self):
        publish.publish(REPO, TAG, BUILD, check_only=True)
        self.assertEqual(self.mutations, [])

    def test_check_only_rejects_a_tag_for_another_commit(self):
        self.ref = self.reference(OTHER)
        with self.assertRaisesRegex(SystemExit, 'Expected tag target'):
            publish.publish(REPO, TAG, BUILD, check_only=True)
        self.assertEqual(self.mutations, [])

    def test_check_only_accepts_a_wheel_and_parity_evidence_without_sdist(self):
        Path('dist/package-1.2.3.tar.gz').unlink()
        Path('dist/parity-exact.json').write_text('{}')
        self.ref = self.reference(BUILD)
        publish.publish(REPO, TAG, BUILD, require_sdist=False, require_existing_tag=True, check_only=True)
        self.assertEqual(self.mutations, [])

    def test_wheel_is_required_even_without_an_sdist(self):
        Path('dist/package-1.2.3-py3-none-any.whl').unlink()
        with self.assertRaisesRegex(SystemExit, 'including a wheel'):
            publish.publish(REPO, TAG, BUILD, require_sdist=False, check_only=True)
        self.assertEqual(self.mutations, [])

    def test_missing_artifact_fails_before_tag_creation(self):
        Path('dist/package-1.2.3.tar.gz').unlink()
        with self.assertRaisesRegex(SystemExit, 'Expected regular package files'):
            publish.publish(REPO, TAG, BUILD)
        self.assertEqual(self.mutations, [])


if __name__ == '__main__':
    unittest.main()
