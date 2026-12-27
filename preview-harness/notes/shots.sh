#!/bin/sh
# A boss's DM with its working notes: sh shots.sh <outdir>, with the harness
# served (npx vite --config preview-harness/notes/vite.config.ts).
set -e
cd "$(dirname "$0")"
out=${1:-shots}
mkdir -p "$out"
export PAGE=${PAGE:-http://127.0.0.1:5208/preview-harness/notes/index.html}
top='document.querySelector(".dm-scroll")?.scrollTo(0, 0); await new Promise(r => setTimeout(r, 400));'
for theme in night day; do
  H=2400 W=1440 node ../threads/shoot.mjs "$out" "dm-$theme-1440" "theme=$theme" "$top"
  W=1440 node ../threads/shoot.mjs "$out" "live-$theme-1440" "theme=$theme&live=1" ""
  W=1440 node ../threads/shoot.mjs "$out" "ended-$theme-1440" "theme=$theme&live=1&ended=1" "await new Promise(r => setTimeout(r, 1500));"
done
