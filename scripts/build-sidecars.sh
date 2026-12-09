#!/bin/bash
# Release sidecars for Desk: desk-hubd (Desk Helper), the hub and its
# memory store, vellev, built in release mode for each target, stripped, and
# put where Tauri looks for them under each system's names. On macOS
# ("Desk Helper", "Desk Agents", "Desk Memory") they are also joined into
# universal binaries:
#
#   src-tauri/binaries/Desk Helper-universal-apple-darwin   (the bundler)
#   src-tauri/binaries/Desk Helper-<arch>-apple-darwin      (tauri-build, per arch)
#
# On Linux (desk-helper, desk-agents, desk-memory) there is one target:
#
#   src-tauri/binaries/desk-helper-x86_64-unknown-linux-gnu
#
# The hub is built from the commit in hub.ref and vellev from the one in
# vellev.ref, so Desk ships with the hub and store it was tested with.
#
#   HUB_SOURCE      a checkout of driftwerk/workforce to build as it is (CI
#                   checks hub.ref out here; in development, your own clone).
#                   Its HEAD must be hub.ref unless HUB_ANY_REF=1.
#   HUB_REPO        where to fetch hub.ref from when HUB_SOURCE is unset
#                   (default git@github.com:driftwerk/workforce.git; a local
#                   clone works too and shares its objects)
#   HUB_CACHE       where that checkout lives (default <cache>/desk-build/hub, the
#                   cache being ~/Library/Caches on macOS, $XDG_CACHE_HOME or
#                   ~/.cache on Linux)
#   HUB_TARGET_DIR  the hub's cargo target dir (default <hub>/target)
#   VELLEV_SOURCE, VELLEV_ANY_REF, VELLEV_REPO, VELLEV_CACHE, VELLEV_TARGET_DIR
#                   the same for vellev and vellev.ref (VELLEV_REPO defaults
#                   to https://github.com/driftwerk/vellev.git)
#   ORT_SHARED      on Linux, 1 links Microsoft's ONNX Runtime from its
#                   NuGet package (scripts/onnxruntime.sh, in ORT_DIR,
#                   default <cache>/onnxruntime-<arch>) instead of ort's own,
#                   which needs glibc 2.38: the backend for machines and WSL.
#                   It is a shared library, which the memory store finds
#                   beside itself, so it is put beside the programs too:
#                   src-tauri/binaries/libonnxruntime.so.1-<target>
#   POSTGRES_ARCHIVE on Linux, the Postgres scripts/postgres-linux.sh built
#                   (its .tar.gz), for desk-hubd to embed instead of
#                   theseus-rs' build, which needs glibc 2.36: the backend
#                   for machines and WSL. It replaces the download
#                   postgresql_embedded keeps in ~/.theseus/postgresql.
#   HUB_PREBUILT_DIR  the hub CI's builds of hub.ref, one folder per target
#                   (scripts/hub-bin.sh fetch): used in place of building the
#                   hub when its recipe is this checkout's
#   VELLEV_BIN_CACHE  a folder that keeps vellev as built, per target, for
#                   the next build at the same vellev.ref (the caller keys
#                   it by whatever else shapes the build)
#   TARGETS         targets (default "aarch64-apple-darwin x86_64-apple-darwin" on
#                   macOS, this machine's elsewhere); one target skips the
#                   universal binary
#   MIN_FREE_GB     refuse to start with less free disk than this (default 30)
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
bin="$root/src-tauri/binaries"
ref=$(tr -d '[:space:]' < "$root/hub.ref")
vellev_ref=$(tr -d '[:space:]' < "$root/vellev.ref")
case "$(uname -s)" in
  Darwin)
    targets=${TARGETS:-aarch64-apple-darwin x86_64-apple-darwin}
    cache=$HOME/Library/Caches/desk-build
    names=("Desk Helper" "Desk Agents" "Desk Memory")
    ;;
  Linux)
    targets=${TARGETS:-$(rustc -vV | sed -n 's/^host: //p')}
    cache=${XDG_CACHE_HOME:-$HOME/.cache}/desk-build
    names=(desk-helper desk-agents desk-memory)
    ;;
  *) printf 'build-sidecars: builds on macOS and Linux (Windows ships the Linux backend)\n' >&2; exit 1 ;;
esac
min_free=${MIN_FREE_GB:-30}

say() { printf '\033[1m==> %s\033[0m\n' "$*" >&2; }
die() { printf 'build-sidecars: %s\n' "$*" >&2; exit 1; }

# Free gigabytes, read the same way from BSD and GNU df.
free_gb() { df -Pk "$1" | awk 'NR == 2 { print int($4 / 1048576) }'; }

# ── Sources at their refs ────────────────────────────────────────────────
# checkout NAME REF SOURCE ANY_REF REPO CACHE: prints the checkout's path.
checkout() {
  local name=$1 want=$2 source=$3 any=$4 repo=$5 cache=$6 dir head
  if [ -n "$source" ]; then
    dir=$(cd "$source" && pwd)
    head=$(git -C "$dir" rev-parse HEAD)
    if [ "$head" != "$want" ] && [ "$any" != 1 ]; then
      die "$dir is at $head, $name.ref says $want ($(echo "$name" | tr a-z A-Z)_ANY_REF=1 builds it anyway)"
    fi
  else
    dir=$cache
    if [ ! -d "$dir/.git" ]; then
      say "cloning $name into $dir"
      mkdir -p "$(dirname "$dir")"
      if [ -d "$repo" ]; then
        git clone --quiet --shared --no-checkout "$repo" "$dir"
      else
        git clone --quiet --filter=blob:none --no-checkout "$repo" "$dir"
      fi
    fi
    if ! git -C "$dir" cat-file -e "$want^{commit}" 2>/dev/null; then
      say "fetching $name $want"
      git -C "$dir" fetch --quiet "$repo" "$want"
    fi
    git -C "$dir" -c advice.detachedHead=false checkout --quiet --force --detach "$want"
    git -C "$dir" clean --quiet -fd -e target
  fi
  echo "$dir"
}
hub=$(checkout hub "$ref" "${HUB_SOURCE:-}" "${HUB_ANY_REF:-}" \
  "${HUB_REPO:-git@github.com:driftwerk/workforce.git}" "${HUB_CACHE:-$cache/hub}")
vellev=$(checkout vellev "$vellev_ref" "${VELLEV_SOURCE:-}" "${VELLEV_ANY_REF:-}" \
  "${VELLEV_REPO:-https://github.com/driftwerk/vellev.git}" "${VELLEV_CACHE:-$cache/vellev}")
hub_target=${HUB_TARGET_DIR:-$hub/target}
vellev_target=${VELLEV_TARGET_DIR:-$vellev/target}

# vellev's ort links ONNX Runtime 1.28: ort's own static build for Apple
# Silicon and, with ORT_SHARED, Microsoft's shared one for Linux. A
# vellev.ref whose ort wants another version needs onnxruntime.sh's pin
# moved too.
#
# Intel Macs' vellev isn't built here. Its ONNX Runtime came from a source
# that is offline, so it is Desk 0.2.10's, pinned (scripts/intel-memory.sh).
# That script refuses any other vellev.ref, and runs first so a mismatch
# fails before the long builds.
intel_memory=
for t in $targets; do
  [ "$t" = x86_64-apple-darwin ] || continue
  # The vellev the other targets build must be the one it was built from.
  [ "$(git -C "$vellev" rev-parse HEAD)" = "$vellev_ref" ] ||
    die "Intel Macs' memory store is vellev.ref's ($vellev_ref); $vellev is at another commit"
  intel_memory="$cache/intel-memory-x86_64-apple-darwin"
  "$root/scripts/intel-memory.sh" "$intel_memory"
done
case " ${ORT_SHARED:+shared} " in
  *" shared "*)
    ort_sys=$(awk '/^name = "ort-sys"$/ { getline; print $3 }' "$vellev/Cargo.lock" | tr -d '"')
    [ "$ort_sys" = "2.0.0-rc.13" ] ||
      die "vellev.ref locks ort-sys $ort_sys; onnxruntime.sh builds the ONNX Runtime 2.0.0-rc.13 links (1.28.0): move its pin"
    ;;
esac

[ "$(free_gb "$root")" -ge "$min_free" ] ||
  die "only $(free_gb "$root") GB free; a release build needs about $min_free GB (MIN_FREE_GB overrides)"

# ── Build, per architecture ──────────────────────────────────────────────
export CARGO_INCREMENTAL=0
export CARGO_PROFILE_RELEASE_DEBUG=0
desk_target=${CARGO_TARGET_DIR:-$root/target}
mkdir -p "$bin"
for t in $targets; do
  rustup target add "$t" >/dev/null
  say "desk-hubd for $t"
  if [ -n "${POSTGRES_ARCHIVE:-}" ]; then
    # postgresql_embedded bundles the archive it finds there for the pinned
    # version, and keeps the one it bundled last until its build runs again.
    pg_version=$(sed -n 's/^POSTGRESQL_VERSION = "=\(.*\)"$/\1/p' "$root/.cargo/config.toml")
    pg_cached="$HOME/.theseus/postgresql/postgresql-$pg_version-$t.tar.gz"
    [ "$(basename "$POSTGRES_ARCHIVE")" = "$(basename "$pg_cached")" ] ||
      die "POSTGRES_ARCHIVE is $POSTGRES_ARCHIVE; desk-hubd for $t embeds $(basename "$pg_cached")"
    mkdir -p "$(dirname "$pg_cached")"
    cp "$POSTGRES_ARCHIVE" "$pg_cached"
    cargo clean --release --quiet -p postgresql_embedded --target "$t" --manifest-path "$root/Cargo.toml"
  fi
  # Cargo's messages say where each build script wrote its output (the
  # folder's layout is cargo's own, and changed in 1.100); diagnostics still
  # go to the terminal.
  messages=$(mktemp)
  cargo build --release --locked -p desk-hubd --target "$t" --manifest-path "$root/Cargo.toml" \
    --message-format=json-render-diagnostics >"$messages"
  # A release helper starts only the programs installed beside it: it must
  # refuse to be pointed at another (checked where it can run here).
  if [ "$t" = "$(rustc -vV | sed -n 's/^host: //p')" ]; then
    if said=$("$desk_target/$t/release/desk-hubd" --workforce /nonexistent 2>&1); then
      die "desk-hubd for $t took --workforce"
    fi
    case "$said" in *"only for development builds"*) ;; *) die "desk-hubd for $t didn't refuse --workforce: $said" ;; esac
  fi
  if [ -n "${POSTGRES_ARCHIVE:-}" ]; then
    bundled=()
    while IFS= read -r out_dir; do
      [ -f "$out_dir/postgresql.tar.gz" ] && bundled+=("$out_dir/postgresql.tar.gz")
    done < <(grep '"reason":"build-script-executed"' "$messages" | grep '#postgresql_embedded@' |
      sed -n 's/.*"out_dir":"\([^"]*\)".*/\1/p')
    [ ${#bundled[@]} -gt 0 ] || die "desk-hubd for $t bundled no Postgres"
    for f in "${bundled[@]}"; do
      cmp -s "$f" "$POSTGRES_ARCHIVE" || die "desk-hubd for $t bundled $f, not $POSTGRES_ARCHIVE"
    done
    say "desk-hubd for $t embeds $(basename "$POSTGRES_ARCHIVE")"
  fi
  rm -f "$messages"
  # The hub CI's build of hub.ref when one was fetched (hub-bin.sh fetch)
  # and its recipe is this checkout's; else built here, the same way.
  if [ -n "${HUB_PREBUILT_DIR:-}" ] && "$root/scripts/hub-bin.sh" check "$t" "$HUB_PREBUILT_DIR/$t" "$ref"; then
    say "hub $ref for $t: the hub CI's build, checked"
    hub_bin="$HUB_PREBUILT_DIR/$t/workforce"
  else
    [ -z "${HUB_PREBUILT_DIR:-}" ] || say "no usable hub build in $HUB_PREBUILT_DIR/$t: building it"
    say "hub $ref for $t"
    HUB_TARGET_DIR="$hub_target" "$root/scripts/hub-bin.sh" build "$t" "$hub" "$hub_target/desk-bin/$t"
    hub_bin="$hub_target/desk-bin/$t/workforce"
  fi
  # From its own folder, so its rust-toolchain.toml is the toolchain.
  [ "$t" = x86_64-apple-darwin ] || (
    say "vellev $vellev_ref for $t"
    cd "$vellev"
    rustup target add "$t" >/dev/null
    if [ "${ORT_SHARED:-}" = 1 ]; then
      ort=${ORT_DIR:-$cache/onnxruntime-${t%%-*}}
      "$root/scripts/onnxruntime.sh" "$ort" "${t%%-*}"
      export ORT_LIB_LOCATION="$ort" ORT_PREFER_DYNAMIC_LINK=1 ORT_SKIP_DOWNLOAD=1
      # Found beside the memory store, where every Linux backend puts it, or
      # in /usr/lib/Desk, where the Linux app's packages do (bundle.linux in
      # tauri.linux.conf.json). Single quotes: $ORIGIN is the loader's.
      export RUSTFLAGS="${RUSTFLAGS:-} -C link-arg=-Wl,-rpath,"'$ORIGIN:$ORIGIN/../lib/Desk'
    fi
    # vellev.ref moves rarely: a release keeps the program it built in
    # VELLEV_BIN_CACHE, keyed by everything that shapes it (release.yml).
    kept=${VELLEV_BIN_CACHE:+$VELLEV_BIN_CACHE/vellev-$t}
    if [ -n "$kept" ] && [ -f "$kept" ] && [ -f "$kept.ref" ] && [ "$(cat "$kept.ref")" = "$vellev_ref" ]; then
      say "vellev $vellev_ref for $t: built before, from $VELLEV_BIN_CACHE"
      mkdir -p "$vellev_target/$t/release"
      cp "$kept" "$vellev_target/$t/release/vellev"
    else
      CARGO_TARGET_DIR="$vellev_target" cargo build --release --locked -p vellev --target "$t"
      if [ -n "$kept" ]; then
        mkdir -p "$VELLEV_BIN_CACHE"
        cp "$vellev_target/$t/release/vellev" "$kept"
        echo "$vellev_ref" > "$kept.ref"
      fi
    fi
  )
  for pair in "desk-hubd:$desk_target:${names[0]}" "workforce:$hub_target:${names[1]}" \
    "vellev:$vellev_target:${names[2]}"; do
    IFS=: read -r name dir shipped <<<"$pair"
    out="$bin/$shipped-$t"
    rm -f "$out"
    if [ "$name" = vellev ] && [ "$t" = x86_64-apple-darwin ]; then
      # Desk 0.2.10's, as it shipped (already stripped), checked again
      # where it lands.
      [ -n "$intel_memory" ] || die "no Intel memory store was fetched"
      cp "$intel_memory" "$out"
      "$root/scripts/intel-memory.sh" check "$out"
      continue
    fi
    if [ "$name" = workforce ]; then
      cp "$hub_bin" "$out"
    else
      cp "$dir/$t/release/$name" "$out"
    fi
    strip "$out"
  done
  if [ "${ORT_SHARED:-}" = 1 ]; then
    # The ONNX Runtime the memory store was linked with, which it needs at
    # run time: no other, checked again after the builds.
    ort=${ORT_DIR:-$cache/onnxruntime-${t%%-*}}
    readelf -d "$bin/${names[2]}-$t" | grep 'NEEDED.*\[libonnxruntime\.so\.1\]' >/dev/null ||
      die "${names[2]} for $t doesn't link libonnxruntime.so.1"
    "$root/scripts/onnxruntime.sh" check "$ort/libonnxruntime.so.1" "${t%%-*}"
    install -m 644 "$ort/libonnxruntime.so.1" "$bin/libonnxruntime.so.1-$t"
  fi
done

# ── Universal (macOS) ────────────────────────────────────────────────────
set -- $targets
if [ $# -gt 1 ]; then
  for shipped in "${names[@]}"; do
    inputs=()
    for t in $targets; do inputs+=("$bin/$shipped-$t"); done
    rm -f "$bin/$shipped-universal-apple-darwin"
    lipo -create -output "$bin/$shipped-universal-apple-darwin" "${inputs[@]}"
    say "$(lipo -info "$bin/$shipped-universal-apple-darwin")"
  done
fi
echo "$ref" > "$bin/hub.ref"
echo "$vellev_ref" > "$bin/vellev.ref"
say "sidecars ready in $bin (hub $ref, vellev $vellev_ref)"
