#!/usr/bin/env python3
"""weekly_stable.py's decisions: which nightly is promoted, the version, the skips, the notes."""

import datetime
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import weekly_stable as ws  # noqa: E402

A = "a" * 40
B = "b" * 40
C = "c" * 40
S = "5" * 40
H = "e" * 40
NOW = datetime.datetime(2026, 12, 14, 5, 0, tzinfo=datetime.timezone.utc)


def release(tag, published, prerelease=True, draft=False, commit=None):
    return {"tag_name": tag, "prerelease": prerelease, "draft": draft, "published_at": published,
            "target_commitish": commit if commit is not None else A, "html_url": f"https://r/{tag}"}


def nightly_at(version, hours_ago, commit=A):
    return {"version": version, "commit": commit, "published": NOW - datetime.timedelta(hours=hours_ago),
            "url": f"https://r/v{version}"}


def facts(issues=(), feed=None, ancestors=((S, A), (S, B), (S, C)), ci=(A, B, C), hub=H, built=(A, B, C)):
    return ws.Facts(NOW, "0.2.11", S, list(issues), feed,
                    lambda a, b: a == b or (a, b) in ancestors, lambda sha: sha in ci, lambda sha: hub,
                    lambda sha: sha in built)


class Versions(unittest.TestCase):
    def test_the_next_patch_is_a_plain_stable_version(self):
        self.assertEqual(ws.dotted(ws.next_patch((0, 2, 11))), "0.2.12")
        self.assertIsNotNone(ws.nightly.stable_version("v" + ws.dotted(ws.next_patch((0, 2, 11)))))

    def test_the_latest_stable_is_the_highest_published_one(self):
        releases = [
            release("v0.2.10", "2026-11-17T12:00:00Z", prerelease=False),
            release("v0.2.11", "2026-11-21T00:21:11Z", prerelease=False),
            release("v0.2.12", "2026-12-01T00:00:00Z", prerelease=False, draft=True),
            release("v0.2.12-nightly.20261207.67", "2026-12-07T04:30:42Z"),
            release("nightly", "2026-11-20T00:00:00Z"),
        ]
        self.assertEqual(ws.latest_stable_release(releases)["tag_name"], "v0.2.11")
        with self.assertRaises(RuntimeError):
            ws.latest_stable_release(releases[3:])


class Nightlies(unittest.TestCase):
    def test_the_next_patchs_published_nightlies_newest_first(self):
        releases = [
            release("v0.2.12-nightly.20261206.63", "2026-12-06T09:50:18Z"),
            release("v0.2.12-nightly.20261207.9", "2026-12-07T01:00:00Z"),
            release("v0.2.12-nightly.20261207.67", "2026-12-07T04:30:42Z"),
            release("v0.2.11-nightly.20261120.5", "2026-11-20T04:00:00Z"),
            release("v0.2.12-nightly.20261208.80", None),
            release("v0.2.12-nightly.20261208.81", "2026-12-08T04:00:00Z", draft=True),
            release("v0.2.12", "2026-12-08T04:00:00Z", prerelease=False),
            release("nightly", "2026-11-20T00:00:00Z"),
            release("deps-intel-memory-vellev-c68c9736", "2026-11-19T00:00:00Z"),
        ]
        found = ws.nightlies(releases, (0, 2, 12))
        self.assertEqual([n["version"] for n in found],
                         ["0.2.12-nightly.20261207.67", "0.2.12-nightly.20261207.9", "0.2.12-nightly.20261206.63"])
        self.assertEqual(found[0]["commit"], A)
        self.assertEqual(found[0]["published"], datetime.datetime(2026, 12, 7, 4, 30, 42, tzinfo=datetime.timezone.utc))


class Refusal(unittest.TestCase):
    def test_a_soaked_green_nightly_with_something_new_is_promoted(self):
        self.assertIsNone(ws.refusal(nightly_at("0.2.12-nightly.20261212.90", 48), facts()))

    def test_one_out_for_less_than_a_day_is_still_soaking(self):
        kind, why = ws.refusal(nightly_at("0.2.12-nightly.20261213.95", 23), facts())
        self.assertEqual(kind, ws.WAITING)
        self.assertIn("23 hours of 24", why)

    def test_its_commit_must_be_newer_than_the_latest_stables(self):
        self.assertEqual(ws.refusal(nightly_at("x", 48, commit=S), facts())[0], ws.NOTHING_NEW)
        behind = facts(ancestors=((A, S),))
        self.assertEqual(ws.refusal(nightly_at("x", 48), behind)[0], ws.NOTHING_NEW)
        diverged = facts(ancestors=())
        kind, why = ws.refusal(nightly_at("x", 48), diverged)
        self.assertEqual(kind, ws.REFUSED)
        self.assertIn("doesn't lead on", why)

    def test_one_built_before_the_release_build_changed_waits_for_a_later_nightly(self):
        kind, why = ws.refusal(nightly_at("x", 48), facts(built=()))
        self.assertEqual(kind, ws.WAITING)
        self.assertIn("release build (release.yml, backend-build.yml) changed since aaaaaaaa", why)

    def test_its_tag_must_name_a_commit(self):
        kind, why = ws.refusal(nightly_at("x", 48, commit="main"), facts())
        self.assertEqual(kind, ws.REFUSED)
        self.assertIn("names no Desk commit", why)

    def test_an_issue_opened_since_it_and_still_open_refuses_it(self):
        n = nightly_at("x", 48)
        since = {"url": "https://i/1", "createdAt": (NOW - datetime.timedelta(hours=10)).isoformat()}
        before = {"url": "https://i/2", "createdAt": (NOW - datetime.timedelta(hours=72)).isoformat()}
        self.assertEqual(ws.refusal(n, facts(issues=[since])), (ws.REFUSED, "https://i/1 (labelled nightly) has been open since it"))
        self.assertIsNone(ws.refusal(n, facts(issues=[before])))

    def test_desks_ci_must_have_passed_at_its_commit(self):
        kind, why = ws.refusal(nightly_at("x", 48), facts(ci=()))
        self.assertEqual(kind, ws.REFUSED)
        self.assertIn("CI didn't pass", why)

    def test_the_feeds_nightly_must_have_been_built_from_its_commit_and_hub_ref(self):
        n = nightly_at("0.2.12-nightly.20261212.90", 48)
        self.assertIsNone(ws.refusal(n, facts(feed={"version": n["version"], "desk_commit": A, "hub_ref": H})))
        self.assertIn("built from", ws.refusal(n, facts(feed={"version": n["version"], "desk_commit": B, "hub_ref": H}))[1])
        self.assertIn("built with hub", ws.refusal(n, facts(feed={"version": n["version"], "desk_commit": A, "hub_ref": B}))[1])
        self.assertIsNone(ws.refusal(n, facts(feed={"version": "another", "desk_commit": B, "hub_ref": B})))
        self.assertIsNone(ws.refusal(n, facts(feed=None)))

    def test_checks_that_reach_github_are_asked_only_as_far_as_they_get(self):
        asked = []
        f = facts()._replace(ci_passed=lambda sha: asked.append(sha) or True)
        ws.refusal(nightly_at("x", 2), f)
        self.assertEqual(asked, [])


class Pick(unittest.TestCase):
    def test_the_newest_that_qualifies_and_those_passed_over(self):
        young, old, older = (nightly_at("3", 5, C), nightly_at("2", 30, B), nightly_at("1", 60, A))
        chosen, refused = ws.pick([young, old, older], lambda n: ws.refusal(n, facts()))
        self.assertEqual(chosen, old)
        self.assertEqual([n["version"] for n, _ in refused], ["3"])

    def test_none_qualifying_says_why_each_was_refused(self):
        chosen, refused = ws.pick([nightly_at("2", 5, B), nightly_at("1", 60, A)], lambda n: ws.refusal(n, facts(ci=(B,))))
        self.assertIsNone(chosen)
        self.assertEqual([kind for _, (kind, _) in refused], [ws.WAITING, ws.REFUSED])


class NoPick(unittest.TestCase):
    def test_nothing_new_closes_the_issue_quietly(self):
        skip = ws.no_pick([(nightly_at("1", 60, S), (ws.NOTHING_NEW, "no newer"))], "0.2.11")
        self.assertIn("nothing new since Desk 0.2.11", str(skip))
        self.assertFalse(skip.attention)
        self.assertFalse(skip.again)

    def test_no_nightly_at_all_since_the_stable_waits_and_leaves_the_issue(self):
        skip = ws.no_pick([], "0.2.11")
        self.assertIn("no nightly built since Desk 0.2.11", str(skip))
        self.assertFalse(skip.attention)
        self.assertTrue(skip.again)

    def test_only_soaking_waits_and_misses_the_week_on_its_last_try(self):
        skip = ws.no_pick([(nightly_at("2", 5), (ws.WAITING, "out for 5 hours of 24")),
                           (nightly_at("1", 60, S), (ws.NOTHING_NEW, "no newer"))], "0.2.11")
        self.assertIn("2: out for 5 hours of 24", str(skip))
        self.assertIsInstance(skip, ws.Wait)
        self.assertFalse(ws.missed(skip, last_try=False))
        self.assertTrue(ws.missed(skip, last_try=True))

    def test_only_a_wait_misses_the_week(self):
        self.assertFalse(ws.missed(ws.no_pick([], "0.2.11"), last_try=True))
        self.assertFalse(ws.missed(ws.Skip("already out", again=True), last_try=True))
        self.assertTrue(ws.missed(ws.Skip("refused", attention=True), last_try=False))

    def test_a_refused_nightly_asks_for_a_person(self):
        skip = ws.no_pick([(nightly_at("2", 5), (ws.WAITING, "soaking")),
                           (nightly_at("1", 60), (ws.REFUSED, "CI red"))], "0.2.11")
        self.assertTrue(skip.attention)
        self.assertFalse(skip.again)
        self.assertIn("1: CI red", str(skip))

    def test_past_five_the_older_are_counted_not_listed(self):
        refused = [(nightly_at(str(i), 60), (ws.REFUSED, f"why {i}")) for i in range(7)]
        text = str(ws.no_pick(refused, "0.2.11"))
        self.assertIn("4: why 4; and 2 older)", text)
        self.assertNotIn("why 5", text)


class Week(unittest.TestCase):
    def test_a_later_try_skips_once_this_weeks_stable_is_out(self):
        monday = datetime.datetime(2026, 12, 14, 0, 0, tzinfo=datetime.timezone.utc)
        later = datetime.datetime(2026, 12, 14, 13, 0, tzinfo=datetime.timezone.utc)
        self.assertTrue(ws.released_this_week(monday + datetime.timedelta(hours=5), later))
        self.assertTrue(ws.released_this_week(monday, later))
        self.assertFalse(ws.released_this_week(monday - datetime.timedelta(seconds=1), later))
        sunday = datetime.datetime(2026, 12, 20, 23, 0, tzinfo=datetime.timezone.utc)
        self.assertTrue(ws.released_this_week(monday, sunday))


class Notes(unittest.TestCase):
    def test_they_list_the_pull_requests_merged_since_the_latest_stable(self):
        subjects = [
            "Dialogs sit centred in the window (#352)",
            "Desk ships hub cccccccc: the newest hub whose checks passed, for tonight's nightly",
            "Merge branch 'main' into x",
            "Desk ships hub da7efd8e: live turn card (#437)",
        ]
        self.assertEqual(ws.pull_requests(subjects),
                         ["Dialogs sit centred in the window (#352)", "Desk ships hub da7efd8e: live turn card (#437)"])

    def test_they_say_which_nightly_it_is_and_what_it_ships(self):
        n = nightly_at("0.2.12-nightly.20261207.67", 48)
        text = ws.notes("0.2.12", n, "0.2.11", ["Dialogs sit centred in the window (#352)"], H, B, "o/r")
        self.assertTrue(text.startswith("Desk 0.2.12 is nightly 0.2.12-nightly.20261207.67, which Desks on Nightly have run since 12 Dec 2026."))
        self.assertIn("## Changes since Desk 0.2.11", text)
        self.assertIn("- Dialogs sit centred in the window (#352)", text)
        self.assertIn(f"https://github.com/driftwerk/workforce/commit/{H}", text)
        self.assertIn(f"https://github.com/driftwerk/vellev/commit/{B}", text)
        self.assertIn(f"Built from https://github.com/o/r/commit/{A}.", text)
        self.assertIn("No pull requests merged", ws.notes("0.2.12", n, "0.2.11", [], H, B, "o/r"))


class Hold(unittest.TestCase):
    def test_a_release_or_a_nightly_under_way_holds_the_week_without_a_person(self):
        asked = []

        def running(repo, workflows):
            asked.append(workflows)
            return "https://run"

        with mock.patch.object(ws.nightly, "release_running", running):
            with self.assertRaises(ws.Skip) as e:
                ws.hold("o/r")
        self.assertEqual(asked, [("release.yml", "nightly.yml")])
        self.assertIsInstance(e.exception, ws.Wait)
        self.assertFalse(e.exception.attention)
        with mock.patch.object(ws.nightly, "release_running", lambda repo, workflows: None):
            ws.hold("o/r")


class Plan(unittest.TestCase):
    """The plan as a whole, GitHub and git stood in for."""

    releases = [
        release("v0.2.12-nightly.20261213.95", "2026-12-13T07:50:00Z", commit=C),
        release("v0.2.12-nightly.20261212.90", "2026-12-12T04:30:00Z", commit=B),
        release("v0.2.12-nightly.20261211.85", "2026-12-11T04:30:00Z", commit=A),
        release("v0.2.11", "2026-11-21T00:21:11Z", prerelease=False, commit="main"),
    ]

    def plan(self, event="schedule", dry="false", branch="main", releases=None, stable_published=None,
             last_try="false", built=lambda sha: True):
        releases = [dict(r) for r in (releases or self.releases)]
        if stable_published:
            releases[-1]["published_at"] = stable_published
        written = {}

        def git(*args, check=True):
            if args[0] == "rev-list":
                return S
            if args[0] == "show":
                return {"hub.ref": H, "vellev.ref": A}[args[1].split(":")[1]]
            if args[0] == "log":
                return "Dialogs sit centred in the window (#352)\nDesk ships hub cccccccc: tonight's bump"
            raise AssertionError(args)

        env = {"GITHUB_REPOSITORY": "o/r", "DRY_RUN": dry, "GITHUB_REF_NAME": branch, "DEFAULT_BRANCH": "main",
               "GITHUB_EVENT_NAME": event, "LAST_TRY": last_try}
        with mock.patch.dict(os.environ, env, clear=False), \
             mock.patch.dict(os.environ, {"RELEASES_REPO": "", "GITHUB_OUTPUT": "", "GITHUB_STEP_SUMMARY": ""}), \
             mock.patch.object(ws, "hold", lambda repo: None), \
             mock.patch.object(ws, "gh_api", lambda path: releases), \
             mock.patch.object(ws, "git", git), \
             mock.patch.object(ws, "is_ancestor", lambda a, b: a == b or (a, b) in ((S, A), (S, B), (S, C))), \
             mock.patch.object(ws, "ci_passed", lambda repo: lambda sha: sha in (A, B)), \
             mock.patch.object(ws, "same_build", built), \
             mock.patch.object(ws, "open_nightly_issues", lambda repo: []), \
             mock.patch.object(ws.nightly, "feed", lambda repo: {"version": "0.2.12-nightly.20261213.95"}), \
             mock.patch.object(ws, "output", lambda **kw: written.update(kw)), \
             mock.patch.object(ws, "summary", lambda text: written.update(summary=text)), \
             mock.patch.object(ws.datetime, "datetime", wraps=datetime.datetime) as clock, \
             mock.patch("builtins.open", mock.mock_open(read_data="notes")) as opened, \
             mock.patch.object(ws.os, "makedirs"):
            clock.now.return_value = NOW
            ws.main()
        handle = opened()
        written["notes"] = "".join(c.args[0] for c in handle.write.call_args_list)
        return written

    def test_the_newest_soaked_nightly_is_promoted_as_the_next_patch(self):
        out = self.plan()
        self.assertEqual((out["build"], out["version"], out["ref"]), ("true", "0.2.12", B))
        self.assertIn("0.2.12-nightly.20261213.95: out for 21 hours of 24", out["summary"])
        self.assertIn("- Dialogs sit centred in the window (#352)", out["notes"])
        self.assertNotIn("tonight's bump", out["notes"])

    def test_a_later_try_once_this_weeks_stable_is_out_skips_and_leaves_the_issue(self):
        out = self.plan(stable_published="2026-12-14T04:00:00Z")
        self.assertEqual((out["build"], out["again"]), ("false", "true"))
        self.assertIn("already out", out["reason"])
        self.assertEqual(self.plan(event="workflow_dispatch", dry="true", branch="x",
                                   stable_published="2026-12-14T04:00:00Z")["build"], "true")

    def test_a_week_that_only_waits_asks_for_a_person_on_its_last_try(self):
        waiting = self.plan(built=lambda sha: False)
        self.assertEqual((waiting["build"], waiting["attention"], waiting["again"]), ("false", "", "true"))
        missed = self.plan(built=lambda sha: False, last_try="true")
        self.assertEqual((missed["build"], missed["again"]), ("false", "false"))
        self.assertIn("No stable release this week: no nightly qualifies", missed["attention"])
        self.assertIn("the release build (release.yml, backend-build.yml) changed", missed["attention"])

    def test_the_last_try_of_a_week_already_out_leaves_the_issue(self):
        out = self.plan(stable_published="2026-12-14T04:00:00Z", last_try="true")
        self.assertEqual((out["attention"], out["again"]), ("", "true"))

    def test_a_real_release_is_from_main_only(self):
        with self.assertRaises(RuntimeError):
            self.plan(event="workflow_dispatch", branch="dw-836-weekly-stable")

    def test_with_nothing_newer_than_the_stable_nothing_is_built(self):
        out = self.plan(releases=[release("v0.2.12-nightly.20261212.90", "2026-12-12T04:30:00Z", commit=S),
                                  self.releases[-1]])
        self.assertEqual(out["build"], "false")
        self.assertIn("nothing new since Desk 0.2.11", out["reason"])


if __name__ == "__main__":
    unittest.main()
