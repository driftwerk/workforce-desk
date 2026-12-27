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
wait='const wait = (ms) => new Promise(r => setTimeout(r, ms));'
side="$wait const side = (t) => [...document.querySelectorAll(\".sidebar *\")].find(e => !e.children.length && e.textContent.trim() === t).closest(\"button, a, [role=button], [role=treeitem], [tabindex]\").click();"
settle="$side await wait(6000);"
row="$settle document.querySelectorAll(\".threads-row\")[4].click(); await wait(2500);"
found="$wait document.querySelector(\".found-match\").click(); await wait(2500);"
replies="$wait const b = document.querySelector(\".thread-bar\"); b.scrollIntoView({ block: \"center\" }); b.click(); await wait(2500);"
chip="$wait await wait(4000); const c = [...document.querySelectorAll(\".helper-chip\")].find(e => /Quarry/.test(e.textContent)); c.scrollIntoView({ block: \"center\" }); c.click(); await wait(2500);"
quote="$wait await wait(4000); const c = [...document.querySelectorAll(\".answer-quote\")].find(e => /larkspur/i.test(e.textContent)); c.scrollIntoView({ block: \"center\" }); c.click(); await wait(2500);"
hover="$settle const r = document.querySelectorAll(\".threads-row\")[7]; r.dispatchEvent(new MouseEvent(\"mouseover\", { bubbles: true, relatedTarget: document.body })); await wait(900);"
focus="$settle document.body.dispatchEvent(new KeyboardEvent(\"keydown\", { key: \"Tab\", bubbles: true })); document.querySelectorAll(\".threads-row\")[3].focus(); await wait(400);"
back="$row document.querySelector(\".crumb\").click(); await wait(800);"
replace="$row document.querySelectorAll(\".threads-row\")[6].click(); await wait(2500);"
switch="$row side(\"Kestrel\"); await wait(4000);"
leave="$row side(\"Overview\"); await wait(1500);"
comeback="$row side(\"field-ops\"); await wait(1500); side(\"Desk\"); await wait(4000);"
closed="$settle document.querySelector(\".threads-close\").click(); await wait(800);"
reopened="$closed document.querySelector(\".threads-bar-open\").click(); await wait(1500);"
leaveClosed="$settle side(\"field-ops\"); await wait(1500); side(\"Desk\"); await wait(4000);"
for theme in night day; do
  for w in 1440 1100 800; do
    W=$w node shoot.mjs "$out" \
      "rows-$theme-$w" "theme=$theme&hub=old&open=1&n=120" "$settle" \
      "from-list-$theme-$w" "theme=$theme&hub=old&open=1&n=120" "$row" \
      "replace-$theme-$w" "theme=$theme&hub=old&open=1&n=120" "$replace" \
      "with-session-$theme-$w" "theme=$theme&hub=old&open=1&n=120&panel=1" "$row" \
      "from-search-$theme-$w" "theme=$theme&open=1&n=120&find=rate%20limit" "$found" \
      "from-replies-$theme-$w" "theme=$theme&n=120" "$replies" \
      "from-chip-$theme-$w" "theme=$theme&chips=1&n=120" "$chip" \
      "from-quote-$theme-$w" "theme=$theme&chips=1&n=120" "$quote" \
      "hover-$theme-$w" "theme=$theme&hub=old&open=1&n=120" "$hover" \
      "focus-tip-$theme-$w" "theme=$theme&hub=old&open=1&n=120" "$focus" \
      "agent-some-$theme-$w" "theme=$theme&agent=kestrel&open=1&n=120" "$settle" \
      "agent-none-$theme-$w" "theme=$theme&agent=wren&open=1" "" \
      "agent-none-closed-$theme-$w" "theme=$theme&agent=wren" "" \
      "switch-agent-$theme-$w" "theme=$theme&hub=old&open=1&n=120" "$switch" \
      "leave-open-$theme-$w" "theme=$theme&hub=old&open=1&n=120" "$leave" \
      "room-no-threads-$theme-$w" "theme=$theme&hub=old&open=1&n=120" "$row side(\"field-ops\"); await wait(1500);" \
      "return-open-$theme-$w" "theme=$theme&hub=old&open=1&n=120" "$comeback" \
      "return-closed-$theme-$w" "theme=$theme&hub=old&n=120" "$leaveClosed" \
      "closed-bar-$theme-$w" "theme=$theme&n=120" "" \
      "closes-$theme-$w" "theme=$theme&hub=old&open=1&n=120" "$closed" \
      "reopens-$theme-$w" "theme=$theme&hub=old&open=1&n=120" "$reopened" \
      "dashboard-no-threads-$theme-$w" "theme=$theme&view=dashboard&open=1&n=120&pick=t-desk-0" "" \
      "board-no-threads-$theme-$w" "theme=$theme&view=board&open=1&n=120" "" \
      "settings-no-threads-$theme-$w" "theme=$theme&open=1&n=120&settings=1" ""
  done
  W=800 node shoot.mjs "$out" "back-$theme-800" "theme=$theme&hub=old&open=1&n=120" "$back"
done
