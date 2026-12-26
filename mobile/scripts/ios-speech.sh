#!/bin/bash
# Fetches the speech library desk-voice links (sherpa-onnx) for the iPhone, once
# and checked, and puts it in the two places that want it: the Xcode project,
# since iOS has it only as a framework inside the app, and target/, where the
# crate's own build would otherwise fetch it unchecked. Its version is
# Cargo.lock's; its size and SHA-256 are pinned here. `npm run ios:init` runs it.
set -euo pipefail
cd "$(dirname "$0")/.."

pinned=2.0.1
size=31577060
sha256=fc4c665e694322ced5393aafafaae6bb3e0a7449d98d5db60bc220ac7ac4cbc9
archive=sherpa-onnx-v$pinned-ios-shared-onnxruntime-static.xcframework.zip
framework=src-tauri/SherpaOnnxC.xcframework
target=${CARGO_TARGET_DIR:-target}
prebuilt=$target/sherpa-onnx-prebuilt

die() { echo "ios-speech.sh: $*" >&2; exit 1; }
locked=$(awk '/^name = "sherpa-onnx-sys"$/ { getline; gsub(/^version = "|"$/, ""); print; exit }' Cargo.lock)
[ "$locked" = "$pinned" ] || die "Cargo.lock has sherpa-onnx $locked, and $pinned is pinned here"
there=$(shasum -a 256 "$prebuilt/$archive" 2>/dev/null | cut -d' ' -f1) || true
if [ "$(cat "$framework/.sha256" 2>/dev/null)" = "$sha256" ] && [ "$there" = "$sha256" ]; then
  exit 0
fi

got=$(mktemp -d)
trap 'rm -rf "$got"' EXIT
curl -fsSL --retry 3 --max-filesize "$size" -o "$got/$archive" \
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/xcframework/$archive"
[ "$(wc -c < "$got/$archive" | tr -d ' ')" = "$size" ] || die "$archive isn't $size bytes"
echo "$sha256  $got/$archive" | shasum -a 256 --check
unzip -q "$got/$archive" -d "$got"

# App Store Connect wants a framework to say itself why it reads file times and
# the clock: it does for the app's own reasons.
for slice in "$got"/SherpaOnnxC.xcframework/*/SherpaOnnxC.framework; do
  cp src-tauri/PrivacyInfo.xcprivacy "$slice/"
done
echo "$sha256" > "$got/SherpaOnnxC.xcframework/.sha256"
rm -rf "$framework"
mv "$got/SherpaOnnxC.xcframework" "$framework"

# rust-cache brings the crate's build back without the library it unpacked, so
# that build goes, by either name cargo has for its folders, and unpacks it again.
rm -rf "$prebuilt"
if [ -d "$target" ]; then
  find "$target" -maxdepth 5 -type d \( -name sherpa-onnx-sys -o -name 'sherpa-onnx-sys-*' \) -prune -exec rm -rf {} +
fi
mkdir -p "$prebuilt"
mv "$got/$archive" "$prebuilt/"
