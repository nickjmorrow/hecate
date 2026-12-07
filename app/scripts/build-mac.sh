#!/bin/sh
# Builds the Mac app and installs it at /Applications/Hecate.app, or stages it beside a running copy.
# Usage: scripts/build-mac.sh [Debug|Release]
# HECATE_APP_DEST=/some/folder/Hecate.app installs there instead (a stand-in copy for checking work in progress).
set -e
config="${1:-Release}"
root="$(cd "$(dirname "$0")/.." && pwd)"
"$root/scripts/generate-project.sh"
cd "$root/App"
log="build.noindex/build.log"
mkdir -p build.noindex
# The commit it is built from, read by the app for the note on what changed (empty outside a git checkout).
commit="$(git -C "$root" rev-parse HEAD 2>/dev/null || true)"
if ! xcodebuild -project Hecate.xcodeproj -scheme Hecate -configuration "$config" -destination 'platform=macOS' \
  -derivedDataPath build.noindex HECATE_COMMIT="$commit" build > "$log" 2>&1; then
  grep -E "error:" "$log" | head -20
  echo "build failed; full log: app/App/$log"
  exit 1
fi
# A running Hecate is never replaced under it: the new copy is staged beside it (.Hecate.app.staged), the app says
# "New version ready" and swaps it in on its own once he is idle (unless he turned that off), when he restarts or
# quits it, or at its next launch. With none running it is
# installed at once. HECATE_STAGE=1 always stages (Hecate's own builds of itself).
dest="${HECATE_APP_DEST:-/Applications/Hecate.app}"
dir="$(dirname "$dest")"
mkdir -p "$dir"
# The real path, as a running copy's command line shows it (/tmp is /private/tmp).
dir="$(cd "$dir" && pwd -P)"
dest="$dir/$(basename "$dest")"
staged="$dir/.$(basename "$dest").staged"
built="build.noindex/Build/Products/$config/Hecate.app"
if [ "${HECATE_STAGE:-0}" = 1 ] || ps -axo command | grep -F "$dest/Contents/MacOS/Hecate" | grep -qv grep; then
  # Copied under another name first, so the app never sees half a bundle.
  rm -rf "$staged.part" && cp -R "$built" "$staged.part" && rm -rf "$staged" && mv "$staged.part" "$staged"
  echo "staged: $staged (Hecate says New version ready; it loads when he restarts it)"
  exit 0
fi
new="$dir/.Hecate.app.new"
old="$dir/.Hecate.app.old"
rm -rf "$new" "$old" "$staged"
cp -R "$built" "$new"
[ -e "$dest" ] && mv "$dest" "$old"
mv "$new" "$dest"
rm -rf "$old"
echo "installed: $dest"
