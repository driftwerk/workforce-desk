#!/bin/bash
# The hub program Desk ships ("Desk Agents"), built one way only: the hub at
# hub.ref, `workforce` from workforce-cli, in release mode, from Desk's own
# folder, so Desk's toolchain (stable) and .cargo/config.toml apply as they
# always have. build-sidecars.sh builds it with this script, and so does the
# hub's CI (driftwerk/workforce, .github/workflows/desk-bins.yml) on every
# push to its main, ahead of time, for each target Desk ships. A release
# takes the hub's prebuilt program when its recipe is this checkout's, and
# builds it from source otherwise.
#
#   scripts/hub-bin.sh recipe TARGET
#       how the program for TARGET is built, as text: the command, its
#       environment, the toolchain and a checksum of each file that shapes
#       the build. Two builds with the same recipe and hub commit are the
#       same build.
#   scripts/hub-bin.sh build TARGET HUB OUT
#       builds the hub checkout HUB for TARGET and puts the program, as
#       cargo made it (not stripped), at OUT/workforce, with OUT/manifest:
#       the recipe, the hub commit and the program's sha256.
#       HUB_TARGET_DIR is the cargo target dir (default HUB/target).
#   scripts/hub-bin.sh check TARGET DIR HUB_SHA
#       DIR/workforce is a build of HUB_SHA for TARGET by this checkout's
#       recipe (DIR/manifest), and its checksum agrees; fails saying why.
#   scripts/hub-bin.sh fetch TARGET HUB_SHA DIR
#       the hub CI's build of HUB_SHA for TARGET, into DIR/TARGET, checked:
#       only from a push to main: its provenance (built by desk-bins.yml in
#       driftwerk/workforce, from main), its commit and checksum (build-sidecars.sh checks its recipe where it
#       builds, with `check`). Waits for a build of that commit still
#       running, up to HUB_BIN_WAIT_MINUTES (default 150: even a warm Mac
#       build of the hub took 51–92 min on 12/10, and building it here instead
#       takes longer). Needs gh and GH_TOKEN. Fails, saying why, when there is
#       none; the caller builds from source.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
HUB_REPO=${HUB_BIN_REPO:-driftwerk/workforce}
WORKFLOW=desk-bins.yml

say() { printf '\033[1m==> %s\033[0m\n' "$*" >&2; }
die() { printf 'hub-bin: %s\n' "$*" >&2; exit 1; }

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | awk '{ print $1 }'; }

# The manylinux image backend-build.yml builds the Linux backend in, for ARCH.
image() {
  grep -o "quay.io/pypa/manylinux_2_28_$1:[^ ]*" "$root/.github/workflows/backend-build.yml" | head -1
}

recipe() {
  local t=$1
  echo "recipe 1"
  echo "target $t"
  echo "command cargo build --release --locked -p workforce-cli --bin workforce --target $t"
  echo "env CARGO_INCREMENTAL=0 CARGO_PROFILE_RELEASE_DEBUG=0"
  # From Desk's folder, as cargo runs here: its toolchain, its config.
  echo "toolchain $(cd "$root" && rustc -V)"
  echo "cargo-config $(sha256 "$root/.cargo/config.toml")"
  # This script's build and recipe as bash reads them (fetching and checking
  # can change without making every hub build another).
  echo "script $(declare -f recipe build image | sha256 /dev/stdin)"
  case "$t" in
    *-linux-gnu)
      # The Linux backend's: inside manylinux_2_28, with OpenSSL linked in
      # (OPENSSL_STATIC=1, from scripts/openssl-static.sh) as it builds it.
      local img
      img=$(image "${t%%-*}")
      [ -n "$img" ] || die "no manylinux image for ${t%%-*} in backend-build.yml"
      echo "image $img"
      echo "openssl OPENSSL_STATIC=${OPENSSL_STATIC:-} $(sha256 "$root/scripts/openssl-static.sh")"
      ;;
  esac
}

build() {
  local t=$1 hub out
  hub=$(cd "$2" && pwd)
  mkdir -p "$3"
  out=$(cd "$3" && pwd)
  local target_dir=${HUB_TARGET_DIR:-$hub/target}
  (
    cd "$root"
    rustup target add "$t" >/dev/null
    CARGO_INCREMENTAL=0 CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_TARGET_DIR="$target_dir" \
      cargo build --release --locked -p workforce-cli --bin workforce --target "$t" \
      --manifest-path "$hub/Cargo.toml"
  )
  cp "$target_dir/$t/release/workforce" "$out/workforce"
  {
    recipe "$t"
    echo "hub $(git -C "$hub" rev-parse HEAD)"
    echo "sha256 $(sha256 "$out/workforce")"
  } > "$out/manifest"
}

check() {
  local t=$1 dir=$2 want=$3
  [ -f "$dir/workforce" ] && [ -f "$dir/manifest" ] || die "no program and manifest in $dir"
  local got
  got=$(sed -n 's/^hub //p' "$dir/manifest")
  [ "$got" = "$want" ] || die "$dir holds hub ${got:-?}, not $want"
  got=$(sed -n 's/^sha256 //p' "$dir/manifest")
  [ "$got" = "$(sha256 "$dir/workforce")" ] || die "$dir/workforce doesn't match its manifest's sha256"
  if ! diff <(recipe "$t") <(grep -v '^hub \|^sha256 ' "$dir/manifest") >&2; then
    die "$dir was built by another recipe (above: < this checkout's, > the build's)"
  fi
}

# The newest run of desk-bins.yml that a push to main started for HUB_SHA, as
# "id status conclusion".
hub_run() {
  gh api "repos/$HUB_REPO/actions/workflows/$WORKFLOW/runs?head_sha=$1&event=push&branch=main&per_page=20" \
    --jq '[.workflow_runs[] | select(.event == "push" and .head_branch == "main")]
          | sort_by(.created_at) | last | select(.) | "\(.id) \(.status) \(.conclusion)"'
}

fetch() {
  local t=$1 want=$2 dest=$3 deadline run id status conclusion
  command -v gh >/dev/null || die "gh is needed to fetch the hub's build"
  deadline=$(( $(date +%s) + ${HUB_BIN_WAIT_MINUTES:-150} * 60 ))
  while :; do
    run=$(hub_run "$want") || die "couldn't ask $HUB_REPO for its builds of $want"
    [ -n "$run" ] || die "$HUB_REPO has no $WORKFLOW run from a push to main for $want"
    read -r id status conclusion <<<"$run"
    if [ "$status" = completed ]; then
      [ "$conclusion" = success ] || die "$HUB_REPO's $WORKFLOW run $id for $want ended $conclusion"
      break
    fi
    [ "$(date +%s)" -lt "$deadline" ] || die "$HUB_REPO's $WORKFLOW run $id for $want still $status"
    say "waiting for the hub's build of $want for $t (run $id, $status)"
    sleep 60
  done
  dest="$dest/$t"
  rm -rf "$dest"
  mkdir -p "$dest"
  gh run download "$id" --repo "$HUB_REPO" --name "desk-bins-$t" --dir "$dest" ||
    die "couldn't download desk-bins-$t from run $id (expired?)"
  gh attestation verify "$dest/workforce" --repo "$HUB_REPO" \
    --signer-workflow "$HUB_REPO/.github/workflows/$WORKFLOW" \
    --source-ref refs/heads/main >/dev/null ||
    die "$dest/workforce has no provenance from $HUB_REPO's $WORKFLOW on main"
  [ "$(sed -n 's/^hub //p' "$dest/manifest")" = "$want" ] || die "the build in run $id isn't of $want"
  [ "$(sed -n 's/^sha256 //p' "$dest/manifest")" = "$(sha256 "$dest/workforce")" ] ||
    die "the build in run $id doesn't match its manifest's sha256"
  chmod 755 "$dest/workforce"
  say "the hub's build of $want for $t (run $id), checked"
}

cmd=${1:-}
shift || true
case "$cmd" in
  recipe) [ $# = 1 ] || die "usage: $0 recipe TARGET"; recipe "$1" ;;
  build) [ $# = 3 ] || die "usage: $0 build TARGET HUB OUT"; build "$@" ;;
  check) [ $# = 3 ] || die "usage: $0 check TARGET DIR HUB_SHA"; check "$@" ;;
  fetch) [ $# = 3 ] || die "usage: $0 fetch TARGET HUB_SHA DIR"; fetch "$@" ;;
  image) [ $# = 1 ] || die "usage: $0 image ARCH"; image "$1" ;;
  *) die "usage: $0 recipe|build|check|fetch|image …" ;;
esac
