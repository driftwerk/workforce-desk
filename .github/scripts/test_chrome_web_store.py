#!/usr/bin/env python3
"""chrome_web_store.py's decisions: the secrets, the item, the version, the upload."""

import io
import os
import pathlib
import sys
import tempfile
import unittest
import zipfile
from contextlib import redirect_stdout
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import chrome_web_store as cws  # noqa: E402


def revision(state, *versions):
    return {"state": state, "distributionChannels": [{"deployPercentage": 100, "crxVersion": v} for v in versions]}


class Secrets(unittest.TestCase):
    def test_both_are_needed(self):
        self.assertEqual(cws.missing({}), ["CWS_PUBLISHER_ID", "CWS_SERVICE_ACCOUNT_KEY"])
        self.assertEqual(cws.missing({"CWS_PUBLISHER_ID": "p", "CWS_SERVICE_ACCOUNT_KEY": " "}), ["CWS_SERVICE_ACCOUNT_KEY"])
        self.assertEqual(cws.missing({"CWS_PUBLISHER_ID": "p", "CWS_SERVICE_ACCOUNT_KEY": "{}"}), [])

    def test_without_them_it_skips_with_a_notice_and_builds_nothing(self):
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"CWS_PUBLISHER_ID": "p"}, clear=True), mock.patch.object(
            cws, "publish"
        ) as publish, redirect_stdout(out):
            self.assertEqual(cws.main(), 0)
        publish.assert_not_called()
        self.assertIn("::notice::Chrome Web Store: skipped, CWS_SERVICE_ACCOUNT_KEY not set", out.getvalue())

    def test_a_store_error_is_reported_without_the_key(self):
        out = io.StringIO()
        env = {"CWS_PUBLISHER_ID": "p", "CWS_SERVICE_ACCOUNT_KEY": '{"private_key": "SECRET"}'}
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(
            cws, "publish", side_effect=RuntimeError("POST x:upload: 400 bad")
        ), redirect_stdout(out):
            self.assertEqual(cws.main(), 1)
        self.assertIn("::error::Chrome Web Store: POST x:upload: 400 bad", out.getvalue())
        self.assertNotIn("SECRET", out.getvalue())


class Item(unittest.TestCase):
    def test_the_store_id_is_desk_chrome_hosts(self):
        self.assertRegex(cws.store_id(cws.HOST.read_text()), r"^[a-p]{32}$")

    def test_no_store_id_is_refused(self):
        with self.assertRaises(RuntimeError):
            cws.store_id('pub const OTHER: &str = "x";')


class Version(unittest.TestCase):
    def test_it_compares_as_chrome_does(self):
        self.assertEqual(cws.version_key("1.2"), cws.version_key("1.2.0.0"))
        self.assertLess(cws.version_key("0.2.9"), cws.version_key("0.2.10"))
        for bad in ["", "1.", "v1", "1.2.3.4.5", "1.65536", "1.-2"]:
            with self.assertRaises(ValueError, msg=bad):
                cws.version_key(bad)

    def test_a_new_item_or_an_older_store_version_uploads(self):
        cws.plan("0.2.1", {})
        cws.plan("0.2.1", {"publishedItemRevisionStatus": revision("PUBLISHED", "0.2.0")})
        cws.plan("0.2.10", {"publishedItemRevisionStatus": revision("PUBLISHED", "0.2.9", "0.2.8")})
        cws.plan("0.2.2", {"submittedItemRevisionStatus": revision("REJECTED", "0.2.1")})

    def test_the_same_or_a_newer_store_version_skips(self):
        for status in [
            {"publishedItemRevisionStatus": revision("PUBLISHED", "0.2.0")},
            {"publishedItemRevisionStatus": revision("PUBLISHED", "0.2")},
            {"publishedItemRevisionStatus": revision("PUBLISHED", "0.3.0")},
            {"submittedItemRevisionStatus": revision("STAGED", "0.2.0")},
            {"publishedItemRevisionStatus": revision("PUBLISHED", "0.1.0"), "submittedItemRevisionStatus": revision("PENDING_REVIEW", "0.2.0")},
        ]:
            with self.assertRaises(cws.Skip, msg=status):
                cws.plan("0.2.0", status)

    def test_another_version_waiting_for_review_skips(self):
        with self.assertRaisesRegex(cws.Skip, "0.2.1 is waiting for review"):
            cws.plan("0.2.2", {"submittedItemRevisionStatus": revision("PENDING_REVIEW", "0.2.1")})

    def test_a_taken_down_item_skips(self):
        with self.assertRaisesRegex(cws.Skip, "took the item down"):
            cws.plan("0.2.2", {"takenDown": True})


class Upload(unittest.TestCase):
    def test_its_states(self):
        self.assertTrue(cws.upload_done("SUCCEEDED"))
        self.assertFalse(cws.upload_done("IN_PROGRESS"))
        for state in ["FAILED", "NOT_FOUND", "UPLOAD_STATE_UNSPECIFIED", None]:
            with self.assertRaises(RuntimeError, msg=state):
                cws.upload_done(state)

    def test_the_zip_has_dist_at_its_top(self):
        with tempfile.TemporaryDirectory() as d:
            src = pathlib.Path(d, "dist")
            (src / "icons").mkdir(parents=True)
            (src / "manifest.json").write_text("{}")
            (src / "icons/icon-16.png").write_bytes(b"png")
            with zipfile.ZipFile(cws.zip_dir(src, pathlib.Path(d, "x.zip"))) as z:
                self.assertEqual(z.namelist(), ["icons/icon-16.png", "manifest.json"])


class Publish(unittest.TestCase):
    ENV = {"CWS_PUBLISHER_ID": " pub ", "CWS_SERVICE_ACCOUNT_KEY": "{}"}

    def run_publish(self, env, *responses):
        with tempfile.TemporaryDirectory() as d:
            package = pathlib.Path(d, "desk-extension-0.2.1.zip")
            package.write_bytes(b"zip")
            with mock.patch.object(cws, "build", return_value=("0.2.1", package)), mock.patch.object(
                cws, "access_token", return_value="t"
            ), mock.patch.object(cws, "call", side_effect=list(responses)) as call, mock.patch.object(cws.time, "sleep"):
                return cws.publish(env), [c.args[1:3] for c in call.call_args_list]

    def test_it_uploads_waits_for_the_store_and_submits(self):
        result, calls = self.run_publish(
            self.ENV,
            {"publishedItemRevisionStatus": revision("PUBLISHED", "0.2.0")},
            {"uploadState": "IN_PROGRESS"},
            {"lastAsyncUploadState": "SUCCEEDED"},
            {"state": "PENDING_REVIEW"},
        )
        item = f"publishers/pub/items/{cws.store_id(cws.HOST.read_text())}"
        self.assertEqual(
            calls,
            [
                ("GET", f"{cws.API}/v2/{item}:fetchStatus"),
                ("POST", f"{cws.API}/upload/v2/{item}:upload"),
                ("GET", f"{cws.API}/v2/{item}:fetchStatus"),
                ("POST", f"{cws.API}/v2/{item}:publish"),
            ],
        )
        self.assertEqual(result, "submitted 0.2.1: PENDING_REVIEW")

    def test_a_dry_run_only_reads_the_status(self):
        result, calls = self.run_publish({**self.ENV, "DRY_RUN": "true"}, {})
        self.assertEqual([c[0] for c in calls], ["GET"])
        self.assertIn("dry run", result)

    def test_a_store_that_never_finishes_the_upload_fails(self):
        with self.assertRaisesRegex(RuntimeError, "still taking 0.2.1"):
            self.run_publish(self.ENV, {}, {"uploadState": "IN_PROGRESS"}, *[{"lastAsyncUploadState": "IN_PROGRESS"}] * cws.POLLS)


class Call(unittest.TestCase):
    def sent(self, body):
        with mock.patch.object(cws.urllib.request, "urlopen") as urlopen:
            urlopen.return_value.__enter__.return_value = io.BytesIO(b"{}")
            cws.call("t", "POST", "https://x/items/i:upload", body)
        return urlopen.call_args.args[0]

    def test_a_package_goes_as_a_zip_and_a_body_as_json(self):
        self.assertEqual(self.sent(b"zip").get_header("Content-type"), "application/zip")
        self.assertEqual(self.sent({}).get_header("Content-type"), "application/json")
        self.assertIsNone(self.sent(None).get_header("Content-type"))
        self.assertEqual(self.sent(None).get_header("Authorization"), "Bearer t")


if __name__ == "__main__":
    unittest.main()
