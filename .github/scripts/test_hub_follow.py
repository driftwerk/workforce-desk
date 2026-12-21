#!/usr/bin/env python3
"""hub_follow.py's decisions: the pin, Desk's checks, what a pass does, the hub's line."""

import io
import os
import sys
import unittest
from contextlib import redirect_stdout
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hub_follow as hf  # noqa: E402

A = "a" * 40
B = "b" * 40
C = "c" * 40
D = "d" * 40
NOW = 1_000_000
GREEN = hf.Checks("green", "ci.yml passed")
RED = hf.Checks("red", "ci.yml ended failure: https://run")
PENDING = hf.Checks("pending", "waiting for ci.yml")


def wf(name, status="completed", conclusion="success", created="2026-12-21T10:00:00Z", id_=1, event="pull_request"):
    return {"path": f".github/workflows/{name}", "status": status, "conclusion": conclusion, "event": event,
            "created_at": created, "id": id_, "html_url": f"https://run/{name}/{id_}"}


def pull(target=B, base=A, checks=GREEN, only_hub=True, reported=False):
    return hf.Pull(7, "https://pr/7", "f" * 40, target, base, only_hub, checks, reported)


def hub(order):
    """`status` for a hub whose first-parent line is `order`, oldest first."""
    def status(base, head):
        if base == head:
            return "identical"
        if base in order and head in order:
            return "ahead" if order.index(head) > order.index(base) else "behind"
        return "diverged"
    return status


LINE = hub([A, B, C, D])


def commit(sha, parents, message):
    return {"sha": sha, "parents": [{"sha": p} for p in parents], "commit": {"message": message}}


class Pin(unittest.TestCase):
    def test_the_image_names_its_hub_commit(self):
        self.assertEqual(hf.pinned(f"registry.example/hub:sha-{A}\n"), A)

    def test_anything_else_is_refused(self):
        for bad in ["", f"hub:{A}", f"hub:sha-{A[:39]}", f"hub:sha-{A.upper()}", f"hub:sha-{A}x", "hub:latest"]:
            with self.assertRaises(RuntimeError, msg=bad) as e:
                hf.pinned(f"private.registry/{bad}")
            self.assertNotIn("private.registry", str(e.exception))


class Verdict(unittest.TestCase):
    def test_every_workflow_passed_with_the_required_ones_is_green(self):
        runs = [wf("ci.yml"), wf("backend.yml"), wf("backend-build.yml", conclusion="skipped")]
        self.assertEqual(hf.verdict(runs, NOW, NOW).state, "green")

    def test_a_failed_one_is_red_and_named(self):
        checks = hf.verdict([wf("ci.yml", conclusion="failure"), wf("backend.yml", status="in_progress", conclusion=None)],
                            NOW, NOW)
        self.assertEqual(checks.state, "red")
        self.assertIn("ci.yml ended failure: https://run/ci.yml/1", checks.detail)

    def test_cancelled_or_timed_out_is_red(self):
        for conclusion in ["cancelled", "timed_out", "action_required", "startup_failure"]:
            self.assertEqual(hf.verdict([wf("ci.yml", conclusion=conclusion), wf("backend.yml")], NOW, NOW).state, "red")

    def test_each_workflows_newest_run_counts(self):
        runs = [wf("ci.yml", conclusion="failure", created="2026-12-21T09:00:00Z", id_=1),
                wf("ci.yml", created="2026-12-21T10:00:00Z", id_=2), wf("backend.yml")]
        self.assertEqual(hf.verdict(runs, NOW, NOW).state, "green")
        runs = [wf("ci.yml", created="2026-12-21T09:00:00Z", id_=1),
                wf("ci.yml", status="queued", conclusion=None, created="2026-12-21T10:00:00Z", id_=2), wf("backend.yml")]
        self.assertEqual(hf.verdict(runs, NOW, NOW).state, "pending")

    def test_a_running_or_missing_required_one_waits(self):
        self.assertEqual(hf.verdict([wf("ci.yml", status="in_progress", conclusion=None), wf("backend.yml")], NOW, NOW),
                         hf.Checks("pending", "waiting for ci.yml"))
        self.assertEqual(hf.verdict([wf("ci.yml")], NOW - 60, NOW), hf.Checks("pending", "waiting for backend.yml"))
        self.assertEqual(hf.verdict([], NOW, NOW).state, "pending")

    def test_only_the_pull_requests_own_runs_count(self):
        runs = [wf("ci.yml"), wf("backend.yml"), wf("hub-follow.yml", status="in_progress", conclusion=None, event="workflow_run"),
                wf("ci.yml", conclusion="failure", created="2026-12-21T11:00:00Z", id_=2, event="workflow_dispatch")]
        self.assertEqual(hf.verdict(runs, NOW, NOW).state, "green")

    def test_a_required_one_that_never_started_is_red_after_an_hour(self):
        checks = hf.verdict([wf("ci.yml")], NOW - hf.START_MINUTES * 60 - 1, NOW)
        self.assertEqual(checks, hf.Checks("red", "backend.yml didn't start within 60 minutes"))


class Decide(unittest.TestCase):
    def test_a_pin_ahead_opens_one(self):
        self.assertEqual(hf.decide(A, C, None, None, LINE), (hf.Open(C),))

    def test_a_pin_level_behind_or_beside_does_nothing(self):
        for pin, stands in [(A, "identical"), ("0" * 40, "diverged")]:
            (step,) = hf.decide(A, pin, None, None, LINE)
            self.assertIsInstance(step, hf.Idle)
            self.assertIn(stands, step.why)
        (step,) = hf.decide(C, B, None, None, LINE)
        self.assertIn("behind", step.why)

    def test_a_pin_beside_hub_ref_is_attention(self):
        (step,) = hf.decide(A, "0" * 40, None, None, LINE)
        self.assertTrue(step.look)
        self.assertEqual(hf.outcome((step,)), (f"hub.ref isn't moved: {step.why}.", False))
        (step,) = hf.decide(C, B, None, None, LINE)
        self.assertFalse(step.look)

    def test_a_pin_a_person_closed_the_bump_to_is_held(self):
        (step,) = hf.decide(A, C, None, hf.Held(5, C), LINE)
        self.assertIsInstance(step, hf.Idle)
        self.assertIn("#5, moving hub.ref to cccccccc, was closed by hand: reopen it", step.why)
        self.assertEqual(hf.outcome((step,)), ("", False))

    def test_a_newer_pin_than_the_one_a_person_closed_opens_again(self):
        self.assertEqual(hf.decide(A, D, None, hf.Held(5, C), LINE), (hf.Open(D),))

    def test_a_held_pin_is_kept_when_the_follower_closes_its_own(self):
        close, rest = hf.decide(B, C, pull(target=C, base=A), hf.Held(5, C), LINE)
        self.assertIsInstance(close, hf.Close)
        self.assertIsInstance(rest, hf.Idle)

    def test_green_merges(self):
        self.assertEqual(hf.decide(A, B, pull(), None, LINE), (hf.Merge(pull()),))

    def test_green_merges_even_when_the_pin_moved_on(self):
        self.assertEqual(hf.decide(A, C, pull(), None, LINE), (hf.Merge(pull()),))

    def test_running_checks_wait_even_when_the_pin_moved_on(self):
        p = pull(checks=PENDING)
        self.assertEqual(hf.decide(A, C, p, None, LINE), (hf.Wait(p, "waiting for ci.yml"),))

    def test_red_takes_a_newer_pin(self):
        p = pull(checks=RED)
        self.assertEqual(hf.decide(A, C, p, None, LINE), (hf.Update(p, C),))

    def test_red_with_no_newer_pin_is_reported_once(self):
        (step,) = hf.decide(A, B, pull(checks=RED), None, LINE)
        self.assertIsInstance(step, hf.Report)
        self.assertIn("Desk's checks failed with hub bbbbbbbb: ci.yml ended failure", step.why)
        (step,) = hf.decide(A, B, pull(checks=RED, reported=True), None, LINE)
        self.assertIsInstance(step, hf.Wait)

    def test_one_cut_before_main_moved_hub_ref_is_closed_and_the_rest_decided_afresh(self):
        p = pull(target=B, base=A)
        close, *rest = hf.decide(B, C, p, None, LINE)
        self.assertIsInstance(close, hf.Close)
        self.assertIn("moved to bbbbbbbb", close.why)
        self.assertEqual(rest, [hf.Open(C)])
        close, rest = hf.decide(C, C, p, None, LINE)
        self.assertIsInstance(rest, hf.Idle)

    def test_one_the_pin_went_back_from_is_closed_never_merged(self):
        p = pull(target=C, base=A)
        close, rest = hf.decide(A, B, p, None, LINE)
        self.assertIsInstance(close, hf.Close)
        self.assertIn("doesn't lead on from", close.why)
        self.assertEqual(rest, hf.Open(B))
        close, rest = hf.decide(A, A, p, None, LINE)
        self.assertIsInstance(rest, hf.Idle)

    def test_one_the_pin_went_back_from_is_closed_red_or_running(self):
        for checks in [RED, PENDING]:
            close, rest = hf.decide(A, B, pull(target=C, checks=checks), None, LINE)
            self.assertIsInstance(close, hf.Close)
            self.assertEqual(rest, hf.Open(B))

    def test_one_the_pin_went_beside_is_closed(self):
        close, rest = hf.decide(A, "0" * 40, pull(target=C), None, LINE)
        self.assertIsInstance(close, hf.Close)
        self.assertTrue(rest.look)

    def test_one_that_changes_more_than_hub_ref_is_reported_not_merged(self):
        (step,) = hf.decide(A, B, pull(only_hub=False), None, LINE)
        self.assertIsInstance(step, hf.Report)
        self.assertIn("more than hub.ref", step.why)
        (step,) = hf.decide(A, B, pull(only_hub=False, reported=True), None, LINE)
        self.assertIsInstance(step, hf.Wait)


class HeldPull(unittest.TestCase):
    def held(self, closed, said=()):
        with mock.patch.object(hf, "pulls", return_value=closed), mock.patch.object(
            hf, "comments", return_value=list(said)
        ), mock.patch.object(hf, "file_at", return_value=f"{C}\n"):
            return hf.held_pull("o/r")

    def test_one_a_person_closed_holds_its_hub(self):
        self.assertEqual(self.held([{"number": 5, "merged_at": None, "head": {"sha": D}}]), hf.Held(5, C))

    def test_one_the_follower_closed_or_merged_holds_nothing(self):
        closed = [{"number": 5, "merged_at": None, "head": {"sha": D}}]
        self.assertIsNone(self.held(closed, [f"Closed: hub.ref on main moved.\n\n{hf.CLOSED}"]))
        self.assertIsNone(self.held([{**closed[0], "merged_at": "2026-12-21T10:00:00Z"}]))
        self.assertIsNone(self.held([]))


class Outcome(unittest.TestCase):
    def test_a_report_is_attention(self):
        attention, again = hf.outcome((hf.Report(pull(), "red"),))
        self.assertEqual(attention, "The hub.ref bump https://pr/7 needs a look: red.")
        self.assertFalse(again)

    def test_an_open_pull_request_leaves_the_issue_as_it_is(self):
        for last in [hf.Open(B), hf.Update(pull(), C), hf.Wait(pull(), "running")]:
            self.assertEqual(hf.outcome((hf.Close(pull(), "x"), last)), ("", True))

    def test_caught_up_or_merged_closes_it(self):
        for last in [hf.Idle("level"), hf.Merge(pull())]:
            self.assertEqual(hf.outcome((last,)), ("", False))


class HubLine(unittest.TestCase):
    COMMITS = (
        commit(B, [A, "x" * 40], "Merge pull request #12 from driftwerk/one\n\nThe first change (DW-1)"),
        commit("x" * 40, [A], "A commit inside the first pull request"),
        commit(C, [B], "A squashed change (#13)"),
        commit(D, [C], "A commit straight to main"),
    )

    def test_it_walks_the_first_parents_newest_first(self):
        self.assertEqual([c["sha"] for c in hf.first_parent(self.COMMITS, A, D)], [D, C, B])

    def test_it_stops_where_the_listed_commits_run_out(self):
        self.assertEqual([c["sha"] for c in hf.first_parent(self.COMMITS[2:], A, D)], [D, C])

    def test_each_names_its_pull_request(self):
        merges = [hf.merged(c) for c in hf.first_parent(self.COMMITS, A, D)]
        self.assertEqual(merges, [(None, "A commit straight to main"), (13, "A squashed change"), (12, "The first change (DW-1)")])
        self.assertEqual(hf.merged(commit(B, [A], "Merge pull request #5 from o/b")), (5, "Merge pull request #5 from o/b"))

    def test_the_listing_links_them_and_caps_its_length(self):
        text = hf.listing([(12, "The first change", B), (None, "Straight to main", C)])
        self.assertEqual(text, f"- The first change ({hf.HUB_REPO}#12)\n- Straight to main (cccccccc)")
        long = hf.listing([(n, f"change {n}", A) for n in range(hf.LISTED + 5)]).splitlines()
        self.assertEqual(len(long), hf.LISTED + 1)
        self.assertEqual(long[-1], "- and 5 more")
        self.assertEqual(hf.listing([]), "- (none listed)")

    def test_the_commit_and_the_body_say_what_moves(self):
        line = [(12, "The first change", B)]
        self.assertTrue(hf.message(A, B, line).startswith("Desk ships hub bbbbbbbb: the hub Driftwerk runs\n\n"))
        text = hf.body(A, B, line, "https://run/1")
        self.assertIn(f"https://github.com/{hf.HUB_REPO}/compare/{A}...{B}", text)
        self.assertIn("- The first change", text)
        self.assertIn("https://run/1", text)


class Token(unittest.TestCase):
    def test_without_it_it_skips_with_a_notice_and_reads_nothing(self):
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"GH_TOKEN": " "}, clear=True), mock.patch.object(
            hf, "follow"
        ) as follow, redirect_stdout(out):
            self.assertEqual(hf.main(), 0)
        follow.assert_not_called()
        self.assertIn("::notice::Hub follow: skipped, HUB_FOLLOW_TOKEN isn't set", out.getvalue())
        self.assertIn("again=true", out.getvalue())

    def test_a_failure_is_its_reason_as_attention(self):
        out = io.StringIO()
        with mock.patch.dict(os.environ, {"GH_TOKEN": "t"}, clear=True), mock.patch.object(
            hf, "follow", side_effect=RuntimeError("2 open pull requests on hub-follow: close all but one")
        ), redirect_stdout(out):
            self.assertEqual(hf.main(), 1)
        self.assertIn("attention=2 open pull requests on hub-follow: close all but one\nagain=false", out.getvalue())


if __name__ == "__main__":
    unittest.main()
