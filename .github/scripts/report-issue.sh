#!/usr/bin/env bash
# Keeps one open issue while a scheduled run (nightly.yml, weekly-stable.yml,
# hub-follow.yml) needs a person: opened (or commented on) when a run fails or
# needs attention, closed again by the next run that goes well. A later try of
# a run already out (AGAIN) leaves it as it is.
#
# From the environment:
#   LABEL, TITLE, ABOUT  the issue's label, its title and the label's description
#   NAME                 what the run is called in the issue ("Nightly", "Stable")
#   FEED                 the feed a published build's version shows in; unset for
#                        a run that publishes nothing (hub-follow.yml)
#   PLAN, BUILD          the plan and build jobs' results
#   VERSION, ATTENTION, AGAIN  the plan's outputs
#   WAITING              what a build that is ready waits for before it is published
#                        (nightly.py waiting), when its gate gave up waiting
#   ONCE                 true: what the open issue already says last isn't said again

set -euo pipefail

[ "${AGAIN:-}" != true ] || exit 0

run="${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}"

if [ "$PLAN" != success ] || [ "${BUILD:-}" = failure ] || [ "${BUILD:-}" = cancelled ]; then
    state=failed
    # Linux or Windows failing leaves the rest published: say which.
    if [ -z "${FEED:-}" ]; then
        what="$NAME failed: see the run."
    elif [ -n "${WAITING:-}" ]; then
        what="$NAME $VERSION is built and signed but not published yet: $WAITING"
    elif fed=$(curl -fsSL "$FEED") && [ -n "${VERSION:-}" ] && [ "$(jq -r .version <<<"$fed")" = "$VERSION" ]; then
        what="$NAME $VERSION was published (for $(jq -r '.platforms | keys | join(", ")' <<<"$fed")), but a job or a check after it failed: see the run."
    else
        what="$NAME ${VERSION:-planning} didn't finish (planning $PLAN, build ${BUILD:-not started}) and wasn't published."
    fi
    [ -z "${ATTENTION:-}" ] || what="$what $ATTENTION"
elif [ -n "${ATTENTION:-}" ]; then
    state=attention
    what=$ATTENTION
else
    state=ok
fi

gh label create "$LABEL" --color FBCA04 --description "$ABOUT" --force >/dev/null

existing=$(gh issue list --label "$LABEL" --state open --json number --jq '.[0].number // empty')

if [ "$state" = ok ]; then
    if [ -n "$existing" ]; then
        gh issue close "$existing" --comment "The next run went well: $run"
    fi
    exit 0
fi

if [ -n "$existing" ] && [ "${ONCE:-}" = true ] &&
    [ "$(gh issue view "$existing" --json body,comments --jq '((.comments | last | .body) // .body) | split("\n")[0] | rtrimstr("\r")')" = "$what" ]; then
    exit 0
fi

body=$(mktemp)
{
    echo "$what"
    echo
    echo "Run: $run"
} > "$body"

if [ -z "$existing" ]; then
    gh issue create --title "$TITLE" --label "$LABEL" --body-file "$body"
else
    gh issue comment "$existing" --body-file "$body"
fi
