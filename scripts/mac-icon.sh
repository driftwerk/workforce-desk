#!/bin/bash
# Desk's macOS app icon. Its source is src-tauri/icons/icon.icon, an Icon
# Composer document: the lime fill and the "=" mark (desk.svg's, full-bleed).
# It is compiled here, with Xcode 26's actool, into icons/Assets.car, which
# tauri build copies into the app and names in CFBundleIconName, so macOS 26
# draws it as a Liquid Glass icon instead of framing it. Older macOS shows
# icon.icns (CFBundleIconFile). tauri build isn't given icon.icon itself: the
# actool it runs on one crashes (DW-824).
#
#   scripts/mac-icon.sh            render icon.icon into Assets.car (actool)
#                                  and icon.icns, on Apple's icon grid (Icon
#                                  Composer's ictool)
#   scripts/mac-icon.sh check      bundle a Desk.app the way a release does,
#                                  around a stub binary, and check it as below
#   scripts/mac-icon.sh check APP  fail unless APP's CFBundleIconName names an
#                                  app icon in its Assets.car, and has icon.icns
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
icons=$root/src-tauri/icons
doc=$icons/icon.icon

die() { echo "mac-icon.sh: $*" >&2; exit 1; }
work=
trap '[ -z "$work" ] || rm -rf "$work"' EXIT

has_app_icon() {
  xcrun assetutil --info "$1" |
    jq -e --arg name "$2" 'any(.[]; .AssetType == "Icon Image" and .Name == $name)' >/dev/null
}

check_app() {
  local name
  [ -f "$1/Contents/Resources/icon.icns" ] || die "$1 has no icon.icns, the fallback for macOS before 26"
  name=$(plutil -extract CFBundleIconName raw "$1/Contents/Info.plist") ||
    die "$1's Info.plist has no CFBundleIconName: was it bundled with icons/Assets.car?"
  has_app_icon "$1/Contents/Resources/Assets.car" "$name" ||
    die "$1's Assets.car has no app icon named $name"
}

if [ "${1:-}" = check ]; then
  if [ -n "${2:-}" ]; then
    check_app "$2"
  else
    work=$(mktemp -d)
    mkdir -p "$work/release"
    cp /usr/bin/true "$work/release/desk"
    (cd "$root" && CARGO_TARGET_DIR=$work npx tauri bundle --bundles app --no-sign \
      --config '{"bundle":{"externalBin":[]}}')
    check_app "$work/release/bundle/macos/Desk.app"
  fi
  exit 0
fi

ictool="$(xcode-select -p)/../Applications/Icon Composer.app/Contents/Executables/ictool"
[ -x "$ictool" ] || die "rendering the icon needs Icon Composer, in Xcode 26"

work=$(mktemp -d)
mkdir "$work/car"
xcrun actool "$doc" --compile "$work/car" --app-icon icon --platform macosx \
  --minimum-deployment-target 26.0 --output-partial-info-plist "$work/car/Info.plist" \
  --output-format human-readable-text --errors --warnings
has_app_icon "$work/car/Assets.car" icon || die "actool made no app icon of $doc"
cp "$work/car/Assets.car" "$icons/Assets.car"

# Apple's macOS grid: the tile is 824 of the canvas's 1024 points, inset 100
# on every side. ictool renders in Display P3, which icon services draws
# lighter from an icns, so each size is matched to sRGB.
srgb="/System/Library/ColorSync/Profiles/sRGB Profile.icc"
iconset=$work/icon.iconset
mkdir "$iconset"
for points in 16 32 128 256 512; do
  for scale in 1 2; do
    px=$((points * scale))
    inset=$(((px * 100 + 512) / 1024))
    tile=$((px - 2 * inset))
    name=icon_${points}x${points}$([ "$scale" = 1 ] || echo "@${scale}x").png
    "$ictool" "$doc" --export-image --output-file "$work/tile.png" --platform macOS \
      --rendition Default --width "$tile" --height "$tile" --scale 1 >/dev/null
    sips --matchTo "$srgb" --padToHeightWidth "$px" "$px" "$work/tile.png" \
      --out "$iconset/$name" >/dev/null
  done
done
iconutil --convert icns "$iconset" --output "$icons/icon.icns"
