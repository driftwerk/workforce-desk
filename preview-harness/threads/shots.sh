#!/bin/sh
# Every shot the Threads rework (DW-1231) carries: sh shots.sh <outdir>, with
# the harness served (npx vite --config preview-harness/threads/vite.config.ts;
# PORT=<port> if it is served elsewhere). An older hub that names no thread
# lists 84 messy ones: working-note starts, "#ok" openings, quotes, long
# lines, and starts its hub can't find.
set -e
cd "$(dirname "$0")"
out=${1:-shots}
mkdir -p "$out"
settle='await new Promise(r => setTimeout(r, 6000));'
row="$settle document.querySelectorAll(\".threads-row\")[4].click(); await new Promise(r => setTimeout(r, 2500));"
found='document.querySelector(".found-match").click(); await new Promise(r => setTimeout(r, 2500));'
replies='const b = document.querySelector(".thread-bar"); b.scrollIntoView({ block: "center" }); b.click(); await new Promise(r => setTimeout(r, 2500));'
hover="$settle const r = document.querySelectorAll(\".threads-row\")[7]; r.dispatchEvent(new MouseEvent(\"mouseover\", { bubbles: true, relatedTarget: document.body })); await new Promise(r => setTimeout(r, 900));"
focus="$settle document.querySelectorAll(\".threads-row\")[3].focus(); await new Promise(r => setTimeout(r, 400));"
back="$row document.querySelector(\".crumb\").click(); await new Promise(r => setTimeout(r, 800));"
for theme in night day; do
  for w in 1440 1100 800; do
    W=$w node shoot.mjs "$out" \
      "rows-$theme-$w" "theme=$theme&hub=old&open=1&n=120" "$settle" \
      "from-list-$theme-$w" "theme=$theme&hub=old&open=1&n=120" "$row" \
      "from-search-$theme-$w" "theme=$theme&open=1&n=120&find=rate%20limit" "$found" \
      "from-replies-$theme-$w" "theme=$theme&n=120" "$replies" \
      "hover-$theme-$w" "theme=$theme&hub=old&open=1&n=120" "$hover"
  done
  W=800 node shoot.mjs "$out" "back-$theme-800" "theme=$theme&hub=old&open=1&n=120" "$back"
  W=1440 node shoot.mjs "$out" \
    "focus-tip-$theme-1440" "theme=$theme&hub=old&open=1&n=120" "$focus" \
    "agent-none-$theme-1440" "theme=$theme&agent=wren&open=1" "" \
    "agent-none-closed-$theme-1440" "theme=$theme&agent=wren" "" \
    "agent-some-$theme-1440" "theme=$theme&agent=kestrel&open=1&n=120" "$settle" \
    "agent-some-thread-$theme-1440" "theme=$theme&agent=kestrel&open=1&n=120&pick=t-kestrel-1" "$settle" \
    "closed-bar-$theme-1440" "theme=$theme&n=120" "" \
    "dashboard-no-threads-$theme-1440" "theme=$theme&view=dashboard&open=1&n=120&pick=t-desk-0" "" \
    "board-no-threads-$theme-1440" "theme=$theme&view=board&open=1&n=120" ""
done
