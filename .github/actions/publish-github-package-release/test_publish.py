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
            self.assertEqual(command, [
                'gh', 'release', 'create', '--repo', f'github.com/{REPO}', '--verify-tag',
                '--target', BUILD, '--title', TAG, '--generate-notes', '--', TAG,
                'dist/package-1.2.3-py3-none-any.whl', 'dist/package-1.2.3.tar.gz',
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

    def test_missing_artifact_fails_before_tag_creation(self):
        Path('dist/package-1.2.3.tar.gz').unlink()
        with self.assertRaisesRegex(SystemExit, 'Expected regular package files'):
            publish.publish(REPO, TAG, BUILD)
        self.assertEqual(self.mutations, [])


if __name__ == '__main__':
    unittest.main()
