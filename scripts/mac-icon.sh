#!/bin/bash
# Desk's macOS app icon. Its source is src-tauri/icons/icon.icon, an Icon
# Composer document: the lime fill and the "=" mark (desk.svg's, full-bleed).
# tauri build compiles it into the app's Assets.car with Xcode 26's actool
# and names it in CFBundleIconName, so macOS 26 draws it as a Liquid Glass
# icon instead of framing it. Older macOS shows icon.icns (CFBundleIconFile).
#
#   scripts/mac-icon.sh            render icon.icon into icon.icns, on Apple's
#                                  icon grid (Icon Composer's ictool)
#   scripts/mac-icon.sh check      fail unless actool compiles icon.icon into
#                                  an app icon
#   scripts/mac-icon.sh check APP  fail unless APP's CFBundleIconName names an
#                                  app icon in its Assets.car (tauri build
#                                  skips the Assets.car, only logging it, when
#                                  actool is older than 26)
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

if [ "${1:-}" = check ]; then
  if [ -n "${2:-}" ]; then
    app=$2
    name=$(plutil -extract CFBundleIconName raw "$app/Contents/Info.plist") ||
      die "$app's Info.plist has no CFBundleIconName: was it built with Xcode 26's actool?"
    has_app_icon "$app/Contents/Resources/Assets.car" "$name" ||
      die "$app's Assets.car has no app icon named $name"
  else
    work=$(mktemp -d)
    xcrun actool "$doc" --compile "$work" --app-icon icon --platform macosx \
      --minimum-deployment-target 26.0 --output-partial-info-plist "$work/Info.plist" \
      --output-format human-readable-text --errors --warnings
    has_app_icon "$work/Assets.car" icon || die "actool made no app icon of $doc"
  fi
  exit 0
fi

ictool="$(xcode-select -p)/../Applications/Icon Composer.app/Contents/Executables/ictool"
[ -x "$ictool" ] || die "rendering icon.icns needs Icon Composer, in Xcode 26"

# Apple's macOS grid: the tile is 824 of the canvas's 1024 points, inset 100
# on every side. ictool renders in Display P3, which icon services draws
# lighter from an icns, so each size is matched to sRGB.
srgb="/System/Library/ColorSync/Profiles/sRGB Profile.icc"
work=$(mktemp -d)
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
