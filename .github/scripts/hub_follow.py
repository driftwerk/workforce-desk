#!/usr/bin/env python3
"""Keeps hub.ref on the hub Driftwerk runs (hub-follow.yml), one pull request at a time.

In order:
  1. Skips, with a notice, when HUB_FOLLOW_TOKEN isn't set (docs/RELEASING.md says how).
  2. Reads the hub Driftwerk has pinned and deployed: driftwerk/infra's workforce/hub.image,
     `<image>:sha-<hub commit>`, which infra moves only to green, published hub merges.
  3. Reads hub.ref on main, and the open pull request on the `hub-follow` branch, if any.
  4. Decides one thing to do (`decide`):
     - a pull request cut from a main whose hub.ref has moved since is closed, and the
       rest is decided as if there were none;
     - with none, one is opened when the pin is strictly ahead of hub.ref on the hub
       (never behind or beside it, a pin beside it reported), listing the hub pull requests
       merged in between, unless a person closed the last one, for this same pin;
     - one whose checks all passed at its exact head is squash-merged, pinned to that head;
     - one whose checks failed takes the pin when the pin moved ahead of it (a new commit
       on the branch, never a force-push), and is otherwise reported once per head: a
       comment on it and the `hub-follow` issue (report-issue.sh);
     - one whose checks are still running is left to finish;
     - one whose hub the pin no longer leads on from (Driftwerk went back) is closed.
  The pull request is opened, pushed to and merged with HUB_FOLLOW_TOKEN, so Desk's CI runs
  on it, and on main and the nightly after it merges (the job's own token starts no workflow).

Writes `attention` and `again` to $GITHUB_OUTPUT for report-issue.sh (a failure's reason as
attention too), and what it did to the job summary. A dry run (DRY_RUN) decides and says what
it would do, changing nothing.
"""

import base64
import functools
import os
import pathlib
import re
import sys
import time
from collections.abc import Callable
from typing import NamedTuple

from nightly import HUB_REPO, SHA, gh_api, git, only_hub_ref, output, run, short, summary

INFRA_REPO = os.environ.get("INFRA_REPO", "driftwerk/infra")
PIN_FILE = "workforce/hub.image"
BRANCH = "hub-follow"
REQUIRED = ("ci.yml", "backend.yml")
PASSED = ("success", "skipped", "neutral")
START_MINUTES = 60
LISTED = 60
PIN = re.compile(r"^[a-z0-9][a-z0-9._/:-]*:sha-([0-9a-f]{40})$")
MERGE = re.compile(r"^Merge pull request #(\d+) from \S+$")
SQUASH = re.compile(r"^(.*) \(#(\d+)\)$")
BOT = ("-c", "user.name=github-actions[bot]",
       "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com")


class Checks(NamedTuple):
    state: str
    detail: str


class Held(NamedTuple):
    number: int
    target: str


class Pull(NamedTuple):
    number: int
    url: str
    head: str
    target: str
    base: str
    only_hub: bool
    checks: Checks
    reported: bool


class Close(NamedTuple):
    pull: Pull
    why: str


class Open(NamedTuple):
    target: str


class Update(NamedTuple):
    pull: Pull
    target: str


class Merge(NamedTuple):
    pull: Pull


class Report(NamedTuple):
    pull: Pull
    why: str


class Wait(NamedTuple):
    pull: Pull
    why: str


class Idle(NamedTuple):
    why: str
    look: bool = False


# ── Pure parts (test_hub_follow.py) ────────────────────────────────────────


def pinned(image):
    """The hub commit an image reference `<image>:sha-<commit>` names."""
    m = PIN.match(image.strip())
    if not m:
        raise RuntimeError(f"{INFRA_REPO} {PIN_FILE} doesn't name a hub commit as <image>:sha-<commit>")
    return m.group(1)


def workflow(r):
    return pathlib.PurePosixPath(r.get("path") or "").name


def verdict(runs, committed, now):
    """Desk's checks at a pull request's head, from its pull request's workflow runs (each
    workflow's newest counts): red when one ended other than passed, or a required one hadn't
    started an hour after the head was committed; green when every one passed, the required
    ones among them."""
    newest = {workflow(r): r for r in sorted((r for r in runs if r.get("event") == "pull_request"),
                                             key=lambda r: (r.get("created_at", ""), r.get("id", 0)))}
    failed = [f"{name} ended {r['conclusion']}: {r['html_url']}" for name, r in sorted(newest.items())
              if r["status"] == "completed" and r["conclusion"] not in PASSED]
    if failed:
        return Checks("red", "; ".join(failed))
    missing = [name for name in REQUIRED if name not in newest]
    if missing and now - committed > START_MINUTES * 60:
        return Checks("red", f"{' and '.join(missing)} didn't start within {START_MINUTES} minutes")
    running = sorted(name for name, r in newest.items() if r["status"] != "completed")
    if missing or running:
        return Checks("pending", f"waiting for {', '.join(missing + running)}")
    return Checks("green", ", ".join(f"{name} passed" for name in sorted(newest)))


def decide(current, pin, pull, held, status: Callable[[str, str], str]):
    """What this pass does, as steps, the last of which says how it ends. `current` is main's
    hub.ref, `pin` the hub Driftwerk runs, `pull` the open pull request or None, `held` the
    last one if a person closed it, or None, and `status(base, head)` how `head` stands to
    `base` on the hub ("ahead", "behind", ...)."""
    if pull and pull.base != current:
        why = f"hub.ref on main moved to {short(current)} since this pull request was cut from {short(pull.base)}"
        return (Close(pull, why),) + decide(current, pin, None, held, status)
    if not pull:
        stands = status(current, pin)
        if stands != "ahead":
            why = f"the hub Driftwerk runs, {short(pin)}, isn't ahead of hub.ref {short(current)}: {stands}"
            return (Idle(why, look=stands == "diverged"),)
        if held and held.target == pin:
            return (Idle(f"#{held.number}, moving hub.ref to {short(pin)}, was closed by hand: reopen it "
                         "to take that hub, or a newer one opens again"),)
        return (Open(pin),)
    moved = pin != pull.target
    if moved and status(pull.target, pin) != "ahead":
        why = f"Driftwerk runs hub {short(pin)}, which doesn't lead on from this pull request's {short(pull.target)}"
        return (Close(pull, why),) + decide(current, pin, None, held, status)
    if not pull.only_hub:
        return report_once(pull, "it changes more than hub.ref, so it isn't merged by itself")
    if pull.checks.state == "green":
        return (Merge(pull),)
    if pull.checks.state == "pending":
        return (Wait(pull, pull.checks.detail),)
    if moved:
        return (Update(pull, pin),)
    return report_once(pull, f"Desk's checks failed with hub {short(pull.target)}: {pull.checks.detail}")


def report_once(pull, why):
    return (Wait(pull, f"already reported: {why}"),) if pull.reported else (Report(pull, why),)


def outcome(steps):
    """(attention, again) for report-issue.sh: a report is attention; an open pull request
    still to settle leaves the issue as it is; hub.ref caught up or merged closes it."""
    last = steps[-1]
    if isinstance(last, Report):
        return f"The hub.ref bump {last.pull.url} needs a look: {last.why}.", False
    if isinstance(last, Idle) and last.look:
        return f"hub.ref isn't moved: {last.why}.", False
    return "", isinstance(last, (Open, Update, Wait))


def first_parent(commits, base, head):
    """The hub's first-parent line from `head` back to `base`, newest first, from the compare
    API's commits (any order); it stops where the commits listed run out."""
    by_sha = {c["sha"]: c for c in commits}

    def walk(sha):
        while sha != base and sha in by_sha:
            yield by_sha[sha]
            parents = by_sha[sha]["parents"]
            sha = parents[0]["sha"] if parents else base

    return list(walk(head))


def merged(commit):
    """A first-parent commit as (pull request number or None, title)."""
    subject, _, rest = commit["commit"]["message"].partition("\n")
    m = MERGE.match(subject)
    if m:
        return int(m.group(1)), next((line.strip() for line in rest.splitlines() if line.strip()), subject)
    m = SQUASH.match(subject)
    return (int(m.group(2)), m.group(1)) if m else (None, subject)


def listing(line):
    """The hub pull requests a bump brings, as Markdown list items, at most LISTED of them."""
    items = [f"- {title} ({HUB_REPO}#{n})" if n else f"- {title} ({short(sha)})" for n, title, sha in line]
    more = [f"- and {len(items) - LISTED} more"] if len(items) > LISTED else []
    return "\n".join(items[:LISTED] + more) or "- (none listed)"


def title(target):
    return f"Desk ships hub {short(target)}: the hub Driftwerk runs"


def message(current, target, line):
    return f"{title(target)}\n\nHub pull requests from {short(current)} to {short(target)}:\n{listing(line)}\n"


def body(current, target, line, run_url):
    return (
        f"Moves `hub.ref` from {short(current)} to `{target}`, the hub Driftwerk runs "
        f"({INFRA_REPO} `{PIN_FILE}`): "
        f"https://github.com/{HUB_REPO}/compare/{current}...{target}\n\n"
        f"Hub pull requests merged in between:\n\n{listing(line)}\n\n"
        "It merges itself once every Desk check passes on its head; a red one stays open and "
        f"is reported in the `{BRANCH}` issue. Closed by hand, it isn't opened again for this hub; "
        f"reopening it resumes it.\n\nOpened by Hub follow: {run_url}\n"
    )


def marker(head):
    return f"<!-- hub-follow reported {head} -->"


CLOSED = "<!-- hub-follow closed -->"


# ── GitHub and git ─────────────────────────────────────────────────────────


def file_at(repo, path, ref=None):
    query = f"?ref={ref}" if ref else ""
    return base64.b64decode(gh_api(f"repos/{repo}/contents/{path}{query}")["content"]).decode()


def pin_now():
    return pinned(file_at(INFRA_REPO, PIN_FILE))


@functools.cache
def compare(base, head):
    """How `head` stands to `base` on the hub, and every commit between them."""
    first = gh_api(f"repos/{HUB_REPO}/compare/{base}...{head}?per_page=100")
    pages = -(-first.get("total_commits", 0) // 100)
    rest = [gh_api(f"repos/{HUB_REPO}/compare/{base}...{head}?per_page=100&page={p}")["commits"]
            for p in range(2, pages + 1)]
    return first["status"], first["commits"] + [c for page in rest for c in page]


def status(base, head):
    return compare(base, head)[0] if base != head else "identical"


def hub_line(base, head):
    _, commits = compare(base, head)
    return [(*merged(c), c["sha"]) for c in first_parent(commits, base, head)]


def hub_ref_at(rev):
    ref = git("show", f"{rev}:hub.ref").strip()
    if not SHA.match(ref):
        raise RuntimeError(f"hub.ref at {short(rev)} isn't a commit: {ref!r}")
    return ref


def pulls(repo, state, per_page):
    return gh_api(f"repos/{repo}/pulls?state={state}&head={repo.split('/')[0]}:{BRANCH}"
                  f"&sort=created&direction=desc&per_page={per_page}") or []


def comments(repo, number):
    return [c.get("body") or "" for c in gh_api(f"repos/{repo}/issues/{number}/comments?per_page=100") or []]


def held_pull(repo):
    """The last pull request on the branch, when a person closed it unmerged."""
    last = next(iter(pulls(repo, "closed", 1)), None)
    if not last or last["merged_at"] or any(CLOSED in c for c in comments(repo, last["number"])):
        return None
    return Held(last["number"], file_at(repo, "hub.ref", last["head"]["sha"]).strip())


def open_pull(repo, now):
    found = pulls(repo, "open", 10)
    if not found:
        return None
    if len(found) > 1:
        raise RuntimeError(f"{len(found)} open pull requests on {BRANCH}: close all but one")
    pr = found[0]
    head = pr["head"]["sha"]
    git("fetch", "-q", "origin", head)
    base = git("merge-base", "origin/main", head)
    runs = gh_api(f"repos/{repo}/actions/runs?head_sha={head}&per_page=100")["workflow_runs"]
    return Pull(
        number=pr["number"],
        url=pr["html_url"],
        head=head,
        target=hub_ref_at(head),
        base=hub_ref_at(base),
        only_hub=only_hub_ref(git("diff", "--name-only", base, head).splitlines()),
        checks=verdict(runs, int(git("show", "-s", "--format=%ct", head)), now),
        reported=any(marker(head) in c for c in comments(repo, pr["number"])),
    )


def commit_on(rev, current, target, line):
    git("checkout", "-q", "--detach", rev)
    pathlib.Path("hub.ref").write_text(target + "\n")
    git(*BOT, "commit", "-q", "-m", message(current, target, line), "hub.ref")
    changed = git("diff", "--name-only", "HEAD~1", "HEAD").splitlines()
    if not only_hub_ref(changed):
        raise RuntimeError(f"the hub bump would change {changed}, not hub.ref alone")
    git("push", "-q", "origin", f"HEAD:refs/heads/{BRANCH}")


def delete_branch():
    if run(["git", "push", "-q", "origin", "--delete", BRANCH], check=False).returncode != 0:
        print(f"::warning::the {BRANCH} branch wasn't deleted")


def apply(step, repo, current, run_url):
    match step:
        case Close(pull, why):
            run(["gh", "pr", "close", str(pull.number), "--repo", repo, "--comment", f"Closed: {why}.\n\n{CLOSED}"])
            delete_branch()
        case Open(target):
            line = hub_line(current, target)
            if git("ls-remote", "--heads", "origin", BRANCH):
                delete_branch()
            commit_on("origin/main", current, target, line)
            run(["gh", "pr", "create", "--repo", repo, "--base", "main", "--head", BRANCH,
                 "--title", title(target), "--body-file", "-"], input=body(current, target, line, run_url))
        case Update(pull, target):
            line = hub_line(current, target)
            commit_on(pull.head, current, target, line)
            run(["gh", "pr", "edit", str(pull.number), "--repo", repo, "--title", title(target),
                 "--body-file", "-"], input=body(current, target, line, run_url))
        case Merge(pull):
            run(["gh", "pr", "merge", str(pull.number), "--repo", repo, "--squash",
                 "--match-head-commit", pull.head, "--subject", f"{title(pull.target)} (#{pull.number})",
                 "--body", git("log", "-1", "--format=%b", pull.head)])
            delete_branch()
        case Report(pull, why):
            run(["gh", "pr", "comment", str(pull.number), "--repo", repo, "--body-file", "-"],
                input=f"Not merged: {why}.\n\nHub follow: {run_url}\n\n{marker(pull.head)}\n")


def describe(step):
    match step:
        case Close(pull, why):
            return f"close {pull.url}: {why}"
        case Open(target):
            return f"open a pull request moving hub.ref to {short(target)}"
        case Update(pull, target):
            return f"move {pull.url} on to hub {short(target)}"
        case Merge(pull):
            return f"merge {pull.url} at {short(pull.head)}: {pull.checks.detail}"
        case Report(pull, why):
            return f"report {pull.url}: {why}"
        case Wait(pull, why):
            return f"leave {pull.url} open: {why}"
        case Idle(why):
            return f"nothing to do: {why}"


def follow():
    repo = os.environ["GITHUB_REPOSITORY"]
    dry = os.environ.get("DRY_RUN") == "true"
    run_url = f"{os.environ.get('GITHUB_SERVER_URL', 'https://github.com')}/{repo}/actions/runs/{os.environ.get('GITHUB_RUN_ID', '')}"
    pin = pin_now()
    git("fetch", "-q", "origin", "main")
    current = hub_ref_at("origin/main")
    steps = decide(current, pin, open_pull(repo, time.time()), held_pull(repo), status)
    for step in steps:
        print(f"::notice::Hub follow: {'would ' if dry else ''}{describe(step)}")
        if not dry:
            apply(step, repo, current, run_url)
    attention, again = outcome(steps)
    output(attention=attention, again=str(again).lower())
    summary(f"### Hub follow{' (dry run)' if dry else ''}\n\nhub.ref {short(current)}, Driftwerk runs {short(pin)}.\n\n"
            + "\n".join(f"- {'Would ' if dry else ''}{describe(s)}" for s in steps))


def main():
    if not os.environ.get("GH_TOKEN", "").strip():
        print("::notice::Hub follow: skipped, HUB_FOLLOW_TOKEN isn't set (docs/RELEASING.md, \"Hub follow\")")
        output(attention="", again="true")
        return 0
    try:
        follow()
    except RuntimeError as e:
        print(f"::error::Hub follow: {e}")
        output(attention=str(e), again="false")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
