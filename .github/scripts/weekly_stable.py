#!/usr/bin/env python3
"""Plans this week's stable release of Desk (weekly-stable.yml): the newest nightly that has
soaked, promoted as the next patch, or why there is none.

In order:
  1. Skips while a release or a nightly that will publish is running. A scheduled try once
     this week's stable is out skips too.
  2. Takes the nightlies built since the latest stable (the next patch's), newest first, and
     promotes the first that:
     - names the Desk commit it was built from (its tag points there);
     - has something new: its commit leads on from the latest stable's;
     - is built as it was: release.yml and backend-build.yml are as they were at its commit;
     - has soaked: Desks on Nightly have had it for SOAK_HOURS (24) since it was published;
     - has no issue labelled `nightly` opened since it and still open;
     - passed Desk's CI at that exact commit;
     - when it is the nightly feed's, was built with that commit's own hub.ref.
     The build is that commit as it is, so its hub.ref and vellev.ref are the nightly's.
  3. The version: the latest stable's next patch, a plain major.minor.patch.
  4. The notes: the pull requests merged since the latest stable (their squash commits'
     subjects).

Writes `build`, `version`, `ref`, `reason`, `attention` and `again` to $GITHUB_OUTPUT, the
notes to notes/notes.md, and what it decided to the job summary. `again` leaves the weekly
issue as it is: a later try of a week already out, no nightly yet, or a skip that waits (a
run under way, a nightly still soaking or built before the release build changed) on any
try but the week's last (LAST_TRY). `attention` opens it: a nightly refused for its CI, an
open issue or its commit, or a wait on the last try, which misses the week.
"""

import datetime
import json
import os
import re
import sys
from typing import Callable, NamedTuple

import nightly
from nightly import SHA, Skip, gh_api, git, output, run, short, summary

NIGHTLY_WORKFLOW = "nightly.yml"
SOAK = datetime.timedelta(hours=int(os.environ.get("SOAK_HOURS", "24")))
LISTED = 5
PULL_REQUEST = re.compile(r"\(#\d+\)$")
HUB_REPO = nightly.HUB_REPO
# What builds a release: a nightly is promoted only when these are as they were at its commit,
# so the stable is built as the nightly was (a newer release.yml can run scripts it lacks).
RELEASE_BUILD = (".github/workflows/release.yml", ".github/workflows/backend-build.yml")
VELLEV_REPO = "driftwerk/vellev"

# How a nightly was refused: `waiting` passes once a later nightly has soaked, and only
# `refused` asks for a person.
NOTHING_NEW, WAITING, REFUSED = "nothing new", "waiting", "refused"


class Wait(Skip):
    """A skip that a later try of the week may get past; on the last, the week is missed."""

    def __init__(self, reason):
        super().__init__(reason, again=True)


def missed(skip, last_try):
    """Whether `skip` misses the week and asks for a person."""
    return skip.attention or (last_try and isinstance(skip, Wait))


class Facts(NamedTuple):
    """What a nightly is checked against. The callables reach git or GitHub, and are asked
    only as far as a nightly's checks get."""

    now: datetime.datetime
    stable: str
    stable_commit: str
    open_issues: list
    feed: dict
    is_ancestor: Callable[[str, str], bool]
    ci_passed: Callable[[str], bool]
    hub_ref: Callable[[str], str]
    same_build: Callable[[str], bool]


# ── Pure parts (test_weekly_stable.py) ─────────────────────────────────────


def moment(text):
    return datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))


def hours(delta):
    return int(delta.total_seconds() // 3600)


def dotted(version):
    return ".".join(map(str, version))


def next_patch(stable):
    major, minor, patch = stable
    return major, minor, patch + 1


def latest_stable_release(releases):
    """The published stable release with the highest version."""
    stables = [r for r in releases if not r["prerelease"] and not r["draft"] and nightly.stable_version(r["tag_name"])]
    if not stables:
        raise RuntimeError("no stable release to promote a nightly after")
    return max(stables, key=lambda r: nightly.stable_version(r["tag_name"]))


def nightlies(releases, base):
    """The published nightlies of the `base` version (major, minor, patch), newest first: what
    Desks on Nightly have run since the latest stable."""
    found = [
        {
            "version": r["tag_name"][1:],
            "commit": r.get("target_commitish") or "",
            "published": moment(r["published_at"]),
            "url": r["html_url"],
        }
        for r in releases
        if r["prerelease"] and not r["draft"] and r.get("published_at") and r["tag_name"].startswith("v")
        and (nightly.nightly_key(r["tag_name"][1:]) or ())[:3] == base
    ]
    return sorted(found, key=lambda n: nightly.nightly_key(n["version"]), reverse=True)


def released_this_week(published, now):
    """The latest stable came out this week (since Monday 00:00 UTC)."""
    monday = datetime.datetime.combine(now.date() - datetime.timedelta(days=now.weekday()), datetime.time(),
                                       datetime.timezone.utc)
    return published >= monday


def feed_disagrees(n, facts):
    """The refusal when the nightly feed, being this nightly's, says it was built otherwise."""
    feed = facts.feed or {}
    if feed.get("version") != n["version"]:
        return None
    if feed.get("desk_commit") != n["commit"]:
        return REFUSED, f"the nightly feed has it built from {feed.get('desk_commit') or 'no commit'}, not {short(n['commit'])}"
    hub = facts.hub_ref(n["commit"])
    if feed.get("hub_ref") != hub:
        return REFUSED, f"the nightly feed has it built with hub {feed.get('hub_ref') or 'none'}, not hub.ref's {short(hub)}"
    return None


def refusal(n, facts):
    """Why nightly `n` can't be this week's stable, as (kind, reason), or None."""
    checks = (
        lambda: None if SHA.match(n["commit"]) else (REFUSED, f"its tag names no Desk commit ({n['commit'] or 'none'})"),
        lambda: (NOTHING_NEW, f"{short(n['commit'])} is no newer than Desk {facts.stable}")
        if facts.is_ancestor(n["commit"], facts.stable_commit) else None,
        lambda: None if facts.is_ancestor(facts.stable_commit, n["commit"])
        else (REFUSED, f"{short(n['commit'])} doesn't lead on from Desk {facts.stable}'s {short(facts.stable_commit)}"),
        lambda: None if facts.same_build(n["commit"])
        else (WAITING, f"the release build ({', '.join(f.rsplit('/', 1)[1] for f in RELEASE_BUILD)}) changed since {short(n['commit'])}"),
        lambda: None if facts.now - n["published"] >= SOAK
        else (WAITING, f"out for {hours(facts.now - n['published'])} hours of {hours(SOAK)}"),
        lambda: next(((REFUSED, f"{i['url']} (labelled nightly) has been open since it")
                      for i in facts.open_issues if moment(i["createdAt"]) >= n["published"]), None),
        lambda: None if facts.ci_passed(n["commit"]) else (REFUSED, f"Desk's CI didn't pass at {short(n['commit'])}"),
        lambda: feed_disagrees(n, facts),
    )
    return next(filter(None, (check() for check in checks)), None)


def pick(candidates, refuse):
    """The first of `candidates` that `refuse` passes, and the refusals of those before it."""
    refused = []
    for n in candidates:
        why = refuse(n)
        if not why:
            return n, refused
        refused.append((n, why))
    return None, refused


def no_pick(refused, stable):
    """The skip when no nightly qualifies."""
    if not refused:
        return Skip(f"no nightly built since Desk {stable}", again=True)
    kinds = {kind for _, (kind, _) in refused}
    if kinds == {NOTHING_NEW}:
        return Skip(f"nothing new since Desk {stable}: no nightly built since has a newer commit")
    listed = "; ".join(f"{n['version']}: {why}" for n, (_, why) in refused[:LISTED])
    more = f"; and {len(refused) - LISTED} older" if len(refused) > LISTED else ""
    reason = f"no nightly qualifies ({listed}{more})"
    return Skip(reason, attention=True) if REFUSED in kinds else Wait(reason)


def pull_requests(subjects):
    """The pull requests among first-parent commit subjects (a squash merge's ends in (#N))."""
    return [s for s in subjects if PULL_REQUEST.search(s)]


def notes(version, n, stable, changes, hub, vellev, repo):
    """The stable release's notes, in Markdown."""
    out = [
        f"Desk {version} is nightly {n['version']}, which Desks on Nightly have run since "
        f"{n['published'].day} {n['published']:%b %Y}.",
        "",
        f"## Changes since Desk {stable}",
        "",
    ]
    out += [f"- {c}" for c in changes] or ["- No pull requests merged."]
    out += [
        "",
        f"Hub [{short(hub)}](https://github.com/{HUB_REPO}/commit/{hub}), memory store "
        f"[{short(vellev)}](https://github.com/{VELLEV_REPO}/commit/{vellev}).",
        "",
        f"Built from https://github.com/{repo}/commit/{n['commit']}.",
    ]
    return "\n".join(out) + "\n"


# ── GitHub and git ─────────────────────────────────────────────────────────


def hold(repo):
    """Skip while a release or a nightly that will publish is under way."""
    running = nightly.release_running(repo, (nightly.RELEASE, NIGHTLY_WORKFLOW))
    if running:
        raise Wait(f"a release or a nightly is running: {running}")


def is_ancestor(a, b):
    return run(["git", "merge-base", "--is-ancestor", a, b], check=False).returncode == 0


def same_build(sha):
    return run(["git", "diff", "--quiet", sha, "HEAD", "--", *RELEASE_BUILD], check=False).returncode == 0


def ci_passed(repo):
    def passed(sha):
        latest = nightly.newest_run(nightly.ci_runs(repo, sha))
        return bool(latest) and latest["status"] == "completed" and latest["conclusion"] == "success"
    return passed


def ref_at(sha, name):
    return git("show", f"{sha}:{name}").strip()


def open_nightly_issues(repo):
    listed = run(["gh", "issue", "list", "--repo", repo, "--label", "nightly", "--state", "open",
                  "--json", "url,createdAt", "--limit", "200"])
    return json.loads(listed.stdout or "[]")


def plan():
    repo = os.environ["GITHUB_REPOSITORY"]
    releases_repo = os.environ.get("RELEASES_REPO") or repo
    dry = os.environ.get("DRY_RUN") == "true"
    branch = os.environ.get("GITHUB_REF_NAME", "")
    default = os.environ.get("DEFAULT_BRANCH") or "main"
    if not dry and branch != default:
        raise RuntimeError(f"a stable release is published from {default} only; this run is on {branch}: use dry_run")
    if releases_repo != repo:
        raise RuntimeError(f"nightlies on {releases_repo} aren't tagged at their Desk commits; the weekly stable "
                           f"promotes from releases kept in {repo} only")

    hold(repo)

    # Every page: nightlies come many a day, and the latest stable may be past the first.
    releases = []
    for page in range(1, 21):
        found = gh_api(f"repos/{repo}/releases?per_page=100&page={page}") or []
        releases += found
        if len(found) < 100:
            break
    latest = latest_stable_release(releases)
    stable_v = nightly.stable_version(latest["tag_name"])
    stable = dotted(stable_v)
    now = datetime.datetime.now(datetime.timezone.utc)
    if os.environ.get("GITHUB_EVENT_NAME") == "schedule" and released_this_week(moment(latest["published_at"]), now):
        raise Skip(f"this week's stable, Desk {stable}, is already out", again=True)

    stable_commit = git("rev-list", "-n1", latest["tag_name"])
    base = next_patch(stable_v)
    facts = Facts(now, stable, stable_commit, open_nightly_issues(repo), nightly.feed(releases_repo),
                  is_ancestor, ci_passed(repo), lambda sha: ref_at(sha, "hub.ref"), same_build)
    chosen, refused = pick(nightlies(releases, base), lambda n: refusal(n, facts))
    if not chosen:
        raise no_pick(refused, stable)

    version = dotted(base)
    sha = chosen["commit"]
    subjects = git("log", "--first-parent", "--format=%s", f"{stable_commit}..{sha}").splitlines()
    os.makedirs("notes", exist_ok=True)
    with open("notes/notes.md", "w") as f:
        f.write(notes(version, chosen, stable, pull_requests(subjects), ref_at(sha, "hub.ref"),
                      ref_at(sha, "vellev.ref"), repo))

    hold(repo)
    output(build="true", version=version, ref=sha, reason="", attention="", again="false")
    passed_over = "".join(f"- {n['version']}: {why}\n" for n, (_, why) in refused)
    summary(f"### Stable {version}{' (dry run)' if dry else ''}\n\n"
            f"Promotes nightly [{chosen['version']}]({chosen['url']}), Desk {short(sha)}.\n\n"
            + (f"Newer nightlies passed over:\n\n{passed_over}\n" if passed_over else "")
            + open("notes/notes.md").read())


def main():
    try:
        plan()
    except Skip as e:
        attention = missed(e, os.environ.get("LAST_TRY") == "true")
        output(build="false", version="", ref="", reason=str(e),
               attention=f"No stable release this week: {e}." if attention else "",
               again=str(e.again and not attention).lower())
        summary(f"### No stable release this week\n\n{e}.")
        print(f"::notice::No stable release this week: {e}")


if __name__ == "__main__":
    sys.exit(main())
