#!/bin/bash
# Archives the app for iPhones, unsigned, as a store build is made, and packs it
# for whoever signs it. mobile-ios.yml runs it so that a release can't be the
# first to. Run `npm run ios:init` before it.
#
#   scripts/ios-archive.sh BUILD_NUMBER ARCHIVE.tar.gz
set -euo pipefail
version=$1
packed=$2
cd "$(dirname "$0")/.."

die() { echo "ios-archive.sh: $*" >&2; exit 1; }
apple=src-tauri/gen/apple
made=$(mktemp -d)
trap 'rm -rf "$made"' EXIT

node scripts/ios-icon.mjs check "$apple/Assets.xcassets/AppIcon.appiconset"

rm -rf "$apple"/build/*.xcarchive
npm run tauri ios build -- --target aarch64 --archive-only --no-sign --ci \
  --config "{\"bundle\":{\"iOS\":{\"bundleVersion\":\"$version\"}}}" -- --locked
mv "$apple"/build/*.xcarchive "$made/Desk.xcarchive"

app=$made/Desk.xcarchive/Products/Applications/Desk.app
expected="$(plutil -extract identifier raw src-tauri/tauri.conf.json) $version"
built="$(plutil -extract CFBundleIdentifier raw "$app/Info.plist") $(plutil -extract CFBundleVersion raw "$app/Info.plist")"
[ "$built" = "$expected" ] || die "built $built, not $expected"
[ "$(plutil -extract ITSAppUsesNonExemptEncryption raw "$app/Info.plist")" = false ] ||
  die "the app doesn't carry the answer to Apple's encryption question, so TestFlight would ask it of every build"

# Without it the app ends as it opens, and nothing here opens it.
speech=$app/Frameworks/SherpaOnnxC.framework
[ -f "$speech/SherpaOnnxC" ] || die "the speech library isn't in the app"
[ "$(plutil -extract UIBackgroundModes.0 raw "$app/Info.plist")" = audio ] ||
  die "a conversation would stop as the phone is locked"
[ -n "$(plutil -extract NSMicrophoneUsageDescription raw "$app/Info.plist")" ] ||
  die "iOS would end the app as it asks for the microphone"
codesign --force --sign - "$speech"
# Signing takes the entitlements from the app itself, so it carries them under a
# signature that names nobody.
codesign --force --sign - --entitlements "$apple"/*_iOS/*_iOS.entitlements "$app"
tar -C "$made" -czf "$packed" Desk.xcarchive
kilobytes() { du -sk "$1" | cut -f1; }
echo "sizes in KB: the app $(kilobytes "$app"), of it the speech library $(kilobytes "$speech"); packed $(kilobytes "$packed")"
