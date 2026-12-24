#!/usr/bin/env python3
"""nightly.py's decisions: the version, whether anything changed, the notes."""

import datetime
import os
import pathlib
import re
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nightly  # noqa: E402

A = "a" * 40
B = "b" * 40
C = "c" * 40
DAY = datetime.date(2026, 11, 20)


class Version(unittest.TestCase):
    def test_the_next_patch_as_a_nightly(self):
        self.assertEqual(nightly.next_version((0, 2, 10), DAY, 42), "0.2.11-nightly.20261120.42")

    def test_the_latest_stable_is_the_highest_release(self):
        tags = ["v0.2.9", "v0.2.10", "v0.2.8", "v0.3.0-rc.1", "nightly", "v0.2.11-nightly.20261120.1"]
        self.assertEqual(nightly.latest_stable(tags), (0, 2, 10))
        with self.assertRaises(RuntimeError):
            nightly.latest_stable(["nightly"])

    def test_it_sorts_after_the_last_nightly_or_is_refused(self):
        last = "0.2.11-nightly.20261120.42"
        self.assertEqual(nightly.next_version((0, 2, 10), DAY, 43, last), "0.2.11-nightly.20261120.43")
        self.assertEqual(
            nightly.next_version((0, 2, 10), DAY + datetime.timedelta(days=1), 1, last), "0.2.11-nightly.20261121.1"
        )
        # A stable since: the next one's nightlies, newer still.
        self.assertEqual(nightly.next_version((0, 2, 11), DAY, 44, last), "0.2.12-nightly.20261120.44")
        with self.assertRaises(RuntimeError):
            nightly.next_version((0, 2, 10), DAY, 42, last)
        with self.assertRaises(RuntimeError):
            nightly.next_version((0, 2, 10), DAY - datetime.timedelta(days=1), 99, last)

    def test_numbers_sort_as_numbers(self):
        self.assertLess(nightly.nightly_key("0.2.11-nightly.20261120.9"), nightly.nightly_key("0.2.11-nightly.20261120.10"))
        self.assertIsNone(nightly.nightly_key("0.2.11"))
        self.assertIsNone(nightly.nightly_key("0.2.11-nightly.020261120.1"))


class BuiltTonight(unittest.TestCase):
    def test_a_later_try_skips_once_tonights_nightly_is_out(self):
        today = datetime.date(2026, 11, 21)
        tonight = nightly.next_version((0, 2, 11), today, 7)
        yesterday = nightly.next_version((0, 2, 11), today - datetime.timedelta(days=1), 7)
        self.assertIsNotNone(nightly.built_tonight({"version": tonight}, today))
        self.assertIsNone(nightly.built_tonight({"version": yesterday}, today))
        self.assertIsNone(nightly.built_tonight(None, today))
        self.assertIsNone(nightly.built_tonight({}, today))


class Decide(unittest.TestCase):
    last = {"version": "0.2.11-nightly.20261120.42", "desk_commit": A, "hub_ref": B}

    def test_nothing_changed_is_a_skip(self):
        bump, reason = nightly.decide(A, B, B, False, self.last)
        self.assertFalse(bump)
        self.assertIn("nothing changed", reason)
        # A hub that isn't ahead (hub.ref was set to a newer one by hand) is no change.
        self.assertIsNotNone(nightly.decide(A, B, C, False, self.last)[1])

    def test_a_newer_green_hub_is_bumped_to(self):
        self.assertEqual(nightly.decide(A, B, C, True, self.last), (True, None))

    def test_new_commits_on_main_are_built(self):
        self.assertEqual(nightly.decide(C, B, B, False, self.last), (False, None))
        # hub.ref moved by a person: a change too.
        self.assertEqual(nightly.decide(A, C, C, False, self.last), (False, None))

    def test_the_first_nightly_is_built(self):
        self.assertEqual(nightly.decide(A, B, None, False, None), (False, None))


class Notes(unittest.TestCase):
    def test_they_list_the_pull_requests_and_the_hub_commits(self):
        text = nightly.notes(
            "0.2.11-nightly.20261120.42", A, "nightly 0.2.11-nightly.20261119.41",
            ["Dialogs sit centred in the window (#352)", "Desk ships hub cccccccc: the newest hub"],
            B, C, [(C, "The boss decides one thing at a time (#400)")], "driftwerk/workforce-desk",
        )
        self.assertIn("## Changes since nightly 0.2.11-nightly.20261119.41", text)
        self.assertIn("- Dialogs sit centred in the window (#352)", text)
        self.assertIn("- The boss decides one thing at a time (#400) (cccccccc)", text)
        self.assertIn("Updates: Nightly", text)

    def test_the_same_hub_is_said(self):
        text = nightly.notes("0.2.11-nightly.20261120.42", A, "Desk 0.2.10", [], B, B, [], "o/r", "bump left out")
        self.assertIn("The same hub as Desk 0.2.10", text)
        self.assertIn("Nothing new in Desk itself", text)
        self.assertIn("## Worth a look", text)

    def test_the_bump_commit_reads_as_a_persons(self):
        msg = nightly.bump_message(B, C, ["one", "two"], "https://run")
        self.assertTrue(msg.startswith("Desk ships hub cccccccc: "))
        self.assertIn("- two", msg)


class Bump(unittest.TestCase):
    def test_it_moves_hub_ref_alone_never_vellev_ref(self):
        self.assertTrue(nightly.only_hub_ref(["hub.ref"]))
        self.assertFalse(nightly.only_hub_ref(["hub.ref", "vellev.ref"]))
        self.assertFalse(nightly.only_hub_ref(["vellev.ref"]))
        self.assertFalse(nightly.only_hub_ref([]))


class Releases(unittest.TestCase):
    def test_a_release_dry_run_doesnt_hold_up_the_nightly(self):
        self.assertTrue(nightly.is_dry_run({"display_title": "Release 0.2.11 (dry run)"}))
        self.assertFalse(nightly.is_dry_run({"display_title": "Release 0.2.11"}))
        self.assertFalse(nightly.is_dry_run({}))

    def test_a_weekly_stable_that_will_publish_holds_the_night_as_a_release_does(self):
        def runs(title):
            def api(path, check=True):
                found = "/weekly-stable.yml/" in path
                return {"workflow_runs": [{"display_title": title, "html_url": "https://weekly", "status": "in_progress"},
                                          {"display_title": "Weekly stable", "html_url": "https://done",
                                           "status": "completed"}] if found else []}
            return api

        with mock.patch.object(nightly, "gh_api", runs("Weekly stable")):
            self.assertEqual(nightly.release_running("o/r"), "https://weekly")
        with mock.patch.object(nightly, "gh_api", runs("Weekly stable (dry run)")):
            self.assertIsNone(nightly.release_running("o/r"))


class Skips(unittest.TestCase):
    def test_a_red_or_stuck_night_asks_for_a_person_and_nothing_to_do_doesnt(self):
        self.assertFalse(nightly.Skip("nothing changed").attention)
        self.assertTrue(nightly.Skip("CI red", attention=True).attention)


class Runs(unittest.TestCase):
    def test_the_newest_run_of_a_commit_counts(self):
        runs = [
            {"id": 1, "created_at": "2026-11-20T01:00:00Z", "conclusion": "failure"},
            {"id": 2, "created_at": "2026-11-20T02:00:00Z", "conclusion": "success"},
        ]
        self.assertEqual(nightly.newest_run(runs)["id"], 2)
        self.assertIsNone(nightly.newest_run([]))


def ci(conclusion, sha="x"):
    return {"status": "completed", "conclusion": conclusion, "html_url": f"https://ci/{sha}"}


class Main(unittest.TestCase):
    """Main moves all day: a night builds the newest green commit, never skips because it moved."""

    def settle(self, tips, runs, green=None, last=None):
        tips = iter(tips)
        tip = {}

        def git(*args, check=True):
            if args[0] == "rev-parse":
                return tip["now"]
            tip["now"] = next(tips)
            return ""

        with mock.patch.object(nightly, "git", git), \
             mock.patch.object(nightly, "wait_for_ci", lambda repo, sha, **kw: runs[sha]), \
             mock.patch.object(nightly, "green_sha", lambda repo, wf, branch: green), \
             mock.patch.object(nightly, "newer_than_last", lambda sha, last: not (last and last["desk_commit"] in (sha, B))):
            return nightly.settle("o/r", "main", last)

    def test_the_tip_that_passed_is_built(self):
        self.assertEqual(self.settle([B], {B: ci("success")}), (B, ""))

    def test_a_tip_a_newer_push_cancelled_gives_way_to_the_newer_tip(self):
        self.assertEqual(self.settle([A, B], {A: ci("cancelled"), B: ci("success")}), (B, ""))

    def test_a_red_tip_builds_the_newest_green_commit(self):
        sha, caveat = self.settle([C], {C: ci("failure")}, green=B)
        self.assertEqual(sha, B)
        self.assertIn("newest commit whose CI passed", caveat)

    def test_a_red_tip_with_nothing_newer_than_the_last_nightly_is_a_skip(self):
        with self.assertRaises(nightly.Skip) as e:
            self.settle([C], {C: ci("failure")}, green=B, last={"desk_commit": B})
        self.assertTrue(e.exception.attention)

    def test_a_tip_whose_ci_never_ran_is_a_skip_without_a_green_commit(self):
        with self.assertRaises(nightly.Skip):
            self.settle([C], {C: None})

    def test_the_newest_green_must_lead_on_from_the_last_nightly(self):
        def run(cmd, check=True):
            return mock.Mock(returncode=0 if cmd[-2:] == [A, B] else 1)

        with mock.patch.object(nightly, "run", run):
            self.assertTrue(nightly.newer_than_last(B, {"desk_commit": A}))
            self.assertFalse(nightly.newer_than_last(A, {"desk_commit": B}))
            self.assertFalse(nightly.newer_than_last(B, {"desk_commit": B}))
            self.assertTrue(nightly.newer_than_last(B, None))

    def test_a_bump_that_runs_out_of_time_is_left_out_not_the_night(self):
        def once(*a):
            raise nightly.Skip("ran out of time")

        with tempfile.TemporaryDirectory() as d, mock.patch.object(nightly, "bump_once", once), \
             mock.patch.object(nightly, "git", lambda *a, **k: ""):
            old = os.getcwd()
            os.chdir(d)
            try:
                self.assertEqual(nightly.bump("o/r", "main", A, B, [], "https://run"), (None, "ran out of time"))
            finally:
                os.chdir(old)

    def test_a_last_without_a_desk_commit_is_not_older_or_newer(self):
        self.assertFalse(nightly.newer_than_last(B, {"version": "x"}))

    def test_the_deadline_that_fired_is_the_one_named(self):
        runs = [{"status": "in_progress", "created_at": "t", "id": 1, "html_url": "u", "event": "push"}]
        with mock.patch.object(nightly, "ci_runs", lambda *a, **k: runs), \
             mock.patch.object(nightly, "BUMP_DEADLINE", 0), mock.patch.object(nightly, "CI_WAIT_MINUTES", 180):
            with self.assertRaises(nightly.Skip) as e:
                nightly.wait_for_ci("o/r", A, bump=True)
        self.assertIn("after 120 minutes", str(e.exception))
        with mock.patch.object(nightly, "ci_runs", lambda *a, **k: runs), \
             mock.patch.object(nightly, "DEADLINE", 0), mock.patch.object(nightly, "CI_WAIT_MINUTES", 180):
            with self.assertRaises(nightly.Skip) as e:
                nightly.wait_for_ci("o/r", A)
        self.assertIn("after 180 minutes", str(e.exception))

    def test_a_release_that_starts_meanwhile_holds_the_night(self):
        with mock.patch.object(nightly, "release_running", lambda repo: None):
            nightly.no_release_running("o/r")
        with mock.patch.object(nightly, "release_running", lambda repo: "https://run"):
            with self.assertRaises(nightly.Skip):
                nightly.no_release_running("o/r")

    def test_each_bump_try_has_its_own_work_branch(self):
        pushed = []

        def git(*args, check=True):
            return "HEAD~1" if args[0] == "rev-parse" else ("hub.ref" if args[0] == "diff" else "")

        def run(cmd, check=True, **kw):
            pushed.append(cmd)
            return mock.Mock(returncode=1)

        with tempfile.TemporaryDirectory() as d, mock.patch.object(nightly, "git", git), \
             mock.patch.object(nightly, "run", run), \
             mock.patch.object(nightly, "wait_for_ci", lambda *a, **k: ci("success")):
            old = os.getcwd()
            os.chdir(d)
            try:
                for attempt in (0, 1):
                    nightly.bump_once("o/r", "main", attempt, A, B, [], "https://run")
            finally:
                os.chdir(old)
        deletes = [c[-1] for c in pushed if "--delete" in c]
        self.assertEqual(len(set(deletes)), 2)

    def bump(self, once, fresh="hub"):
        results = iter(once)
        with tempfile.TemporaryDirectory() as d, \
             mock.patch.object(nightly, "bump_once", lambda *a: next(results)), \
             mock.patch.object(nightly, "git", lambda *a, **k: ""):
            old = os.getcwd()
            os.chdir(d)
            try:
                pathlib.Path("hub.ref").write_text({"hub": A, "taken": C}[fresh] + "\n")
                return nightly.bump("o/r", "main", A, B, [], "https://run")
            finally:
                os.chdir(old)

    def test_a_bump_that_finds_main_moved_is_made_again_on_the_new_main(self):
        self.assertEqual(self.bump([(None, None), (C, None)]), (C, None))

    def test_a_bump_that_keeps_finding_main_moved_is_left_out_not_the_night(self):
        sha, why = self.bump([(None, None), (None, None)])
        self.assertIsNone(sha)
        self.assertIn("kept moving", why)

    def test_a_hub_main_took_on_its_own_needs_no_bump(self):
        self.assertEqual(self.bump([(None, None)], fresh="taken"), (None, ""))

    def test_a_bump_whose_ci_failed_is_left_out_at_once(self):
        self.assertEqual(self.bump([(None, "ci failed")]), (None, "ci failed"))


def running():
    return {"status": "in_progress", "conclusion": None, "html_url": "https://ci/running"}


class GateInRelease(unittest.TestCase):
    """A merge is built at once; release.yml publishes it only once Desk's CI passed there."""

    def pick(self, run, settled=(B, "caveat")):
        def fake(*args, check=True):
            return C if args[0] == "rev-parse" else ""

        with mock.patch.object(nightly, "git", fake), \
             mock.patch.object(nightly, "ci_now", lambda repo, sha: run), \
             mock.patch.object(nightly, "settle", lambda repo, branch, last: settled):
            return nightly.pick_tip("o/r", "main", None)

    def test_a_tip_whose_ci_runs_is_built_and_gated(self):
        self.assertEqual(self.pick(running()), (C, "", True))

    def test_a_tip_whose_ci_hasnt_started_is_built_and_gated(self):
        self.assertEqual(self.pick(None), (C, "", True))

    def test_a_green_tip_needs_no_gate(self):
        self.assertEqual(self.pick(ci("success")), (C, "", False))

    def test_a_red_tip_is_never_built_the_newest_green_is(self):
        self.assertEqual(self.pick(ci("failure")), (B, "caveat", False))

    def test_a_dry_run_on_a_red_commit_is_a_skip(self):
        with mock.patch.object(nightly, "ci_now", lambda repo, sha: ci("failure")):
            with self.assertRaises(nightly.Skip):
                nightly.gate_later("o/r", C)
        with mock.patch.object(nightly, "ci_now", lambda repo, sha: running()):
            self.assertTrue(nightly.gate_later("o/r", C))


class HubWithBinaries(unittest.TestCase):
    """The scheduled bump prefers a hub whose Desk binaries were built."""

    def green(self, bins, checks, checked=C):
        def api(path, check=True):
            return {"workflow_runs": [{"head_sha": sha} for sha in bins]}

        with mock.patch.object(nightly, "green_sha", lambda repo, wf, branch: checked), \
             mock.patch.object(nightly, "gh_api", api), \
             mock.patch.object(nightly, "ci_runs", lambda repo, sha, wf: [ci(checks.get(sha, "failure"))]):
            return nightly.hub_green()

    def test_the_newest_with_binaries_and_checks_passed(self):
        self.assertEqual(self.green([B, A], {B: "success"}), B)

    def test_binaries_whose_checks_failed_are_passed_over(self):
        self.assertEqual(self.green([B, A], {A: "success"}), A)

    def test_no_binaries_is_the_newest_green(self):
        self.assertEqual(self.green([], {}), C)


NOW = datetime.datetime(2026, 12, 24, 6, 0, tzinfo=datetime.timezone.utc)
ROOT = pathlib.Path(__file__).resolve().parents[2]


def job(name, status="completed", conclusion="success", created="2026-12-24T05:30:00Z"):
    return {"name": name, "status": status, "conclusion": conclusion, "created_at": created}


def going(status="in_progress", attempt=1, sha=C, number=9, event="push"):
    return {"id": number, "status": status, "conclusion": None, "run_attempt": attempt, "head_sha": sha,
            "run_number": number, "event": event, "html_url": f"https://ci/{number}",
            "created_at": f"2026-12-24T0{number % 10}:00:00Z"}


def ended(conclusion, attempt=1):
    return {**going(attempt=attempt), "status": "completed", "conclusion": conclusion}


class MacChecks(unittest.TestCase):
    """A pull request's CI takes a Mac only when the macOS job checks what it changes."""

    def test_main_and_by_hand_always_check_the_mac(self):
        for event in ("push", "workflow_dispatch", "schedule"):
            self.assertTrue(nightly.needs_mac(event, False, []))

    def test_a_pull_request_that_touches_what_the_mac_checks(self):
        for path in ("src-tauri/src/lib.rs", "crates/desk-core/src/x.rs", "Cargo.lock", ".cargo/config.toml",
                     "scripts/mac-icon.sh", "extension/src/bg.ts", "package-lock.json", "hub.ref",
                     "src/hub/brokered-requests.json", ".github/workflows/ci.yml", ".github/scripts/nightly.py"):
            self.assertTrue(nightly.needs_mac("pull_request", False, ["README.md", path]), path)

    def test_a_pull_request_that_doesnt_or_a_draft_leaves_it_out(self):
        self.assertFalse(nightly.needs_mac("pull_request", False, ["src/App.tsx", "docs/RELEASING.md", "crates.md"]))
        self.assertFalse(nightly.needs_mac("pull_request", False, ["src-tauri"]))
        self.assertFalse(nightly.needs_mac("pull_request", True, ["src-tauri/src/lib.rs"]))

    def test_changes_that_couldnt_be_read_take_the_mac(self):
        self.assertTrue(nightly.needs_mac("pull_request", False, None))
        self.assertFalse(nightly.needs_mac("pull_request", True, None))

    def test_every_file_the_rust_workspace_includes_from_outside_takes_the_mac(self):
        include = re.compile(r'include_(?:str|bytes)!\(\s*"([^"]+)"\s*\)')
        for source in [*ROOT.glob("src-tauri/**/*.rs"), *ROOT.glob("crates/**/*.rs")]:
            for found in include.findall(source.read_text()):
                path = (source.parent / found).resolve().relative_to(ROOT).as_posix()
                self.assertTrue(nightly.touches_mac(path), f"{source.relative_to(ROOT)} includes {path}")

    def test_a_pull_requests_merge_commit_is_diffed_against_its_base(self):
        calls = []

        def run(cmd, check=True):
            calls.append(cmd)
            return mock.Mock(returncode=0, stdout="src/App.tsx\ndocs/lib.rs\n")

        with mock.patch.object(nightly, "run", run), mock.patch.object(nightly, "output") as out, \
             mock.patch.object(nightly, "summary"), \
             mock.patch.dict(os.environ, {"GITHUB_EVENT_NAME": "pull_request", "DRAFT": "false"}):
            nightly.mac()
        self.assertEqual(calls, [["git", "diff", "--no-renames", "--name-only", "HEAD^1", "HEAD"]])
        out.assert_called_once_with(mac="false")

    def test_a_file_moved_out_of_what_the_mac_checks_takes_the_mac(self):
        self.assertTrue(nightly.needs_mac("pull_request", False, ["docs/lib.rs", "src-tauri/src/lib.rs"]))


class MainRuns(unittest.TestCase):
    def test_a_pull_requests_run_at_the_same_commit_never_counts(self):
        runs = [going(event="pull_request"), going(event="push", number=8), going(event="workflow_dispatch", number=7)]
        self.assertEqual([r["run_number"] for r in nightly.main_runs(runs)], [8, 7])
        with mock.patch.object(nightly, "ci_runs", lambda *a, **k: [ended("success") | {"event": "pull_request"}]):
            self.assertIsNone(nightly.ci_now("o/r", C))


class DryRunCI(unittest.TestCase):
    """A dry run on a branch has its own CI run by hand: a pull request's never counts."""

    def dispatched(self, found, branch="my-branch"):
        calls = []
        with mock.patch.object(nightly, "ci_now", lambda repo, sha: found), \
             mock.patch.object(nightly, "run", lambda cmd, check=True: calls.append(cmd)):
            nightly.dispatch_ci("o/r", branch, "main", C)
        return calls

    def test_none_of_mains_kind_is_run_by_hand_on_the_branch(self):
        self.assertEqual(self.dispatched(None), [["gh", "workflow", "run", "ci.yml", "--repo", "o/r", "--ref", "my-branch"]])

    def test_one_there_already_is_waited_for(self):
        self.assertEqual(self.dispatched(going()), [])

    def test_main_has_its_pushs_run(self):
        self.assertEqual(self.dispatched(None, branch="main"), [])


class WorkflowRuns(unittest.TestCase):
    def test_the_runs_in_a_state_come_from_one_request(self):
        asked = []

        def api(path, check=True):
            asked.append(path)
            return {"workflow_runs": [going("queued", number=3), ended("success"), going(number=4)]}

        with mock.patch.object(nightly, "gh_api", api):
            self.assertEqual([r["run_number"] for r in nightly.workflow_runs("o/r", "ci.yml", nightly.QUEUED, "&x=1")], [3])
        self.assertEqual(asked, ["repos/o/r/actions/workflows/ci.yml/runs?per_page=100&x=1"])


class Supersede(unittest.TestCase):
    """A newer push to main frees the Mac runners its older runs still wait for."""

    def test_older_runs_go_but_one_a_nightly_builds(self):
        runs = [going(sha=A, number=5), going(sha=B, number=6), going(sha=C, number=7), going(sha=C, number=8)]
        self.assertEqual([r["run_number"] for r in nightly.superseded(runs, 7, {B})], [5])

    def test_the_commit_a_nightly_builds_is_read_from_its_build_jobs(self):
        names = [f"Build {A} / macos (aarch64-apple-darwin)", f"Build {A} / version", "Plan tonight's nightly",
                 "Build  / version", f"Build {B[:8]} / version"]
        self.assertEqual(nightly.waited_on(names), {A})

    def test_only_runs_still_waiting_for_a_runner_are_cancelled(self):
        cancelled = []
        runs = {"nightly.yml": [going(number=40)],
                "ci.yml": [going(sha=A, number=5), going(sha=B, number=6), going(status="queued", sha=A, number=7),
                           going(sha=C, number=8)]}
        jobs = {40: [job(f"Build {C} / macos (x86_64-apple-darwin)", "in_progress")],
                5: [job("macOS", "queued")], 6: [job("macOS", "in_progress")], 7: [], 8: [job("macOS", "queued")]}

        def run(cmd, check=True):
            cancelled.append(int(cmd[3]))
            return mock.Mock(returncode=0)

        with mock.patch.object(nightly, "workflow_runs", lambda repo, wf, *a, **k: runs[wf]), \
             mock.patch.object(nightly, "run_jobs", lambda repo, rid: jobs[rid]), \
             mock.patch.object(nightly, "run", run), mock.patch.object(nightly, "summary"), \
             mock.patch.dict(os.environ, {"GITHUB_REPOSITORY": "o/r", "GITHUB_RUN_NUMBER": "9"}):
            nightly.supersede()
        self.assertEqual(cancelled, [5, 7])

    def test_a_nightly_before_its_build_job_holds_the_commit_it_started_at(self):
        cancelled = []
        runs = {"nightly.yml": [going(sha=A, number=40)], "ci.yml": [going("queued", sha=A, number=5)]}
        with mock.patch.object(nightly, "workflow_runs", lambda repo, wf, *a, **k: runs[wf]), \
             mock.patch.object(nightly, "run_jobs", lambda repo, rid: [job("Plan tonight's nightly", "in_progress")]), \
             mock.patch.object(nightly, "run", lambda cmd, check=True: cancelled.append(cmd)), \
             mock.patch.dict(os.environ, {"GITHUB_REPOSITORY": "o/r", "GITHUB_RUN_NUMBER": "9"}):
            nightly.supersede()
        self.assertEqual(cancelled, [])


class Gate(unittest.TestCase):
    """The release waits for Desk's CI as long as it runs, and publishes only once it passed."""

    def test_what_the_gate_does_next(self):
        self.assertEqual(nightly.gate_verdict(None, [], None, True), "wait")
        self.assertEqual(nightly.gate_verdict(going(), [], None, True), "wait")
        self.assertEqual(nightly.gate_verdict(going(), ["macOS"], None, True), "requeue")
        self.assertEqual(nightly.gate_verdict(going(), ["macOS"], None, False), "wait")
        self.assertEqual(nightly.gate_verdict(ended("success"), [], None, True), "pass")
        self.assertEqual(nightly.gate_verdict(ended("failure"), [], None, True), "fail")
        self.assertEqual(nightly.gate_verdict(ended("cancelled"), [], None, True), "requeue")
        self.assertEqual(nightly.gate_verdict(ended("cancelled"), [], None, False), "fail")

    def test_a_run_queued_again_is_waited_for_until_its_new_attempt_shows(self):
        self.assertEqual(nightly.gate_verdict(ended("cancelled", attempt=1), [], (9, 1), True), "wait")
        self.assertEqual(nightly.gate_verdict(ended("success", attempt=2), [], (9, 1), True), "pass")

    def test_another_run_at_the_commit_is_never_held_up_by_the_one_queued_again(self):
        self.assertEqual(nightly.gate_verdict(ended("success") | {"id": 10}, [], (9, 1), True), "pass")

    def test_stuck_is_an_hour_without_a_runner(self):
        jobs = [job("macOS", "queued", None, "2026-12-24T04:59:00Z"), job("Linux", "queued", None, "2026-12-24T05:30:00Z"),
                job("Windows", "in_progress", None, "2026-12-24T03:00:00Z")]
        self.assertEqual(nightly.stuck(jobs, NOW), ["macOS"])

    def requeue(self, ci, states, failed_rc=0):
        calls, states = [], iter(states)

        def run(cmd, check=True):
            calls.append([cmd[2], *(["--failed"] if "--failed" in cmd else [])])
            return mock.Mock(returncode=failed_rc if "--failed" in cmd else 0)

        with mock.patch.object(nightly, "run", run), mock.patch.object(nightly, "time") as clock, \
             mock.patch.object(nightly, "gh_api", lambda *a, **k: next(states)):
            clock.time.side_effect = range(0, 10_000, 10)
            return nightly.requeue("o/r", ci), calls

    def test_a_stuck_run_is_cancelled_then_its_failed_jobs_queued_again(self):
        attempt, calls = self.requeue(going(), [going(), ended("cancelled"), ended("cancelled", 2)])
        self.assertEqual((attempt, calls), ((9, 1), [["cancel"], ["rerun", "--failed"]]))

    def test_github_refusing_to_rerun_failed_jobs_alone_reruns_it_all(self):
        attempt, calls = self.requeue(ended("cancelled"), [ended("cancelled", 2)], failed_rc=1)
        self.assertEqual((attempt, calls), ((9, 1), [["rerun", "--failed"], ["rerun"]]))

    def test_a_rerun_whose_new_attempt_never_shows_is_said(self):
        with self.assertRaises(RuntimeError):
            self.requeue(ended("cancelled"), [ended("cancelled")] * 100)

    def test_a_run_that_passed_while_cancelled_isnt_queued_again(self):
        attempt, calls = self.requeue(going(), [ended("success")])
        self.assertEqual((attempt, calls), (None, [["cancel"]]))

    def gate(self, runs, jobs=(), behind=(), requeue=lambda repo, ci: (ci["id"], ci["run_attempt"])):
        runs, said = iter(runs), []

        def ci_now(repo, sha):
            found = next(runs)
            if isinstance(found, Exception):
                raise found
            return found

        with mock.patch.object(nightly, "ci_now", ci_now), \
             mock.patch.object(nightly, "run_jobs", lambda repo, rid: list(jobs)), \
             mock.patch.object(nightly, "workflow_runs", lambda *a, **k: list(behind)), \
             mock.patch.object(nightly, "requeue", requeue), \
             mock.patch.object(nightly, "summary", said.append), mock.patch.object(nightly, "time") as clock, \
             mock.patch.dict(os.environ, {"GITHUB_REPOSITORY": "o/r", "SHA": C, "GITHUB_RUN_ID": "1"}):
            clock.time.side_effect = range(0, 10**9, 3600)
            return nightly.gate_ci(), said

    def test_it_passes_once_ci_passed_however_long_it_queued(self):
        code, said = self.gate([going("queued"), going(), ended("success")], behind=[{"id": 2, "html_url": "https://n/2"}])
        self.assertEqual(code, 0)
        self.assertIn("A nightly waits for this one, which waits for Desk's CI at cccccccc: https://n/2", said)
        self.assertEqual(len([s for s in said if "waits for this one" in s]), 1)

    def test_github_not_answering_is_asked_again_within_the_cap(self):
        self.assertEqual(self.gate([RuntimeError("502"), ended("success")])[0], 0)
        self.assertEqual(self.gate([RuntimeError("502")] * (nightly.GATE_HOURS + 2))[0], 1)

    def test_a_cancelled_run_is_queued_again_then_waited_for(self):
        code, _ = self.gate([ended("cancelled"), ended("cancelled"), ended("success", attempt=2)])
        self.assertEqual(code, 0)

    def test_a_requeue_github_wouldnt_do_counts_and_the_gate_asks_again(self):
        def refused(repo, ci):
            raise RuntimeError("already running")

        code, _ = self.gate([ended("cancelled"), going(attempt=2), ended("success", attempt=2)], requeue=refused)
        self.assertEqual(code, 0)
        self.assertEqual(self.gate([ended("cancelled")] * 3, requeue=refused)[0], 1)

    def test_it_queues_again_twice_at_most(self):
        code, _ = self.gate([ended("cancelled"), ended("cancelled", 2), ended("cancelled", 3)])
        self.assertEqual(code, 1)

    def test_ci_that_failed_never_passes_and_one_still_running_after_the_cap_gives_up(self):
        self.assertEqual(self.gate([ended("failure")])[0], 1)
        self.assertEqual(self.gate([going()] * (nightly.GATE_HOURS + 2))[0], 1)
        self.assertEqual(self.gate([None])[0], 1)


class Waiting(unittest.TestCase):
    """The Report says plainly when a nightly is built and signed but waits for Desk's CI."""

    def test_the_gates_conclusion_is_read_from_the_nightlys_jobs(self):
        jobs = [job(f"Build {C} / macos (aarch64-apple-darwin)"), job(f"Build {C} / ci-gate", conclusion="failure")]
        self.assertEqual(nightly.gate_conclusion(jobs), "failure")
        self.assertIsNone(nightly.gate_conclusion(jobs[:1]))

    def test_a_gate_that_gave_up_while_ci_runs_or_since_it_passed_says_so(self):
        self.assertIn("waits for Desk's CI at cccccccc, still queued: https://ci/9",
                      nightly.waiting_note("failure", going("queued"), C))
        self.assertIn("has passed since", nightly.waiting_note("cancelled", ended("success"), C))
        self.assertIn("still in_progress", nightly.waiting_note("timed_out", going(), C))

    def test_anything_else_is_no_wait(self):
        self.assertEqual(nightly.waiting_note("failure", ended("failure"), C), "")
        self.assertEqual(nightly.waiting_note("success", going(), C), "")
        self.assertEqual(nightly.waiting_note(None, going(), C), "")
        self.assertEqual(nightly.waiting_note("failure", None, C), "")


if __name__ == "__main__":
    unittest.main()
