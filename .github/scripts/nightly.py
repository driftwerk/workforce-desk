#!/usr/bin/env python3
"""Plans tonight's nightly build of Desk (nightly.yml), or says why there is none.

In order:
  1. Skips while a stable release (release.yml, or weekly-stable.yml's) is running.
  2. Reads the last nightly from the nightly feed (latest-nightly.json on the
     `nightly` release): its version, and the Desk commit and hub ref it was built from.
     A scheduled try after tonight's nightly is out skips.
  3. With BUMP_HUB (a manual run's bump_hub, nightly.yml), finds the newest hub commit
     (driftwerk/workforce main) whose checks (pr-check.yml) passed. When it is ahead of
     hub.ref, the bump is committed on a branch, Desk's CI is
     run on it (workflow_dispatch: pushes made with the job's token start no workflow),
     and main is fast-forwarded to it once that CI is green. A bump whose CI fails is left
     out, and said; main never gets a red bump.
  4. Skips when neither Desk's main nor hub.ref changed since the last nightly.
  5. Gate: Desk's CI must have passed at the exact commit to be built. That is main's
     tip, taken afresh (it moves all day); when its CI was superseded by a newer push, the
     newer tip; when it is red, the newest commit of main whose CI passed, if that is
     newer than the last nightly. With CI_GATE (nightly.yml sets it), a tip whose CI is
     still running is built at once and release.yml publishes it only once that CI passed
     (`ci_gate`); one whose CI failed is never built. A bump that finds main moved is made again on the new
     main (twice at most) and otherwise left for the next night, never the night itself.
  6. The version: the latest stable's next patch, as a nightly
     (0.2.10 -> 0.2.11-nightly.20261120.42, the date in UTC and this workflow's run number).
  7. The notes: the pull requests merged since the last nightly (their squash commits'
     subjects) and the hub commits brought in.

Writes `build`, `version`, `ref`, `hub_ref`, `ci_gate`, `reason`, `attention` and `again` to
$GITHUB_OUTPUT, the
notes to notes/notes.md, and what it decided to the job summary. A dry run commits and
pushes nothing: it builds the commit as it is, with the hub it would bump to (`hub_ref`).

The Mac runners are few, and a nightly waits for Desk's CI on one, so the same file keeps
them for what needs them:
  nightly.py mac        (ci.yml) whether Desk's CI checks this change on a Mac: `mac`.
  nightly.py supersede  (ci.yml, on main) cancels main's older CI runs still waiting for a
                        runner, unless a nightly builds their commit.
  nightly.py gate       (release.yml's ci-gate, once the builds are done) waits as long as
                        Desk's CI runs at the commit built, queues it again when it is stuck
                        or cancelled, and passes only once it passed.
  nightly.py waiting    (nightly.yml's report) what a built nightly whose gate gave up waits
                        for: `note`.
"""

import datetime
import json
import os
import pathlib
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

HUB_REPO = os.environ.get("HUB_REPO", "driftwerk/workforce")
HUB_CHECK = os.environ.get("HUB_CHECK", "pr-check.yml")
CI = "ci.yml"
# The Linux backend's smoke test, which a person's hub.ref pull request runs too.
BACKEND = "backend.yml"
RELEASE = "release.yml"
WEEKLY_STABLE = "weekly-stable.yml"
NIGHTLY_WORKFLOW = "nightly.yml"
BUMP_TRIES = 2
TIP_TRIES = 4
CI_WAIT_MINUTES = int(os.environ.get("CI_WAIT_MINUTES", "180"))
NIGHTLY = re.compile(r"^(\d+)\.(\d+)\.(\d+)-nightly\.([1-9]\d{7})\.([1-9]\d*)$")
STABLE = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)$")
SHA = re.compile(r"^[0-9a-f]{40}$")
# A run or job not yet on a runner, and one under way.
QUEUED = ("queued", "waiting", "pending", "requested")
ACTIVE = ("in_progress", *QUEUED)
# Desk's CI checks the Mac on these always; a pull request's may leave it out (needs_mac).
MAIN_EVENTS = ("push", "workflow_dispatch")
# What ci.yml's macOS job checks: the Rust workspace and what it includes from the
# frontend, the scripts it and the Mac builds run, the Chrome extension with the
# packages and rich renderers (hub.ref) it is built from, and the files that decide it.
MAC_PATHS = (
    "src-tauri/", "crates/", ".cargo/", "Cargo.toml", "Cargo.lock",
    "src/settings/voiceCatalog.ts", "src/voice/reading.ts", "src/hub/brokered-requests.json",
    "scripts/", "extension/", "package.json", "package-lock.json", "hub.ref",
    ".github/workflows/ci.yml", ".github/scripts/nightly.py",
)
# nightly.yml names its build after the commit it builds.
BUILD_JOB = re.compile(r"^Build ([0-9a-f]{40})\b")
GATE_HOURS = 5
STUCK_MINUTES = 60
REQUEUES = 2


class Skip(Exception):
    """No nightly tonight, and why. `attention`: a person should look (CI red or stuck,
    main moving under a bump), as against nothing to do (nothing changed, a release running).
    `again`: a later try of a night already out, which leaves the night's issue as it is."""

    def __init__(self, reason, attention=False, again=False):
        super().__init__(reason)
        self.attention = attention
        self.again = again


# What a person should look at even when the night goes well: a hub bump
# whose CI failed. The failure issue (report-issue.sh) carries it.
ATTENTION = []


# ── Pure parts (test_nightly.py) ───────────────────────────────────────────


def stable_version(tag):
    """(major, minor, patch) of a stable release's tag, or None for anything else."""
    m = STABLE.match(tag.strip())
    return tuple(int(x) for x in m.groups()) if m else None


def latest_stable(tags):
    """The highest stable version among release tags, as (major, minor, patch)."""
    versions = [v for v in (stable_version(t) for t in tags) if v]
    if not versions:
        raise RuntimeError("no stable release to build a nightly after")
    return max(versions)


def nightly_key(version):
    """A nightly's version as a tuple that sorts as semver does, or None."""
    m = NIGHTLY.match(version)
    return tuple(int(x) for x in m.groups()) if m else None


def next_version(stable, today, run_number, last=None):
    """The nightly after `stable` (major, minor, patch), built on `today` (a date) by run
    `run_number`: the next patch's pre-release, which sorts after `stable` and before that
    patch's own release. Refuses one that wouldn't be newer than the `last` nightly."""
    major, minor, patch = stable
    version = f"{major}.{minor}.{patch + 1}-nightly.{today:%Y%m%d}.{int(run_number)}"
    if last and nightly_key(last) and nightly_key(version) <= nightly_key(last):
        raise RuntimeError(f"{version} wouldn't be newer than the last nightly, {last}")
    return version


def only_hub_ref(changed):
    """The bump's commit changes hub.ref and nothing else: vellev.ref above all, which
    is held where it is (docs/RELEASING.md) and is never the nightly's to move."""
    return [p for p in changed if p] == ["hub.ref"]


def short(sha):
    return sha[:8]


def bump_message(hub_from, hub_to, hub_subjects, run_url):
    """The hub.ref bump's commit message, as a person writes one (docs/RELEASING.md)."""
    lines = [f"Desk ships hub {short(hub_to)}: the newest hub whose checks passed, for tonight's nightly", ""]
    lines.append(f"Hub commits from {short(hub_from)} to {short(hub_to)}:")
    lines += [f"- {s}" for s in hub_subjects[:40]]
    if len(hub_subjects) > 40:
        lines.append(f"- and {len(hub_subjects) - 40} more")
    lines += ["", f"Committed by the nightly build: {run_url}"]
    return "\n".join(lines)


def notes(version, sha, since_label, changes, hub_from, hub_to, hub_commits, repo, attention=""):
    """The nightly's release notes, in Markdown."""
    out = [
        f"Desk {version}: a nightly build of `main` at {short(sha)}. Only a Desk set to "
        "**Updates: Nightly** (Settings → Help) installs it.",
        "",
        f"## Changes since {since_label}",
        "",
    ]
    out += [f"- {c}" for c in changes] or ["- Nothing new in Desk itself."]
    out += ["", "## Hub", ""]
    if hub_from == hub_to:
        out.append(f"The same hub as {since_label}: [{short(hub_to)}](https://github.com/{HUB_REPO}/commit/{hub_to}).")
    else:
        out.append(
            f"[{short(hub_from)}…{short(hub_to)}](https://github.com/{HUB_REPO}/compare/{hub_from}...{hub_to}):"
        )
        out.append("")
        out += [f"- {subject} ({short(c)})" for c, subject in hub_commits] or ["- (no commits listed)"]
    if attention:
        out += ["", "## Worth a look", "", attention]
    out += ["", f"Built from https://github.com/{repo}/commit/{sha}."]
    return "\n".join(out) + "\n"


def built_tonight(last, today):
    """The reason a later scheduled try skips: tonight's nightly is already out."""
    match = re.search(r"-nightly\.(\d{8})\.", (last or {}).get("version") or "")
    if match and match.group(1) == f"{today:%Y%m%d}":
        return f"tonight's nightly, {last['version']}, is already out"
    return None


def decide(head, hub_now, hub_candidate, hub_ahead, last):
    """Whether there is anything to build: (bump, reason to skip or None)."""
    bump = bool(hub_candidate) and hub_candidate != hub_now and hub_ahead
    if last and last.get("desk_commit") == head and last.get("hub_ref") == hub_now and not bump:
        return False, f"nothing changed since the last nightly, {last.get('version')}: no new commits on main and no newer hub"
    return bump, None


def newest_run(runs):
    """The newest of a commit's workflow runs (a rerun or a dispatch after a push)."""
    return max(runs, key=lambda r: (r.get("created_at", ""), r.get("id", 0)), default=None)


def main_runs(runs):
    """A commit's runs as main's push or a dispatch made them, never a pull request's
    (whose macOS job may be left out), even at the same commit."""
    return [r for r in runs if r.get("event") in MAIN_EVENTS]


def touches_mac(path):
    return any(path.startswith(p) if p.endswith("/") else path == p for p in MAC_PATHS)


def needs_mac(event, draft, changed):
    """Whether Desk's CI checks a change on a Mac: always on main and by hand; a pull
    request once it is ready for review and changes what the Mac checks, or when what it
    changes couldn't be read (`changed` None)."""
    if event != "pull_request":
        return True
    return not draft and (changed is None or any(map(touches_mac, changed)))


def waited_on(job_names):
    """The commits the nightlies under way build (their Build job's name)."""
    return {m.group(1) for m in map(BUILD_JOB.match, job_names) if m}


def superseded(runs, number, held):
    """Main's CI runs older than run `number`, but for those at a commit a nightly builds."""
    return [r for r in runs if r["run_number"] < number and r["head_sha"] not in held]


def minutes_since(stamp, now):
    return (now - datetime.datetime.fromisoformat(stamp)).total_seconds() / 60


def stuck(jobs, now):
    """The jobs that have waited STUCK_MINUTES or more for a runner."""
    return [j["name"] for j in jobs if j["status"] in QUEUED and minutes_since(j["created_at"], now) >= STUCK_MINUTES]


def gate_verdict(ci, stuck_jobs, requeued, can_requeue):
    """What the gate does next about Desk's CI run `ci` at the commit built: "pass",
    "fail", "requeue" (cancelled, or a job stuck waiting for a runner) or "wait" (also
    until the run `requeued`, (id, attempt) or None, shows its next attempt)."""
    if not ci or (requeued and ci["id"] == requeued[0] and ci.get("run_attempt", 1) <= requeued[1]):
        return "wait"
    if ci["status"] == "completed":
        if ci["conclusion"] == "success":
            return "pass"
        return "requeue" if ci["conclusion"] == "cancelled" and can_requeue else "fail"
    return "requeue" if stuck_jobs and can_requeue else "wait"


def gate_conclusion(jobs):
    """How release.yml's ci-gate ended in a nightly's jobs, or None if it never ran."""
    return next((j["conclusion"] for j in jobs if j["name"].endswith("/ ci-gate")), None)


def waiting_note(gate, ci, sha):
    """What a nightly that was built and signed (its gate ran once the builds were done)
    waits for when its gate gave up while Desk's CI at `sha` ran or since passed; empty
    when the gate didn't give up waiting."""
    if gate not in ("failure", "cancelled", "timed_out") or not ci:
        return ""
    if ci["status"] != "completed":
        return (f"it waits for Desk's CI at {short(sha)}, still {ci['status']}: {ci['html_url']}. "
                "Rerun this run's failed jobs, and it is published once that CI passed.")
    if ci["conclusion"] == "success":
        return (f"Desk's CI at {short(sha)} has passed since: {ci['html_url']}. "
                "Rerun this run's failed jobs, and it is published.")
    return ""


# ── GitHub and git ─────────────────────────────────────────────────────────


def run(cmd, check=True, **kw):
    result = subprocess.run(cmd, capture_output=True, text=True, **kw)
    if check and result.returncode != 0:
        raise RuntimeError(f"{' '.join(cmd[:5])} failed: {result.stderr.strip()[-800:]}")
    return result


def gh_api(path, check=True):
    result = run(["gh", "api", "-H", "Accept: application/vnd.github+json", path], check=check)
    return json.loads(result.stdout) if result.returncode == 0 and result.stdout.strip() else None


def git(*args, check=True):
    return run(["git", *args], check=check).stdout.strip()


def feed(releases_repo):
    """The last nightly's feed, or None before the first."""
    url = f"https://github.com/{releases_repo}/releases/download/nightly/latest-nightly.json"
    try:
        with urllib.request.urlopen(url, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def is_dry_run(run):
    """A run that publishes nothing (its title says so: each workflow's run-name)."""
    return "(dry run)" in (run.get("display_title") or "")


def no_release_running(repo):
    """Skip while a stable release that will publish is under way."""
    running = release_running(repo)
    if running:
        raise Skip(f"a release is running: {running}")


def release_running(repo, workflows=(RELEASE, WEEKLY_STABLE)):
    """A run of `workflows` under way that will publish, if any: a dry run doesn't count."""
    return next((r["html_url"] for workflow in workflows for r in workflow_runs(repo, workflow)
                 if not is_dry_run(r)), None)


def workflow_runs(repo, workflow, statuses=ACTIVE, query=""):
    """`workflow`'s runs in any of `statuses`, as they are now: of its newest hundred, in one
    request (runs under way are the newest), since the repository's token is shared."""
    runs = (gh_api(f"repos/{repo}/actions/workflows/{workflow}/runs?per_page=100{query}") or {}).get("workflow_runs")
    return [r for r in runs or [] if r["status"] in statuses]


def run_jobs(repo, run_id):
    """The jobs of a run's latest attempt."""
    return (gh_api(f"repos/{repo}/actions/runs/{run_id}/jobs?filter=latest&per_page=100") or {}).get("jobs") or []


def green_sha(repo, workflow, branch):
    """The head of the newest push to `branch` whose `workflow` run passed, or None."""
    runs = gh_api(f"repos/{repo}/actions/workflows/{workflow}/runs?branch={branch}&event=push&status=success&per_page=1")
    found = (runs or {}).get("workflow_runs") or []
    return found[0]["head_sha"] if found else None


HUB_BINS = "desk-bins.yml"


def hub_green():
    """The newest hub commit on main whose checks passed and whose Desk binaries were
    built (desk-bins.yml, which builds only the newest of the pushes that land while it
    runs), so the release downloads its hub instead of compiling it for an hour; the
    newest whose checks passed when none of those has its binaries."""
    checked = green_sha(HUB_REPO, HUB_CHECK, "main")
    runs = gh_api(f"repos/{HUB_REPO}/actions/workflows/{HUB_BINS}/runs?branch=main&status=success&per_page=10",
                  check=False)
    for r in (runs or {}).get("workflow_runs") or []:
        sha = r["head_sha"]
        if sha == checked or any(x.get("conclusion") == "success" for x in ci_runs(HUB_REPO, sha, HUB_CHECK)):
            return sha
    return checked


def hub_compare(base, head):
    """How `head` stands to `base` on the hub ("ahead", "behind", ...), and its commits."""
    c = gh_api(f"repos/{HUB_REPO}/compare/{base}...{head}")
    commits = [(x["sha"], x["commit"]["message"].splitlines()[0]) for x in c.get("commits", [])]
    return c["status"], commits


def ci_runs(repo, sha, workflow=CI):
    runs = gh_api(f"repos/{repo}/actions/workflows/{workflow}/runs?head_sha={sha}&per_page=20")
    return (runs or {}).get("workflow_runs") or []


# One deadline for all of tonight's waiting, so a failed bump's wait and the gate after it
# end inside the job's timeout.
DEADLINE = time.time() + CI_WAIT_MINUTES * 60
# The bump's waits end an hour sooner, so a bump that drags on leaves time to build the tip.
BUMP_DEADLINE = DEADLINE - 3600


def wait_for_ci(repo, sha, appear_minutes=15, workflow=CI, bump=False):
    """`workflow` (Desk's CI) at exactly `sha`, waited for while it runs: its run, or None
    if none came."""
    appear = time.time() + appear_minutes * 60
    deadline, minutes = (BUMP_DEADLINE, CI_WAIT_MINUTES - 60) if bump else (DEADLINE, CI_WAIT_MINUTES)
    while True:
        latest = newest_run(main_runs(ci_runs(repo, sha, workflow)))
        if latest and latest["status"] == "completed":
            return latest
        if not latest and time.time() > appear:
            return None
        if time.time() > deadline:
            where = latest["html_url"] if latest else "no run yet"
            raise Skip(f"{workflow} at {short(sha)} was still running after {minutes} minutes: {where}",
                       attention=True)
        time.sleep(60)


def dispatch_ci(repo, branch, default, sha):
    """Desk's CI run by hand on a dry run's `branch` when none of main's kind is at `sha`:
    a pull request's run there may leave the Mac out, so it never counts. `default` has its
    push's run."""
    if branch != default and not ci_now(repo, sha):
        run(["gh", "workflow", "run", CI, "--repo", repo, "--ref", branch])


def ci_now(repo, sha):
    """The newest run of Desk's CI at exactly `sha` as it is now (no waiting), or None."""
    return newest_run(main_runs(ci_runs(repo, sha)))


def gate_later(repo, sha):
    """Whether `sha`'s CI is still to pass (release.yml waits for it before it publishes);
    Skip when it already ended other than green."""
    latest = ci_now(repo, sha)
    if not latest or latest["status"] != "completed":
        return True
    if latest["conclusion"] != "success":
        raise Skip(f"Desk's CI at {short(sha)} ended {latest['conclusion']}, so it isn't built: {latest['html_url']}",
                   attention=True)
    return False


def pick_tip(repo, branch, last):
    """Without waiting: main's tip, taken afresh, and whether its CI is still to pass. A tip
    whose CI already ended other than green is settled as before (the newest green commit)."""
    git("fetch", "-q", "origin", branch)
    tip = git("rev-parse", f"origin/{branch}")
    latest = ci_now(repo, tip)
    if not latest or latest["status"] != "completed":
        return tip, "", True
    if latest["conclusion"] == "success":
        return tip, "", False
    sha, caveat = settle(repo, branch, last)
    return sha, caveat, False


def gate(repo, sha):
    """Desk's CI passed at `sha`, or Skip saying why not."""
    latest = wait_for_ci(repo, sha, appear_minutes=5)
    if not latest:
        raise Skip(f"Desk's CI never ran at {short(sha)}, so it isn't built", attention=True)
    if latest["conclusion"] != "success":
        raise Skip(f"Desk's CI at {short(sha)} ended {latest['conclusion']}, so it isn't built: {latest['html_url']}",
                   attention=True)


def newer_than_last(sha, last):
    """`sha` is a commit the last nightly's Desk commit leads up to; true when there was no
    last nightly, false when its feed names no Desk commit."""
    if last is None:
        return True
    base = last.get("desk_commit")
    return bool(base) and (base != sha and run(["git", "merge-base", "--is-ancestor", base, sha], check=False).returncode == 0)


def settle(repo, branch, last):
    """The commit of `branch` to build, and what a person should know of it: its tip, taken
    afresh, once Desk's CI passed there (a tip whose run a newer push cancelled gives way
    to the newer tip); a red or unbuilt tip gives way to the newest green commit when that
    is newer than the last nightly's."""
    tip, problem = None, ""
    for _ in range(TIP_TRIES):
        git("fetch", "-q", "origin", branch)
        tip = git("rev-parse", f"origin/{branch}")
        latest = wait_for_ci(repo, tip, appear_minutes=5)
        if latest and latest["conclusion"] == "success":
            return tip, ""
        if not (latest and latest["conclusion"] == "cancelled"):
            problem = (f"Desk's CI ended {latest['conclusion']} at {short(tip)}: {latest['html_url']}" if latest
                       else f"Desk's CI never ran at {short(tip)}")
            break
        problem = f"Desk's CI at {short(tip)} was cancelled: {latest['html_url']}"
    green = green_sha(repo, CI, branch)
    if green and green != tip and newer_than_last(green, last):
        return green, f"{problem}, so {short(green)}, the newest commit whose CI passed, is built."
    raise Skip(f"{problem}, so it isn't built", attention=True)


def bump(repo, branch, hub_from, hub_to, hub_commits, run_url):
    """Commits hub.ref = `hub_to` on a branch, runs Desk's CI there, and fast-forwards `branch`
    (main) to it once green. When it moved meanwhile this is done again on the new tip, up to
    BUMP_TRIES times. Returns the new commit, or (None, why) when the bump is left out (why is
    empty when `branch` took the hub on its own); the checkout is as it was found then."""
    start = git("rev-parse", "HEAD")
    sha, why = None, None
    for attempt in range(BUMP_TRIES):
        try:
            sha, why = bump_once(repo, branch, attempt, hub_from, hub_to, hub_commits, run_url)
        except Skip as e:
            sha, why = None, str(e)
        if sha or why:
            break
        git("fetch", "-q", "origin", branch)
        git("reset", "-q", "--hard", f"origin/{branch}")
        if pathlib.Path("hub.ref").read_text().strip() != hub_from:
            why = ""
            break
    else:
        why = f"{branch} kept moving while Desk's CI checked the hub bump to {short(hub_to)}; the next nightly takes it"
    if not sha:
        git("reset", "-q", "--hard", start)
    return sha, why


def bump_once(repo, branch, attempt, hub_from, hub_to, hub_commits, run_url):
    """One try of the bump: (commit, None) when main is at it, (None, why) when it is left
    out, and (None, None) when main moved while its CI ran."""
    work = f"nightly/hub-{short(hub_to)}-{os.environ.get('GITHUB_RUN_ID', 'local')}-{attempt}"
    with open("hub.ref", "w") as f:
        f.write(hub_to + "\n")
    git("-c", "user.name=github-actions[bot]",
        "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
        "commit", "-q", "-m", bump_message(hub_from, hub_to, [s for _, s in hub_commits], run_url), "hub.ref")
    sha = git("rev-parse", "HEAD")
    changed = git("diff", "--name-only", "HEAD~1", "HEAD").splitlines()
    if not only_hub_ref(changed):
        raise RuntimeError(f"the hub bump would change {changed}, not hub.ref alone")
    git("push", "-q", "origin", f"HEAD:refs/heads/{work}")
    try:
        # CI, and the backend's smoke test a person's hub.ref pull request runs too.
        for workflow in (CI, BACKEND):
            run(["gh", "workflow", "run", workflow, "--repo", repo, "--ref", work])
        for workflow in (CI, BACKEND):
            latest = wait_for_ci(repo, sha, workflow=workflow, bump=True)
            if not latest:
                return None, f"{workflow} didn't start for the hub bump to {short(hub_to)}"
            if latest["conclusion"] != "success":
                return None, (f"{workflow} failed with hub {short(hub_to)}, so the bump was left out: "
                              f"{latest['html_url']}")
        pushed = run(["git", "push", "-q", "origin", f"{sha}:refs/heads/{branch}"], check=False)
        return (sha, None) if pushed.returncode == 0 else (None, None)
    finally:
        run(["git", "push", "-q", "origin", "--delete", work], check=False)


def output(**kw):
    path = os.environ.get("GITHUB_OUTPUT")
    lines = []
    for k, v in kw.items():
        v = str(v).replace("\n", " ")
        lines.append(f"{k}={v}")
    if path:
        with open(path, "a") as f:
            f.write("\n".join(lines) + "\n")
    print("\n".join(lines))


def summary(text):
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a") as f:
            f.write(text + "\n")
    print(text)


def plan():
    repo = os.environ["GITHUB_REPOSITORY"]
    releases_repo = os.environ.get("RELEASES_REPO") or repo
    dry = os.environ.get("DRY_RUN") == "true"
    branch = os.environ.get("GITHUB_REF_NAME", "")
    default = os.environ.get("DEFAULT_BRANCH") or "main"
    run_url = f"{os.environ.get('GITHUB_SERVER_URL', 'https://github.com')}/{repo}/actions/runs/{os.environ.get('GITHUB_RUN_ID', '')}"
    if not dry and branch != default:
        raise RuntimeError(f"a nightly is published from {default} only; this run is on {branch}: use dry_run")

    no_release_running(repo)

    last = feed(releases_repo)
    if os.environ.get("GITHUB_EVENT_NAME") == "schedule":
        done = built_tonight(last, datetime.datetime.now(datetime.timezone.utc).date())
        if done:
            raise Skip(done, again=True)
    head = git("rev-parse", "HEAD")
    hub_now = open("hub.ref").read().strip()
    if not SHA.match(hub_now):
        raise RuntimeError(f"hub.ref isn't a commit: {hub_now!r}")
    # The hub comes into hub.ref through Hub follow's pull requests (hub_follow.py); the
    # night's own bump, which waits for Desk's CI on it, is a manual run's only (BUMP_HUB).
    candidate = hub_green() if os.environ.get("BUMP_HUB") == "true" else None
    ahead, hub_commits = False, []
    if candidate and candidate != hub_now:
        status, hub_commits = hub_compare(hub_now, candidate)
        ahead = status == "ahead"
        if not ahead:
            print(f"hub {short(candidate)} is {status} of hub.ref {short(hub_now)}: hub.ref stays")
    want_bump, reason = decide(head, hub_now, candidate, ahead, last)
    if reason:
        raise Skip(reason)

    sha, hub_ref, override, attention, later = head, hub_now, "", "", False
    gate_in_release = os.environ.get("CI_GATE") == "true"
    if want_bump:
        if dry:
            print(f"dry run: would commit hub.ref {short(candidate)} on a branch, run Desk's CI on it, "
                  f"and fast-forward {default} to it once green")
            print(bump_message(hub_now, candidate, [s for _, s in hub_commits], run_url))
            hub_ref, override = candidate, candidate
        else:
            bumped, why = bump(repo, default, hub_now, candidate, hub_commits, run_url)
            if bumped:
                sha, hub_ref = bumped, candidate
            elif why:
                attention = why
                ATTENTION.append(why)
                print(f"::warning::{why}")

    # The bump was gated as it was made; anything else is gated here, on main's tip as it
    # is now. A dry run, on a branch of its own, gates the commit it is on.
    if sha == head and dry:
        dispatch_ci(repo, branch, default, sha)
        if gate_in_release:
            later = gate_later(repo, sha)
        else:
            gate(repo, sha)
    elif sha == head:
        if gate_in_release:
            sha, caveat, later = pick_tip(repo, default, last)
        else:
            sha, caveat = settle(repo, default, last)
        no_release_running(repo)
        if last and last.get("desk_commit") not in (None, "", sha) and not newer_than_last(sha, last):
            raise Skip(f"{short(sha)}, main's tip with CI passed, doesn't lead on from the last nightly's "
                       f"{short(last['desk_commit'])}, so it isn't built", attention=True)
        hub_ref = git("show", f"{sha}:hub.ref").strip()
        if caveat:
            attention = " ".join(x for x in (attention, caveat) if x)
            ATTENTION.append(caveat)
            print(f"::warning::{caveat}")
        if last and last.get("desk_commit") == sha and last.get("hub_ref") == hub_ref:
            raise Skip(f"nothing changed since the last nightly, {last.get('version')}"
                       + (f"; {attention}" if attention else ""))

    tags = [r["tag_name"] for r in gh_api(f"repos/{releases_repo}/releases?per_page=100")
            if not r["prerelease"] and not r["draft"]]
    # Nightlies come many a day: the latest stable may be past the first page.
    latest = gh_api(f"repos/{releases_repo}/releases/latest", check=False)
    if latest and latest.get("tag_name"):
        tags.append(latest["tag_name"])
    stable = latest_stable(tags)
    today = datetime.datetime.now(datetime.timezone.utc).date()
    version = next_version(stable, today, os.environ.get("GITHUB_RUN_NUMBER", "1"),
                           last.get("version") if last else None)

    # Since the last nightly; before the first, since the latest stable.
    stable_tag = "v{}.{}.{}".format(*stable)
    if last and last.get("desk_commit"):
        since, since_label, hub_from = last["desk_commit"], f"nightly {last.get('version')}", last.get("hub_ref") or hub_now
    else:
        since = git("rev-list", "-n1", stable_tag, check=False) or ""
        since_label = f"Desk {stable_tag[1:]}"
        hub_from = git("show", f"{since}:hub.ref", check=False).strip() if since else hub_now
    changes = []
    if since and run(["git", "merge-base", "--is-ancestor", since, sha], check=False).returncode == 0:
        changes = [s for s in git("log", "--first-parent", "--format=%s", f"{since}..{sha}").splitlines() if s]
    elif since:
        changes = [f"(the commits since {since_label} couldn't be listed: {short(since)} isn't behind {short(sha)})"]
    hub_from = hub_from if SHA.match(hub_from or "") else hub_ref
    brought = []
    if hub_from != hub_ref:
        _, brought = hub_compare(hub_from, hub_ref)
    os.makedirs("notes", exist_ok=True)
    with open("notes/notes.md", "w") as f:
        f.write(notes(version, sha, since_label, changes, hub_from, hub_ref, brought, repo, attention))

    no_release_running(repo)
    output(build="true", version=version, ref=sha, hub_ref=override, ci_gate=str(later).lower(), reason="",
           attention=attention)
    summary(f"### Nightly {version}{' (dry run)' if dry else ''}\n\n"
            f"Desk {short(sha)}, hub {short(hub_ref)}"
            f"{' (the bump it would commit)' if override else ''}."
            f"{' Published once Desk CI passes there.' if later else ''}\n\n"
            + open("notes/notes.md").read())


def mac():
    """ci.yml: whether this run's CI checks the Mac (`mac`). A pull request's checkout is
    its merge commit, whose first parent is the base it merges into."""
    event = os.environ.get("GITHUB_EVENT_NAME", "")
    changed = None
    if event == "pull_request":
        diff = run(["git", "diff", "--no-renames", "--name-only", "HEAD^1", "HEAD"], check=False)
        changed = diff.stdout.splitlines() if diff.returncode == 0 else None
    needed = needs_mac(event, os.environ.get("DRAFT") == "true", changed)
    output(mac=str(needed).lower())
    summary("The Mac checks this change." if needed else
            "No Mac this time: a draft, or nothing the macOS job checks changed. Linux and Windows check it.")


def supersede():
    """ci.yml, on a push to main: main's older CI runs still waiting for a runner give
    their place to this one, unless a nightly under way builds their commit (it waits for
    that CI) or was started at it (before its Build job names the commit)."""
    repo = os.environ["GITHUB_REPOSITORY"]
    nightlies = workflow_runs(repo, NIGHTLY_WORKFLOW)
    held = {r["head_sha"] for r in nightlies} | waited_on(j["name"] for r in nightlies for j in run_jobs(repo, r["id"]))
    older = superseded(workflow_runs(repo, CI, query="&branch=main&event=push"),
                       int(os.environ["GITHUB_RUN_NUMBER"]), held)
    for ci in older:
        if ci["status"] in QUEUED or any(j["status"] in QUEUED for j in run_jobs(repo, ci["id"])):
            run(["gh", "run", "cancel", str(ci["id"]), "--repo", repo], check=False)
            summary(f"Cancelled Desk's CI at {short(ci['head_sha'])}, superseded and still waiting for a runner: "
                    f"{ci['html_url']}")


def until(fetch, done, minutes):
    """`fetch()` once `done` with it, asked every 15 seconds for `minutes`; else None."""
    end = time.time() + minutes * 60
    while time.time() < end:
        found = fetch()
        if found and done(found):
            return found
        time.sleep(15)
    return None


def requeue(repo, ci):
    """Queues Desk's CI run `ci` again, cancelled first while it still goes: its failed and
    cancelled jobs, or all of it when GitHub won't rerun those alone. The (id, attempt) it
    queued again after once its next attempt shows, or None when the run passed meanwhile;
    RuntimeError when it isn't queued again."""
    rid = str(ci["id"])

    def fetch():
        return gh_api(f"repos/{repo}/actions/runs/{rid}", check=False)

    if ci["status"] != "completed":
        run(["gh", "run", "cancel", rid, "--repo", repo], check=False)
        ci = until(fetch, lambda r: r["status"] == "completed", 10)
        if not ci:
            raise RuntimeError(f"Desk's CI run {rid} was cancelled but never stopped")
        if ci["conclusion"] == "success":
            return None
    attempt = ci.get("run_attempt", 1)
    if run(["gh", "run", "rerun", rid, "--failed", "--repo", repo], check=False).returncode != 0:
        run(["gh", "run", "rerun", rid, "--repo", repo])
    if not until(fetch, lambda r: r.get("run_attempt", 1) > attempt, 5):
        raise RuntimeError(f"Desk's CI run {rid} was rerun but no new attempt showed")
    return ci["id"], attempt


def gate_ci():
    """release.yml's ci-gate: Desk's CI passed at the commit built (SHA), waited for as long
    as it is queued or runs (GATE_HOURS at most), queued again when stuck or cancelled
    (REQUEUES times at most, its own cancel included). Nightlies held behind this one
    meanwhile are named."""
    repo, sha, own = os.environ["GITHUB_REPOSITORY"], os.environ["SHA"], os.environ.get("GITHUB_RUN_ID", "")
    start = time.time()
    requeued, requeues, held = None, 0, set()
    while True:
        waited = (time.time() - start) / 60
        if waited > GATE_HOURS * 60:
            print(f"::error::Desk's CI at {short(sha)} didn't pass within {GATE_HOURS} hours, so it isn't published "
                  "yet: rerun this job, and it waits for that CI again.")
            return 1
        try:
            ci = ci_now(repo, sha)
            jobs = run_jobs(repo, ci["id"]) if ci and ci["status"] != "completed" else []
            waiting_jobs = stuck(jobs, datetime.datetime.now(datetime.timezone.utc))
            verdict = gate_verdict(ci, waiting_jobs, requeued, requeues < REQUEUES)
            if verdict == "pass":
                summary(f"Desk's CI passed at {short(sha)}: {ci['html_url']}")
                return 0
            if verdict == "fail":
                print(f"::error::Desk's CI at {short(sha)} ended {ci['conclusion']}, so it isn't published: "
                      f"{ci['html_url']}")
                return 1
            if verdict == "requeue":
                why = "was cancelled" if ci["status"] == "completed" else f"left {', '.join(waiting_jobs)} waiting for a runner"
                print(f"::warning::Desk's CI at {short(sha)} {why}, so it is queued again: {ci['html_url']}")
                requeues += 1
                requeued = requeue(repo, ci) or requeued
                continue
            if not ci and waited > 15:
                print(f"::error::Desk's CI never ran at {short(sha)}, so it isn't published")
                return 1
            behind = {r["html_url"] for r in workflow_runs(repo, NIGHTLY_WORKFLOW, QUEUED) if str(r["id"]) != own}
        except RuntimeError as e:
            print(f"::warning::GitHub didn't do what the gate asked, so it asks again: {e}")
            time.sleep(120)
            continue
        for url in sorted(behind - held):
            summary(f"A nightly waits for this one, which waits for Desk's CI at {short(sha)}: {url}")
        held |= behind
        time.sleep(120)


def waiting():
    """nightly.yml's report: what this nightly, built and signed, waits for when its gate
    gave up (`note`)."""
    repo, sha = os.environ["GITHUB_REPOSITORY"], os.environ.get("REF", "")
    gate = gate_conclusion(run_jobs(repo, os.environ["GITHUB_RUN_ID"]))
    output(note=waiting_note(gate, ci_now(repo, sha), sha) if SHA.match(sha) else "")


def main():
    try:
        plan()
    except Skip as e:
        if e.attention:
            ATTENTION.append(f"No nightly tonight: {e}.")
        output(build="false", version="", ref="", hub_ref="", ci_gate="false", reason=str(e), attention=" ".join(ATTENTION),
               again=str(e.again).lower())
        summary(f"### No nightly tonight\n\n{e}.")
        print(f"::notice::No nightly tonight: {e}")


COMMANDS = {"plan": main, "mac": mac, "supersede": supersede, "gate": gate_ci, "waiting": waiting}

if __name__ == "__main__":
    sys.exit(COMMANDS[sys.argv[1] if len(sys.argv) > 1 else "plan"]())
