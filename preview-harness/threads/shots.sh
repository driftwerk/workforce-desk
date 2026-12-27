#!/bin/sh
# Every shot the Threads view's PR carries: sh shots.sh <outdir>, with the
# harness served (npx vite --config preview-harness/threads/vite.config.ts).
set -e
cd "$(dirname "$0")"
out=${1:-shots}
mkdir -p "$out"
open_close='document.querySelector(".threads-close").click(); await new Promise(r => setTimeout(r, 400));'
reopen="$open_close document.querySelector(\".threads-bar-open\").click();"
for theme in night day; do
  W=1440 node shoot.mjs "$out" "open-$theme-1440" "theme=$theme&open=1&pick=t-desk-0" "" "list-$theme-1440" "theme=$theme&open=1" "" "closed-$theme-1440" "theme=$theme&pick=t-desk-0" ""
  W=1100 node shoot.mjs "$out" "open-$theme-1100" "theme=$theme&open=1&pick=t-desk-0" "" "list-$theme-1100" "theme=$theme&open=1" "" "closed-$theme-1100" "theme=$theme" ""
  W=800 node shoot.mjs "$out" "narrow-thread-$theme-800" "theme=$theme&open=1&pick=t-desk-0" "" "narrow-list-$theme-800" "theme=$theme&open=1" "" "closed-$theme-800" "theme=$theme" ""
done
W=1440 node shoot.mjs "$out" \
  cycle-1-open "open=1&pick=t-desk-0" "" \
  cycle-2-closed "open=1&pick=t-desk-0" "$open_close" \
  cycle-3-reopened "open=1&pick=t-desk-0" "$reopen" \
  session-open-list-1440 "open=1&panel=1" "" \
  session-open-thread-1440 "open=1&panel=1&pick=t-desk-0" "" \
  old-thread-unloaded-1440 "open=1&pick=t-desk-40" "" \
  room-thread-1440 "open=1&pick=rp-0" "" \
  long-name-1440 "open=1&pick=t-desk-15" "" \
  needs-tab-1440 "open=1&tab=needs" "" \
  scrolled-300-1440 "open=1" 'const s = document.querySelector(".threads-scroll"); for (let i = 0; i < 8; i++) { s.scrollTop = s.scrollHeight; await new Promise(r => setTimeout(r, 500)); }' \
  empty-1440 "open=1&n=0" "" \
  empty-closed-1440 "n=0" "" \
  older-hub-open-1440 "hub=old&open=1&pick=t-desk-0" "" \
  older-hub-closed-1440 "hub=old" "" \
  down-night-1440 "down=1&open=1&pick=rp-0" "" \
  down-day-1440 "theme=day&down=1&open=1&pick=rp-0" ""
# Search (DW-1231 D3): results by thread, a match opened at its reply, and
# the search inside a thread, with messy data and an older hub.
jump='document.querySelector(".found-match").click(); await new Promise(r => setTimeout(r, 1500));'
room='[...document.querySelectorAll(".found-thread")].find(t => /field-ops|releases/.test(t.textContent)).querySelector(".found-match").click(); await new Promise(r => setTimeout(r, 2500));'
for theme in night day; do
  for w in 1440 1100 800; do
    W=$w node shoot.mjs "$out" "search-$theme-$w" "theme=$theme&open=1&find=rate%20limit" "" "jump-$theme-$w" "theme=$theme&open=1&find=rate%20limit" "$jump"
  done
done
W=1440 node shoot.mjs "$out" \
  search-none-1440 "open=1&find=zebra%20quokka" "" \
  search-none-day-1440 "theme=day&open=1&find=zebra%20quokka" "" \
  search-long-1440 "open=1&find=webhook" "" \
  search-many-scrolled-1440 "open=1&find=rate" 'const s = document.querySelector(".threads-scroll"); for (let i = 0; i < 6; i++) { s.scrollTop = s.scrollHeight; await new Promise(r => setTimeout(r, 400)); }' \
  search-older-hub-1440 "hub=old&open=1&find=rate%20limit" "" \
  search-older-hub-day-1440 "theme=day&hub=old&open=1&find=rate%20limit" "" \
  search-rooms-down-1440 "down=1&open=1&find=rate%20limit" "" \
  search-in-thread-1440 "open=1&pick=t-desk-0&in=CI&at=t-desk-0-d" "" \
  search-in-thread-day-1440 "theme=day&open=1&pick=t-desk-0&in=CI&at=t-desk-0-d" "" \
  search-gone-1440 "open=1&pick=t-desk-0&in=CI&at=gone" ""
for w in 1440 1100; do
  W=$w node shoot.mjs "$out" "search-unreadable-$w" "earlier=fail&open=1&pick=t-desk-180&in=quokka" 'await new Promise(r => setTimeout(r, 3000));'
done
# A match many pages back in a thread far down the list, a hub that never
# answers, an older hub paged and asked inside a thread, and a word matched
# by its stem.
within='const s = document.querySelector("select[aria-label=In]"); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "open"); s.dispatchEvent(new Event("change", { bubbles: true })); await new Promise(r => setTimeout(r, 1500));'
more='document.querySelector(".found-more").click(); await new Promise(r => setTimeout(r, 1500));'
W=1440 node shoot.mjs "$out" \
  search-hang-1440 "hang=1&open=1&find=rate%20limit" 'await new Promise(r => setTimeout(r, 16000));' \
  search-older-more-1440 "hub=old&page=3&open=1&find=rate%20limit" "$more" \
  search-older-in-thread-1440 "hub=old&open=1&pick=t-desk-0&find=rate%20limit" "$within" \
  search-stem-1440 "open=1&find=limits" "$jump" \
  search-header-long-1440 "open=1&pick=t-desk-180&in=quokka" 'await new Promise(r => setTimeout(r, 4000));' \
  jump-long-1440 "open=1&find=quokka" 'document.querySelector(".found-match").click(); await new Promise(r => setTimeout(r, 5000));' \
  search-room-1440 "open=1&find=metadata" "" \
  jump-room-1440 "open=1&find=metadata" "$room" \
  search-room-in-thread-1440 "open=1&pick=rp-0&in=metadata" 'await new Promise(r => setTimeout(r, 2500));' 
# Helper chips and answer rows (DW-1231 D1): main's conversation with a boss
# whose threads are helpers, a chip in each state under the person's asks,
# its answers quoted in main and drawn in their thread, a thread of notes
# alone, Stop and Resume, on a hub before the paged listing (h1), one with
# it (h2) and an older hub without helpers' threads.
resume='[...document.querySelectorAll(".threads-pane-stop")].find(b => b.textContent === "Resume").click(); await new Promise(r => setTimeout(r, 1200));'
for theme in night day; do
  for w in 1440 1100 800; do
    H=2600 W=$w node shoot.mjs "$out" "chips-$theme-$w" "theme=$theme&chips=1" ""
  done
  W=1440 node shoot.mjs "$out" \
    "chips-thread-running-$theme-1440" "theme=$theme&chips=1&open=1&pick=a-run" "" \
    "chips-thread-done-$theme-1440" "theme=$theme&chips=1&open=1&pick=a-done" "" \
    "chips-thread-failed-$theme-1440" "theme=$theme&chips=1&open=1&pick=a-fail" "" \
    "chips-thread-notes-$theme-1440" "theme=$theme&chips=1&open=1&pick=a-notes" "" \
    "chips-thread-earlier-$theme-1440" "theme=$theme&chips=1&open=1&pick=a-earlier" 'await new Promise(r => setTimeout(r, 1500));'
done
top='document.querySelector(".dm-scroll").scrollTop = 0; await new Promise(r => setTimeout(r, 400));'
H=1800 W=1440 node shoot.mjs "$out" \
  chips-top-night-1440 "chips=1" "$top" \
  chips-top-day-1440 "theme=day&chips=1" "$top" \
  chips-h2-1440 "chips=1&hub=h2" "" \
  chips-older-hub-1440 "chips=1&hub=old" "" \
  chips-older-hub-day-1440 "theme=day&chips=1&hub=old" ""
W=1440 node shoot.mjs "$out" \
  chips-older-hub-thread-1440 "chips=1&hub=old&open=1&pick=a-run" "" \
  chips-thread-resume-refused-1440 "chips=1&open=1&pick=a-stop" "$resume" \
  chips-thread-needs-1440 "chips=1&open=1&pick=a-needs" "" \
  chips-older-hub-earlier-1440 "chips=1&hub=old&open=1&pick=a-earlier" 'await new Promise(r => setTimeout(r, 1500));' \
  chips-closed-bar-1440 "chips=1&pick=a-run" ""
W=1100 node shoot.mjs "$out" chips-thread-1100 "chips=1&open=1&pick=a-run" ""
W=800 node shoot.mjs "$out" chips-thread-800 "chips=1&open=1&pick=a-run" ""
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
