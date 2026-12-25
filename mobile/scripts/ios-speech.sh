#!/bin/bash
# Puts the speech library desk-voice links (sherpa-onnx) where the Xcode project
# takes it from: iOS has it only as a framework inside the app. `npm run
# ios:init` runs it, since it must be there before the project is made. Its
# version is Cargo.lock's, and its SHA-256 is pinned here.
set -euo pipefail
cd "$(dirname "$0")/.."

pinned=2.0.1
sha256=fc4c665e694322ced5393aafafaae6bb3e0a7449d98d5db60bc220ac7ac4cbc9

die() { echo "ios-speech.sh: $*" >&2; exit 1; }
locked=$(awk '/^name = "sherpa-onnx-sys"$/ { getline; gsub(/^version = "|"$/, ""); print; exit }' Cargo.lock)
[ "$locked" = "$pinned" ] || die "Cargo.lock has sherpa-onnx $locked, and $pinned is pinned here"

got=$(mktemp -d)
trap 'rm -rf "$got"' EXIT
curl -fsSL --retry 3 -o "$got/speech.zip" \
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/xcframework/sherpa-onnx-v$pinned-ios-shared-onnxruntime-static.xcframework.zip"
echo "$sha256  $got/speech.zip" | shasum -a 256 --check
unzip -q "$got/speech.zip" -d "$got"

# App Store Connect wants a framework to say itself why it reads file times and
# the clock: it does for the app's own reasons.
for framework in "$got"/SherpaOnnxC.xcframework/*/SherpaOnnxC.framework; do
  cp src-tauri/PrivacyInfo.xcprivacy "$framework/"
done
rm -rf src-tauri/SherpaOnnxC.xcframework
mv "$got/SherpaOnnxC.xcframework" src-tauri/
