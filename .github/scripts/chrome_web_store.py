#!/usr/bin/env python3
"""Uploads Desk's Chrome extension to the Chrome Web Store and submits it, for a stable
release (release.yml).

In order:
  1. Skips, with a notice, when CWS_PUBLISHER_ID or CWS_SERVICE_ACCOUNT_KEY isn't set
     (extension/store/SUBMIT.md says how to set them).
  2. Builds extension/dist as the store takes it (`npm run extension` without
     DESK_EXTENSION_KEY) and zips it.
  3. Reads the item's status (fetchStatus) and skips when the store already has that
     manifest version or a newer one, published or submitted, or when another version
     waits for review.
  4. Uploads the zip (waiting for an upload the store finishes later) and submits it for
     review (publish), which publishes it once approved.

The item is crates/desk-chrome-host's STORE_ID. The access token is minted from the
service account's key with google-auth, in this process: neither it nor the key is ever
printed. A dry run (DRY_RUN) builds and reads the status, then says what it would do.
"""

import json
import os
import pathlib
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
HOST = ROOT / "crates/desk-chrome-host/src/lib.rs"
DIST = ROOT / "extension/dist"
API = "https://chromewebstore.googleapis.com"
SCOPE = "https://www.googleapis.com/auth/chromewebstore"
SECRETS = ("CWS_PUBLISHER_ID", "CWS_SERVICE_ACCOUNT_KEY")
STORE_ID = re.compile(r'^pub const STORE_ID: &str = "([a-p]{32})";$', re.M)
VERSION = re.compile(r"^\d{1,5}(\.\d{1,5}){0,3}$")
POLLS = 30
POLL_SECONDS = 10


class Skip(Exception):
    """Nothing to upload, and why."""


# ── Pure parts (test_chrome_web_store.py) ──────────────────────────────────


def missing(env):
    """The secrets not set in `env`."""
    return [name for name in SECRETS if not env.get(name, "").strip()]


def store_id(source):
    """STORE_ID from desk-chrome-host's lib.rs."""
    m = STORE_ID.search(source)
    if not m:
        raise RuntimeError("no STORE_ID in crates/desk-chrome-host/src/lib.rs")
    return m.group(1)


def version_key(version):
    """A Chrome extension version (one to four dot-separated integers, at most 65535) as a
    tuple that compares as Chrome does: 1.2 == 1.2.0."""
    if not VERSION.match(version or "") or any(int(p) > 65535 for p in version.split(".")):
        raise ValueError(f"{version!r} isn't a Chrome extension version")
    parts = [int(p) for p in version.split(".")]
    return tuple(parts + [0] * (4 - len(parts)))


def revisions(status):
    """The item's published and submitted revisions, as (which, state, [crx versions])."""
    return [
        (which, rev.get("state", ""), [c["crxVersion"] for c in rev.get("distributionChannels", []) if c.get("crxVersion")])
        for which, rev in (
            ("published", status.get("publishedItemRevisionStatus")),
            ("submitted", status.get("submittedItemRevisionStatus")),
        )
        if rev
    ]


def plan(version, status):
    """Whether `version` goes to the store, given the item's fetchStatus: raises Skip when the
    store has it or a newer one, or when another submission waits for review."""
    if status.get("takenDown"):
        raise Skip("the store took the item down: see its dashboard")
    for which, state, versions in revisions(status):
        newest = max(versions, key=version_key, default=None)
        if newest and version_key(newest) >= version_key(version):
            raise Skip(f"the store's {which} version is {newest} ({state.lower() or 'no state'}), not older than {version}")
        if which == "submitted" and state == "PENDING_REVIEW":
            raise Skip(f"version {newest or '(unknown)'} is waiting for review; {version} goes up after it")


def upload_done(state):
    """True when an upload in `state` (UploadState) finished, False while the store still
    works on it; raises when it failed."""
    if state == "SUCCEEDED":
        return True
    if state == "IN_PROGRESS":
        return False
    raise RuntimeError(f"the store's upload ended {state or 'with no state'}")


def zip_dir(src, dest):
    """`src`'s files into the zip `dest`, at its top, in a stable order."""
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as z:
        for path in sorted(p for p in src.rglob("*") if p.is_file()):
            z.write(path, path.relative_to(src).as_posix())
    return dest


# ── The store ──────────────────────────────────────────────────────────────


def access_token(key):
    from google.auth.transport.requests import Request
    from google.oauth2 import service_account

    credentials = service_account.Credentials.from_service_account_info(json.loads(key), scopes=[SCOPE])
    credentials.refresh(Request())
    return credentials.token


def call(token, method, url, body=None, content_type="application/zip"):
    if isinstance(body, dict):
        body, content_type = json.dumps(body).encode(), "application/json"
    headers = {"Authorization": f"Bearer {token}", **({"Content-Type": content_type} if body is not None else {})}
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{method} {url.split('/items/')[-1]}: {e.code} {e.read().decode(errors='replace')}") from None


def build():
    env = {k: v for k, v in os.environ.items() if k != "DESK_EXTENSION_KEY"}
    subprocess.run(["npm", "run", "extension"], cwd=ROOT, env=env, check=True)
    manifest = json.loads((DIST / "manifest.json").read_text())
    if "key" in manifest:
        raise RuntimeError("extension/dist/manifest.json carries a key: the store's zip never does")
    version_key(manifest["version"])
    return manifest["version"], zip_dir(DIST, ROOT / f"extension/desk-extension-{manifest['version']}.zip")


def publish(env):
    item = f"publishers/{env['CWS_PUBLISHER_ID'].strip()}/items/{store_id(HOST.read_text())}"
    version, package = build()
    token = access_token(env["CWS_SERVICE_ACCOUNT_KEY"])

    def status():
        return call(token, "GET", f"{API}/v2/{item}:fetchStatus")

    plan(version, status())
    if env.get("DRY_RUN") == "true":
        return f"would upload and submit {version} ({package.name}): dry run"
    state = call(token, "POST", f"{API}/upload/v2/{item}:upload", package.read_bytes()).get("uploadState")
    for _ in range(POLLS):
        if upload_done(state):
            break
        time.sleep(POLL_SECONDS)
        state = status().get("lastAsyncUploadState")
    else:
        raise RuntimeError(f"the store was still taking {version} after {POLLS * POLL_SECONDS}s")
    submitted = call(token, "POST", f"{API}/v2/{item}:publish", {})
    return f"submitted {version}: {submitted.get('state', 'no state given')}"


def main():
    if gaps := missing(os.environ):
        print(f"::notice::Chrome Web Store: skipped, {' and '.join(gaps)} not set (extension/store/SUBMIT.md)")
        return 0
    try:
        print(f"::notice::Chrome Web Store: {publish(os.environ)}")
    except Skip as e:
        print(f"::notice::Chrome Web Store: nothing to upload, {e}")
    except Exception as e:
        print(f"::error::Chrome Web Store: {e}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
