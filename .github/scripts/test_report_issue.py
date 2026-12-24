#!/usr/bin/env python3
"""report-issue.sh, run with gh and curl stood in for: which issue it opens, comments on or closes."""

import json
import os
import pathlib
import subprocess
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parent / "report-issue.sh"

GH = """#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$CALLS"
case "$1 $2" in
  "issue list") printf '%s' "$EXISTING" ;;
  "issue view") printf '%s\n' "$SAID" ;;
  "issue create"|"issue comment") shift 2; while [ $# -gt 0 ]; do [ "$1" = --body-file ] && cat "$2" >> "$BODIES"; shift; done ;;
esac
"""

CURL = """#!/usr/bin/env bash
[ -n "$FED" ] || exit 22
printf '%s' "$FED"
"""


class Report(unittest.TestCase):
    def report(self, existing="", fed="", said="", **env):
        with tempfile.TemporaryDirectory() as d:
            d = pathlib.Path(d)
            for name, body in (("gh", GH), ("curl", CURL)):
                (d / name).write_text(body)
                (d / name).chmod(0o755)
            base = {
                "PATH": f"{d}:{os.environ['PATH']}", "CALLS": str(d / "calls"), "BODIES": str(d / "bodies"),
                "EXISTING": existing, "FED": fed, "SAID": said,
                "GITHUB_SERVER_URL": "https://github.com", "GITHUB_REPOSITORY": "o/r", "GITHUB_RUN_ID": "7",
                "LABEL": "stable", "TITLE": "Weekly stable release needs attention",
                "ABOUT": "The weekly stable release (weekly-stable.yml)", "NAME": "Stable",
                "FEED": "https://feed", "PLAN": "success", "BUILD": "success", "VERSION": "0.2.12",
                "ATTENTION": "", "AGAIN": "false", "WAITING": "",
            }
            subprocess.run([str(SCRIPT)], env={**base, **env}, check=True, capture_output=True, text=True)
            calls, bodies = (d / "calls", d / "bodies")
            return (calls.read_text().splitlines() if calls.exists() else [],
                    bodies.read_text() if bodies.exists() else "")

    def test_a_good_run_closes_the_open_issue(self):
        calls, _ = self.report(existing="12")
        self.assertIn("issue close 12 --comment The next run went well: https://github.com/o/r/actions/runs/7", calls)
        calls, _ = self.report()
        self.assertFalse([c for c in calls if c.startswith(("issue close", "issue create"))])

    def test_a_failed_build_opens_one_saying_it_wasnt_published(self):
        calls, body = self.report(BUILD="failure")
        self.assertTrue(calls[-1].startswith("issue create --title Weekly stable release needs attention --label stable "))
        self.assertIn("Stable 0.2.12 didn't finish (planning success, build failure) and wasn't published.", body)
        self.assertIn("Run: https://github.com/o/r/actions/runs/7", body)

    def test_a_failure_after_publishing_says_for_which_platforms(self):
        fed = json.dumps({"version": "0.2.12", "platforms": {"darwin-aarch64": {}, "linux-x86_64": {}}})
        calls, body = self.report(existing="12", fed=fed, BUILD="cancelled", ATTENTION="Look.")
        self.assertTrue(calls[-1].startswith("issue comment 12 --body-file"))
        self.assertIn("Stable 0.2.12 was published (for darwin-aarch64, linux-x86_64), but a job or a check after it failed: see the run. Look.", body)

    def test_a_build_that_is_ready_but_waits_for_ci_says_so(self):
        waits = ("it waits for Desk's CI at cccccccc, still queued: https://ci/9. "
                 "Rerun this run's failed jobs, and it is published once that CI passed.")
        calls, body = self.report(BUILD="failure", NAME="Nightly", VERSION="0.2.12-nightly.20261224.7", WAITING=waits,
                                  ATTENTION="Look.")
        self.assertTrue(calls[-1].startswith("issue create"))
        said = f"Nightly 0.2.12-nightly.20261224.7 is built and signed but not published yet: {waits} Look."
        self.assertTrue(body.startswith(said))

    def test_a_failed_plan_has_no_version(self):
        _, body = self.report(PLAN="failure", BUILD="skipped", VERSION="")
        self.assertIn("Stable planning didn't finish (planning failure, build skipped)", body)

    def test_a_failed_run_with_no_feed_says_it_failed(self):
        calls, body = self.report(PLAN="failure", BUILD="", VERSION="", FEED="", NAME="Hub follow", ATTENTION="Look.")
        self.assertTrue(calls[-1].startswith("issue create"))
        self.assertTrue(body.startswith("Hub follow failed: see the run. Look."))

    def test_once_says_a_failure_the_issue_already_says_last_only_once(self):
        hub = dict(PLAN="failure", BUILD="", VERSION="", FEED="", NAME="Hub follow", ATTENTION="Bad credentials.")
        said = "Hub follow failed: see the run. Bad credentials."
        calls, _ = self.report(existing="12", said=said, ONCE="true", **hub)
        self.assertFalse([c for c in calls if c.startswith("issue comment")])
        calls, body = self.report(existing="12", said="Hub follow failed: see the run. Other.", ONCE="true", **hub)
        self.assertTrue(calls[-1].startswith("issue comment 12"))
        self.assertTrue(body.startswith(said))
        calls, _ = self.report(existing="12", said=said, **hub)
        self.assertTrue(calls[-1].startswith("issue comment 12"))

    def test_attention_opens_one_with_what_to_look_at(self):
        _, body = self.report(BUILD="skipped", VERSION="", ATTENTION="No stable release this week: CI red.")
        self.assertTrue(body.startswith("No stable release this week: CI red."))

    def test_a_later_try_leaves_the_issue_as_it_is(self):
        calls, _ = self.report(existing="12", AGAIN="true", PLAN="failure")
        self.assertEqual(calls, [])

    def test_the_label_is_made_with_its_description(self):
        calls, _ = self.report()
        self.assertIn("label create stable --color FBCA04 --description The weekly stable release (weekly-stable.yml) --force", calls)


if __name__ == "__main__":
    unittest.main()
