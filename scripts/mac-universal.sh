#!/bin/bash
# One Desk.app for both Macs from the two the release builds side by side
# (tauri build --target aarch64-apple-darwin, and x86_64-apple-darwin), as
# `tauri build --target universal-apple-darwin` makes it: every program in
# it joined with lipo, everything else the same in both and kept as it is.
#
#   scripts/mac-universal.sh ARM.app INTEL.app OUT.app
#
# Fails, saying what, when the two hold different files, a file other than a
# program differs, or a program isn't for its app's Mac. Any signature the
# builds left (_CodeSignature) is dropped: the release signs OUT.app.
set -euo pipefail

say() { printf '\033[1m==> %s\033[0m\n' "$*" >&2; }
die() { printf 'mac-universal: %s\n' "$*" >&2; exit 1; }

[ $# = 3 ] || die "usage: $0 ARM.app INTEL.app OUT.app"
arm=$(cd "$1" && pwd) intel=$(cd "$2" && pwd) out=$3

# Paths, links with their targets, and which are folders: the same in both.
listing() {
  (cd "$1" && find . -path '*/_CodeSignature' -prune -o -print | sort | while IFS= read -r p; do
    if [ -L "$p" ]; then echo "$p -> $(readlink "$p")"; elif [ -d "$p" ]; then echo "$p/"; else echo "$p"; fi
  done)
}
diff <(listing "$arm") <(listing "$intel") >&2 || die "the two apps don't hold the same files (above: < arm, > intel)"

rm -rf "$out"
mkdir -p "$(dirname "$out")"
ditto "$arm" "$out"
find "$out" -name _CodeSignature -type d -prune -exec rm -rf {} +

joined=0
while IFS= read -r -d '' f; do
  a="$arm/$f" i="$intel/$f"
  if a_arch=$(lipo -archs "$a" 2>/dev/null) && i_arch=$(lipo -archs "$i" 2>/dev/null); then
    case "$a_arch" in *arm64*) ;; *) die "$f in the Apple Silicon app is for $a_arch" ;; esac
    case "$i_arch" in *x86_64*) ;; *) die "$f in the Intel app is for $i_arch" ;; esac
    if [ "$a_arch" = "$i_arch" ]; then
      # Already for both (a universal library both builds bundle).
      cmp -s "$a" "$i" || die "$f is for $a_arch in both apps, and they differ"
      continue
    fi
    rm -f "$out/$f"
    lipo -create -output "$out/$f" "$a" "$i"
    chmod "$(stat -f %Lp "$a")" "$out/$f"
    say "$f: $(lipo -archs "$out/$f")"
    joined=$((joined + 1))
  else
    cmp -s "$a" "$i" || die "$f differs between the two apps"
  fi
done < <(cd "$arm" && find . -path '*/_CodeSignature' -prune -o -type f -print0)

[ "$joined" -gt 0 ] || die "no programs to join"
say "$out: $joined programs for both Macs"
