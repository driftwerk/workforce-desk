#!/bin/sh
# Every shot the Threads rework (DW-1231) carries: sh shots.sh <outdir>, with
# the harness served (npx vite --config preview-harness/threads/vite.config.ts;
# HARNESS_PORT=<port> if it is served elsewhere). An older hub that names no thread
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
replace="$row document.querySelector(\".threads-bar-open\")?.click(); await wait(1500); document.querySelectorAll(\".threads-row\")[6].click(); await wait(2500);"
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
# Old work channels (DW-1231 D4): no Work column; a boss that still runs
# channels has each listed in Threads by its work, marked and counted, its
# question in Needs you too; and a hub that retired them (h0).
# At 800 Threads covers main, so it is opened after main has been read, as
# a person does; channels-cold-800 is Threads open from the start, before
# Desk has read the boss's channels: plain threads until main is opened.
threads='await new Promise(r => setTimeout(r, 1500)); [...document.querySelectorAll("button")].find(b => /Threads/.test(b.textContent)).click(); await new Promise(r => setTimeout(r, 1500));'
oldch='const s = document.querySelector("select[aria-label=Where]"); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "retired"); s.dispatchEvent(new Event("change", { bubbles: true })); await new Promise(r => setTimeout(r, 600));'
for theme in night day; do
  for w in 1440 1100 800; do
    W=$w node shoot.mjs "$out" \
      "channels-main-$theme-$w" "theme=$theme&channels=1" "" \
      "channels-list-$theme-$w" "theme=$theme&channels=1" "$threads" \
      "channels-question-$theme-$w" "theme=$theme&channels=1&open=1&pick=p-o-spam" "" \
      "channels-needs-$theme-$w" "theme=$theme&channels=1&view=needs" ""
  done
done
W=1440 node shoot.mjs "$out" \
  channels-only-old-1440 "channels=1&open=1" "$oldch" \
  channels-running-1440 "channels=1&open=1&pick=p-o-larkspur" "" \
  channels-failing-1440 "channels=1&open=1&pick=p-o-restore" "" \
  channels-stopped-day-1440 "theme=day&channels=1&open=1&pick=p-o-key" "" \
  channels-archived-1440 "channels=1&open=1&pick=p-o-audit" "" \
  channels-h0-list-1440 "channels=1&hub=h0&open=1" "" \
  channels-h0-thread-1440 "channels=1&hub=h0&open=1&pick=p-o-spam" "" \
  channels-h0-main-day-1440 "theme=day&channels=1&hub=h0" ""
W=800 node shoot.mjs "$out" channels-cold-800 "theme=day&channels=1&open=1" ""
# A hub that retired its channels and lists the retired ones (h0, retired=1):
# each an old channel in Threads by its work's name, with what's unread in
# it and no mark, a plain thread to reply in; main's pointer opens it.
spam="$threads [...document.querySelectorAll(\".threads-row\")].find(r => /spamming/.test(r.textContent)).click(); await new Promise(r => setTimeout(r, 2500));"
pointer='await new Promise(r => setTimeout(r, 2500)); document.querySelector("[data-message-id=p-o-spam]").scrollIntoView({ block: "center" }); await new Promise(r => setTimeout(r, 600));'
for theme in night day; do
  for w in 1440 1100 800; do
    W=$w node shoot.mjs "$out" \
      "channels-retired-list-$theme-$w" "theme=$theme&channels=1&hub=h0&retired=1" "$threads" \
      "channels-retired-thread-$theme-$w" "theme=$theme&channels=1&hub=h0&retired=1" "$spam"
  done
done
W=1440 node shoot.mjs "$out" \
  channels-retired-main-day-1440 "theme=day&channels=1&hub=h0&retired=1" "$pointer" \
  channels-retired-only-old-1440 "channels=1&hub=h0&retired=1&open=1" "$oldch"
