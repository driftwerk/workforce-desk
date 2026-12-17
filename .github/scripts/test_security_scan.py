#!/usr/bin/env python3
"""security_scan.py's xeol, run with xeol stood in for: what it is asked and what it finds."""

import datetime
import json
import os
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import security_scan  # noqa: E402

XEOL = """#!/usr/bin/env bash
printf '%s\\n' "$@" > "$ARGS"
[ -n "$REPORT" ] || exit 1
printf '%s' "$REPORT"
"""


def match(product, eol, version=""):
    return {"Cycle": {"ProductName": product, "ReleaseCycle": "1", "Eol": eol}, "artifact": {"version": version}}


class Xeol(unittest.TestCase):
    def xeol(self, report, *args):
        with tempfile.TemporaryDirectory() as d:
            d = pathlib.Path(d)
            (d / "xeol").write_text(XEOL)
            (d / "xeol").chmod(0o755)
            env = {
                "PATH": f"{d}{os.pathsep}{os.environ['PATH']}",
                "ARGS": str(d / "args"),
                "REPORT": "" if report is None else json.dumps(report),
            }
            with mock.patch.dict(os.environ, env):
                try:
                    return security_scan.xeol(*args)
                finally:
                    self.args = (d / "args").read_text().splitlines()

    def test_a_tree_is_scanned_where_it_is(self):
        self.xeol({"matches": []}, "dir:/work/desk")
        self.assertEqual(self.args, ["-q", "-l", "3m", "-o", "json", "dir:/work/desk"])

    def test_an_image_is_scanned_with_its_flags_before_it(self):
        self.xeol({"matches": []}, "img:1", "--platform", "linux/amd64")
        self.assertEqual(self.args, ["--platform", "linux/amd64", "-q", "-l", "3m", "-o", "json", "img:1"])

    def test_what_is_past_its_end_of_life_is_told_from_what_is_not_yet(self):
        later = (datetime.date.today() + datetime.timedelta(days=30)).isoformat()
        found = self.xeol({"matches": [match("Node.js", "2020-01-01", "12.0.0"), match("Python", later)]}, "dir:/x")
        self.assertEqual(found, [
            {"product": "Node.js", "version": "12.0.0", "eol": "2020-01-01", "past": True},
            {"product": "Python", "version": "1", "eol": later, "past": False},
        ])

    def test_no_report_is_an_error(self):
        with self.assertRaises(RuntimeError):
            self.xeol(None, "dir:/x")


if __name__ == "__main__":
    unittest.main()
