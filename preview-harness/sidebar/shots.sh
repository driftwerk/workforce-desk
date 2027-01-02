#!/bin/sh
# Find a session (DW-1391), in each theme and at the widths the sidebar takes:
# sh shots.sh <outdir>, with the harness served (npx vite --config
# preview-harness/sidebar/vite.config.ts). Each theme has a Chrome of its own.
set -e
cd "$(dirname "$0")"
out=$(mkdir -p "${1:-shots}" && cd "${1:-shots}" && pwd)
export PAGE="http://127.0.0.1:${HARNESS_PORT:-5217}/preview-harness/sidebar/index.html"
js='const wait = (ms) => new Promise(r => setTimeout(r, ms)); let f; for (let i = 0; i < 100 && !(f = document.querySelector(".find input")); i++) await wait(100); await document.fonts.ready; await wait(150); const type = async (t) => { f.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(f, t); f.dispatchEvent(new Event("input", { bubbles: true })); await wait(150); }; const key = async (k) => { f.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })); await wait(150); };'
# The page is built on its first load: one picture to throw away.
warm=$(mktemp -d)
W=360 H=400 DEBUG_PORT=9351 node ../threads/shoot.mjs "$warm" warm "" "$js" > /dev/null
rm -r "$warm"
port=9351
for theme in night day tokyo; do
  port=$((port + 1))
  W=360 H=1000 DEBUG_PORT=$port node ../threads/shoot.mjs "$out" \
    "rest-$theme" "theme=$theme" "$js" \
    "acm-$theme" "theme=$theme" "$js await type('ACM');" \
    "one-$theme" "theme=$theme" "$js await type('ACM-88');" \
    "title-$theme" "theme=$theme" "$js await type('backup');" \
    "none-$theme" "theme=$theme" "$js await type('ACM-999');" \
    "needs-$theme" "theme=$theme" "$js await type('ACM-88'); document.querySelector('.find-needs').click();" \
    "more-$theme" "theme=$theme" "$js await type('ACM'); document.querySelector('.find-more').click(); await wait(100); const s = document.querySelector('.side-scroll'); s.scrollTop = s.scrollHeight;" \
    "esc-$theme" "theme=$theme" "$js const s = document.querySelector('.side-scroll'); s.scrollTop = 230; await wait(100); await type('ACM'); await key('ArrowDown'); await key('Escape'); f.blur();" &
done
for w in 220 288 480; do
  port=$((port + 1))
  W=$((w + 40)) H=1000 DEBUG_PORT=$port node ../threads/shoot.mjs "$out" \
    "rest-w$w" "w=$w" "$js" \
    "acm-w$w" "w=$w" "$js await type('ACM');" \
    "needs-w$w" "w=$w" "$js await type('ACM-88'); document.querySelector('.find-needs').click();" \
    "title-w$w" "w=$w" "$js await type('backup');" \
    "place-w$w" "w=$w" "$js await type('devbox');" \
    "group-w$w" "w=$w" "$js await type('globex');" \
    "none-w$w" "w=$w&theme=day" "$js await type('ACM-999');" &
done
wait
