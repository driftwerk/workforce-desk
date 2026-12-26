"""Tests mobile/scripts/ios-speech.sh on an archive of its own, without the
network: `curl` is a script that copies it."""

import hashlib
import os
import re
import stat
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "mobile/scripts/ios-speech.sh"
CURL = """#!/bin/bash
echo fetched >> "$FETCHES"
while [ $# -gt 0 ]; do [ "$1" = -o ] && cp "$SERVED" "$2"; shift; done
"""


class IosSpeech(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.served = self.root / "served.zip"
        with zipfile.ZipFile(self.served, "w") as archive:
            archive.writestr(
                "SherpaOnnxC.xcframework/ios-arm64/SherpaOnnxC.framework/SherpaOnnxC", "it"
            )
        self.mobile = self.root / "mobile"
        for made in ("scripts", "src-tauri", "bin"):
            (self.mobile / made).mkdir(parents=True)
        (self.mobile / "src-tauri/PrivacyInfo.xcprivacy").write_text("private")
        script = SCRIPT.read_text()
        self.version = re.search(r"^pinned=(.+)$", script, re.M)[1]
        script = self.pin(script, "size", str(self.served.stat().st_size))
        script = self.pin(script, "sha256", hashlib.sha256(self.served.read_bytes()).hexdigest())
        self.script = self.mobile / "scripts/ios-speech.sh"
        self.executable(self.script, script)
        self.executable(self.mobile / "bin/curl", CURL)
        self.lock(self.version)
        self.prebuilt = self.mobile / "target/sherpa-onnx-prebuilt"

    def pin(self, script, name, value):
        script, times = re.subn(rf"^{name}=.+$", f"{name}={value}", script, flags=re.M)
        self.assertEqual(times, 1)
        return script

    def executable(self, path, text):
        path.write_text(text)
        path.chmod(path.stat().st_mode | stat.S_IXUSR)

    def lock(self, version):
        (self.mobile / "Cargo.lock").write_text(
            f'[[package]]\nname = "sherpa-onnx-sys"\nversion = "{version}"\n'
        )

    def run_it(self):
        """Whether it worked, and whether it fetched."""
        fetches = self.root / "fetches"
        fetches.unlink(missing_ok=True)
        env = {k: v for k, v in os.environ.items() if k != "CARGO_TARGET_DIR"}
        env |= {
            "PATH": f"{self.mobile / 'bin'}:{os.environ['PATH']}",
            "SERVED": str(self.served),
            "FETCHES": str(fetches),
        }
        done = subprocess.run([str(self.script)], env=env, capture_output=True, text=True)
        return done.returncode == 0, fetches.exists()

    def archive(self):
        (archive,) = self.prebuilt.iterdir()
        return archive

    def test_it_is_fetched_once(self):
        self.assertEqual(self.run_it(), (True, True))
        framework = self.mobile / "src-tauri/SherpaOnnxC.xcframework/ios-arm64/SherpaOnnxC.framework"
        self.assertEqual((framework / "PrivacyInfo.xcprivacy").read_text(), "private")
        self.assertEqual(self.run_it(), (True, False))

    def test_another_archive_in_its_place_is_not_kept(self):
        self.run_it()
        self.archive().write_text("something else")
        self.assertEqual(self.run_it(), (True, True))
        self.assertEqual(self.archive().read_bytes(), self.served.read_bytes())

    def test_one_that_is_not_as_pinned_is_refused(self):
        size = self.served.stat().st_size
        for other in (b"short", b"x" * size):
            self.served.write_bytes(other)
            self.assertEqual(self.run_it(), (False, True))
            self.assertFalse(self.prebuilt.exists())

    def test_another_version_than_the_locked_is_refused(self):
        self.lock("0.0.1")
        self.assertEqual(self.run_it(), (False, False))

    def test_a_cached_build_without_the_library_goes(self):
        build = self.mobile / "target/aarch64-apple-ios/debug/build"
        for name in ("sherpa-onnx-sys", "sherpa-onnx-sys-0a1b", "desk-voice"):
            (build / name / "out").mkdir(parents=True)
        self.run_it()
        self.assertEqual([left.name for left in build.iterdir()], ["desk-voice"])


if __name__ == "__main__":
    unittest.main()
