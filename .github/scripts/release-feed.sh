#!/bin/bash
# The updater feed of a release, and a nightly's publishing, for release.yml.
# A nightly is published twice: as soon as the Mac app is signed (publish-mac,
# the Mac in the feed), and again once Linux, Windows and the machines'
# backends are built (publish, every platform). Each time the downloads go up
# first and the feed after, so it never names one that isn't there.
#
#   release-feed.sh write    out/ -> feed/latest-nightly.json (a nightly) or
#                            out/latest.json: the Mac always, Linux and
#                            Windows when their downloads are in out/
#   release-feed.sh check    each download the feed names, checked as the
#                            app checks it (updater key, signed for VERSION)
#   release-feed.sh nightly  puts out/ on v$VERSION's pre-release (only the
#                            files not there yet, so a download is never
#                            missing while replaced), then the feed on the
#                            `nightly` release unless it offers a newer one
#
# Environment: VERSION, CHANNEL, RELEASES_REPO; for write DESK_COMMIT and
# HUB_REF; for nightly DESK_COMMIT, GH_TOKEN, and notes/notes.md.
set -euo pipefail

write() {
  base="https://github.com/$RELEASES_REPO/releases/download/v$VERSION"
  platforms=$(jq -n --arg mac "$base/Desk.app.tar.gz" --arg mac_sig "$(cat out/Desk.app.tar.gz.sig)" \
    '{"darwin-aarch64": {signature: $mac_sig, url: $mac}, "darwin-x86_64": {signature: $mac_sig, url: $mac}}')
  shopt -s nullglob
  for appimage in out/*.AppImage; do
    name=$(basename "$appimage")
    platforms=$(jq --arg url "$base/$name" --arg sig "$(cat "$appimage.sig")" \
      '. + {"linux-x86_64": {signature: $sig, url: $url}}' <<<"$platforms")
  done
  for setup in out/*-setup.exe; do
    name=$(basename "$setup")
    platforms=$(jq --arg url "$base/$name" --arg sig "$(cat "$setup.sig")" \
      '. + {"windows-x86_64": {signature: $sig, url: $url}}' <<<"$platforms")
  done
  if [ "$CHANNEL" = nightly ]; then
    mkdir -p feed
    jq -n --arg v "$VERSION" --arg date "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg notes "Desk $VERSION (nightly)" \
      --arg desk "$DESK_COMMIT" --arg hub "$HUB_REF" --argjson platforms "$platforms" \
      '{version: $v, notes: $notes, pub_date: $date, platforms: $platforms, desk_commit: $desk, hub_ref: $hub}' \
      > feed/latest-nightly.json
    jq '.platforms | keys' feed/latest-nightly.json
  else
    jq -n --arg v "$VERSION" --arg date "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg notes "Desk $VERSION" \
      --argjson platforms "$platforms" \
      '{version: $v, notes: $notes, pub_date: $date, platforms: $platforms}' > out/latest.json
    jq '.platforms | keys' out/latest.json
  fi
}

check() {
  for try in 1 2 3; do
    sudo apt-get install -y minisign >/dev/null && break
    sudo apt-get update >/dev/null || true
    [ "$try" = 3 ] && exit 1
  done
  if [ "$CHANNEL" = nightly ]; then
    feed=feed/latest-nightly.json
    [ ! -e out/latest.json ] || { echo "::error::a nightly must never carry latest.json"; exit 1; }
  else
    feed=out/latest.json
  fi
  set -o pipefail
  # Both Macs always; Linux and Windows when they were built.
  want='["darwin-aarch64","darwin-x86_64"]'
  ls out/*.AppImage >/dev/null 2>&1 && want=$(jq -c '. + ["linux-x86_64"]' <<<"$want")
  ls out/*-setup.exe >/dev/null 2>&1 && want=$(jq -c '. + ["windows-x86_64"]' <<<"$want")
  jq -e --argjson want "$want" '(.platforms | keys) == ($want | sort)' "$feed" >/dev/null ||
    { echo "::error::the feed's platforms aren't $want"; exit 1; }
  jq -r '.plugins.updater.pubkey' desk/src-tauri/tauri.conf.json | base64 --decode > updater.pub
  jq -r '.platforms | to_entries[] | "\(.key) \(.value.url) \(.value.signature)"' "$feed" |
    while read -r platform url signature; do
      file="out/${url##*/}"
      [ "$url" = "https://github.com/$RELEASES_REPO/releases/download/v$VERSION/${url##*/}" ] ||
        { echo "::error::$platform's download isn't on v$VERSION's release: $url"; exit 1; }
      base64 --decode <<<"$signature" > check.sig
      minisign -Vq -p updater.pub -m "$file" -x check.sig
      sed -n 's/^trusted comment: //p' check.sig | tr '\t' '\n' | grep -qx "version:$VERSION" ||
        { echo "::error::$platform's $file isn't signed for $VERSION"; exit 1; }
      echo "$platform: $file signed for $VERSION"
    done
  rm -f updater.pub check.sig
}

nightly() {
  [ "$CHANNEL" = nightly ] || { echo "::error::release-feed.sh nightly is for a nightly"; exit 1; }
  tag="v$VERSION"
  target=()
  [ "$RELEASES_REPO" != "$GITHUB_REPOSITORY" ] || target=(--target "$DESK_COMMIT")
  if ! gh release view "$tag" --repo "$RELEASES_REPO" >/dev/null 2>&1; then
    gh release create "$tag" --repo "$RELEASES_REPO" --title "Desk $VERSION (nightly)" \
      --notes-file notes/notes.md --prerelease --latest=false --draft "${target[@]}"
  fi
  have=$(gh release view "$tag" --repo "$RELEASES_REPO" --json assets --jq '.assets[].name')
  new=()
  for f in out/*; do
    grep -qxF "$(basename "$f")" <<<"$have" || new+=("$f")
  done
  if [ ${#new[@]} -gt 0 ]; then
    gh release upload "$tag" --repo "$RELEASES_REPO" "${new[@]}"
  fi
  gh release edit "$tag" --repo "$RELEASES_REPO" --draft=false --prerelease --latest=false
  if ! gh release view nightly --repo "$RELEASES_REPO" >/dev/null 2>&1; then
    gh release create nightly --repo "$RELEASES_REPO" --title "Desk nightly" --prerelease --latest=false \
      --notes "Where Desk set to Nightly looks for updates (latest-nightly.json). Each nightly is its own pre-release." \
      "${target[@]}"
  fi
  # Never back to an older nightly: one published since keeps the feed.
  now=$(curl -fsSL "https://github.com/$RELEASES_REPO/releases/download/nightly/latest-nightly.json" |
    jq -r .version) || now=
  if [ -n "$now" ] && [ "$now" != "$VERSION" ] &&
    [ "$(printf '%s\n%s\n' "$now" "$VERSION" | sort -V | tail -1)" = "$now" ]; then
    echo "::warning::the nightly feed already offers $now, newer than $VERSION: left as it is"
    return
  fi
  gh release upload nightly --repo "$RELEASES_REPO" --clobber feed/latest-nightly.json
}

case "${1:-}" in
  write | check | nightly) "$1" ;;
  *) echo "usage: $0 write|check|nightly" >&2; exit 2 ;;
esac
