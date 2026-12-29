#!/bin/bash
# Runs its arguments and logs the memory they need: anon + swap in MB (page
# cache, which the kernel can drop, is left out), read every 5 seconds from
# the cgroup it runs in (a job's container's in backend-build.yml) and
# printed every 10, with what the whole machine has left. The last line's
# oom_kill goes up when the kernel killed one of them for memory, whether
# the container or the machine ran out. Only a log: where there are no
# figures the arguments just run, and the exit code is always theirs.
cgroup=/sys/fs/cgroup$(sed -n 's/^0:://p' /proc/self/cgroup 2>/dev/null)
most_file=$(mktemp 2>/dev/null) || most_file=/dev/null

killed() { awk '$1 == "oom_kill" { print $2 }' "$cgroup/memory.events" 2>/dev/null; }
machine() {
  awk '{ mb[$1] = int($2 / 1024) } END { print "machine: " mb["MemAvailable:"] " of " mb["MemTotal:"] " MB available, swap " mb["SwapFree:"] " of " mb["SwapTotal:"] " MB free" }' /proc/meminfo
}

log() {
  local most=0 readings=0 anon swap
  while sleep 5 >/dev/null 2>&1; do
    anon=$(awk '$1 == "anon" { print int($2 / 1048576) }' "$cgroup/memory.stat")
    swap=$(awk '{ print int($1 / 1048576) }' "$cgroup/memory.swap.current")
    [ -n "$anon" ] && [ -n "$swap" ] || continue
    [ $((anon + swap)) -le "$most" ] || most=$((anon + swap))
    echo "$most" >"$most_file"
    [ $((++readings % 2)) = 0 ] || continue
    echo "[memory] $(date -u +%T) anon $anon + swap $swap = $((anon + swap)) MB, most $most MB; $(machine); disk free $(df -Ph . | awk 'NR == 2 { print $4 }')"
  done 2>/dev/null
}

logger=
if [ -r "$cgroup/memory.stat" ] && [ -r "$cgroup/memory.swap.current" ]; then
  before=$(killed)
  echo "[memory] start: figures from $cgroup, memory.max $(cat "$cgroup/memory.max" 2>/dev/null); $(machine 2>/dev/null)"
  log &
  logger=$!
else
  echo "[memory] no figures to read here: running without the log"
fi

"$@"
status=$?

if [ -n "$logger" ]; then
  { kill "$logger" && wait "$logger"; } 2>/dev/null
  most=$(cat "$most_file" 2>/dev/null)
  after=$(killed)
  echo "[memory] end: most ${most:-unknown} MB, oom_kill ${before:-unknown} before and ${after:-unknown} after, exit code $status"
fi
[ "$most_file" = /dev/null ] || rm -f "$most_file" 2>/dev/null
exit "$status"
