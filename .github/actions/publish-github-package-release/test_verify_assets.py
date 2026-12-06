import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import verify_assets


REPO = "example/application"
TAG = "v1.2.3"
BUILD = "a" * 40
OTHER = "b" * 40


class PublishedAssetsTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.directory = Path(scratch.name)
        self.asset = "Application-v1.2.3.dmg"
        self.checksum = self.asset + ".sha256"
        self.disk_image = b"validated DMG fixture"
        self.manifest = f"{hashlib.sha256(self.disk_image).hexdigest()}  {self.asset}\n".encode()
        (self.directory / self.asset).write_bytes(self.disk_image)
        (self.directory / self.checksum).write_bytes(self.manifest)

    def verify(self, *, target=BUILD, draft=False, changed=None):
        def run(command, **kwargs):
            if command[:2] == ["git", "check-ref-format"]:
                self.assertEqual(command[-1], f"refs/tags/{TAG}")
                return
            self.assertEqual(command[:3], ["gh", "release", "download"])
            self.assertEqual(command[-2:], ["--", TAG])
            directory = Path(command[command.index("--dir") + 1])
            (directory / self.asset).write_bytes(b"other disk image" if changed == "asset" else self.disk_image)
            (directory / self.checksum).write_bytes(b"other checksum" if changed == "manifest" else self.manifest)

        with (
            patch.object(verify_assets, "tag_commit", return_value=target),
            patch.object(verify_assets.subprocess, "check_output", return_value=json.dumps({"isDraft": draft})),
            patch.object(verify_assets.subprocess, "run", side_effect=run),
        ):
            verify_assets.verify(REPO, TAG, BUILD, self.asset, self.directory)

    def test_exact_published_asset_passes(self):
        self.verify()

    def test_wrong_tag_and_draft_are_rejected(self):
        with self.assertRaisesRegex(SystemExit, "tag does not point"):
            self.verify(target=OTHER)
        with self.assertRaisesRegex(SystemExit, "Expected a published"):
            self.verify(draft=True)

    def test_changed_published_assets_are_rejected(self):
        for changed in ("asset", "manifest"):
            with self.subTest(changed=changed), self.assertRaisesRegex(SystemExit, "differs from"):
                self.verify(changed=changed)
