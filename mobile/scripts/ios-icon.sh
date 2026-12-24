#!/bin/bash
# Draws the app's icon into the Xcode project. App Store Connect refuses one with
# an alpha channel, which `tauri icon` always writes; JPEG has none to keep.
set -euo pipefail
cd "$(dirname "$0")/.."

npx tauri icon ../src-tauri/icons/icon.png --ios-color '#111210' --output src-tauri/gen/icons
opaque=$(mktemp -d)
trap 'rm -rf "$opaque"' EXIT
sips -s format jpeg -s formatOptions 100 src-tauri/gen/icons/ios/*.png --out "$opaque" >/dev/null
for icon in "$opaque"/*; do
  name=$(basename "${icon%.*}")
  sips -s format png "$icon" --out "src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset/$name.png" >/dev/null
done
