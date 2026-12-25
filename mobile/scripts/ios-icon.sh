#!/bin/bash
# Draws the app's icon into the Xcode project. It has its own source: the Mac's
# leaves a margin round its green square, which an iPhone fills in.
set -euo pipefail
cd "$(dirname "$0")/.."

npx tauri icon icons/icon.svg --ios-color '#d4ff3a' --output src-tauri/gen/icons
node scripts/ios-icon.mjs opaque src-tauri/gen/icons/ios src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset
