#!/usr/bin/env python3
"""Which run hub-bin.sh fetch takes the prebuilt hub from, and what it asks of its provenance."""

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "hub-bin.sh"
SHA = "a" * 40
TARGET = "x86_64-unknown-linux-gnu"
PROGRAM = b"hub"

# GitHub, made up: `api` answers with $FAKE/runs.json through the caller's --jq, `run
# download` writes a build of SHA, and `attestation verify` passes unless told otherwise.
GH = f"""#!{sys.executable}
import hashlib, os, subprocess, sys
fake, args = os.environ["FAKE"], sys.argv[1:]
with open(fake + "/calls", "a") as f:
    f.write(" ".join(args) + "\\n")
if args[0] == "api":
    sys.exit(subprocess.run(["jq", "-r", args[args.index("--jq") + 1], fake + "/runs.json"]).returncode)
if args[:2] == ["run", "download"]:
    out = args[args.index("--dir") + 1]
    with open(out + "/workforce", "wb") as f:
        f.write({PROGRAM!r})
    with open(out + "/manifest", "w") as f:
        f.write("hub {SHA}\\nsha256 " + hashlib.sha256({PROGRAM!r}).hexdigest() + "\\n")
    sys.exit(0)
if args[:2] == ["attestation", "verify"]:
    sys.exit(int(os.environ.get("ATTESTATION_EXIT", "0")))
sys.exit(2)
"""


def run(id_, event="push", branch="main", status="completed", conclusion="success", hour=10):
    return {"id": id_, "event": event, "head_branch": branch, "status": status,
            "conclusion": conclusion, "created_at": f"2026-12-21T{hour:02}:00:00Z"}


class Fetch(unittest.TestCase):
    def fetch(self, *runs, **env):
        with tempfile.TemporaryDirectory() as tmp:
            gh = Path(tmp, "gh")
            gh.write_text(GH)
            gh.chmod(0o755)
            Path(tmp, "runs.json").write_text(json.dumps({"workflow_runs": list(runs)}))
            done = subprocess.run(
                ["bash", str(SCRIPT), "fetch", TARGET, SHA, str(Path(tmp, "out"))],
                env={**os.environ, "PATH": f"{tmp}{os.pathsep}{os.environ['PATH']}", "FAKE": tmp,
                     "HUB_BIN_REPO": "owner/hub", "HUB_BIN_WAIT_MINUTES": "0", **env},
                capture_output=True, text=True, timeout=60)
            calls = Path(tmp, "calls").read_text().splitlines()
        return done, calls

    def taken(self, *runs):
        done, calls = self.fetch(*runs)
        self.assertEqual(done.returncode, 0, done.stderr)
        return [c.split()[2] for c in calls if c.startswith("run download ")]

    def refused(self, *runs):
        done, calls = self.fetch(*runs)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("no desk-bins.yml run from a push to main", done.stderr)
        self.assertFalse([c for c in calls if c.startswith("run download ")])

    def test_a_push_to_main_is_taken(self):
        self.assertEqual(self.taken(run(1)), ["1"])

    def test_a_run_started_by_hand_is_refused(self):
        self.refused(run(1, event="workflow_dispatch"))

    def test_a_push_to_another_branch_is_refused(self):
        self.refused(run(1, branch="other"))

    def test_an_older_push_is_taken_over_newer_runs_of_other_kinds(self):
        runs = [run(1, hour=9), run(2, event="workflow_dispatch", hour=10), run(3, branch="other", hour=11)]
        self.assertEqual(self.taken(*runs), ["1"])

    def test_the_newest_push_to_main_is_taken(self):
        self.assertEqual(self.taken(run(2, hour=11), run(1, hour=9)), ["2"])

    def test_the_provenance_must_be_from_main(self):
        done, calls = self.fetch(run(1))
        self.assertEqual(done.returncode, 0, done.stderr)
        verify = next(c for c in calls if c.startswith("attestation verify "))
        self.assertIn("--signer-workflow owner/hub/.github/workflows/desk-bins.yml", verify)
        self.assertIn("--source-ref refs/heads/main", verify)

    def test_provenance_that_does_not_verify_is_refused(self):
        done, _ = self.fetch(run(1), ATTESTATION_EXIT="1")
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("has no provenance", done.stderr)


if __name__ == "__main__":
    unittest.main()
