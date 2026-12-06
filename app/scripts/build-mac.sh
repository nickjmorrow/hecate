#!/bin/sh
# Builds the Mac app and installs it at /Applications/Hecate.app, replacing a copy already there.
# Usage: scripts/build-mac.sh [Debug|Release]
# HECATE_APP_DEST=/some/folder/Hecate.app installs there instead (a stand-in copy for checking work in progress).
set -e
config="${1:-Release}"
root="$(cd "$(dirname "$0")/.." && pwd)"
"$root/scripts/generate-project.sh"
cd "$root/App"
log="build.noindex/build.log"
mkdir -p build.noindex
if ! xcodebuild -project Hecate.xcodeproj -scheme Hecate -configuration "$config" -destination 'platform=macOS' \
  -derivedDataPath build.noindex build > "$log" 2>&1; then
  grep -E "error:" "$log" | head -20
  echo "build failed; full log: app/App/$log"
  exit 1
fi
# A running Hecate is left running: the new copy is swapped in beside it and loads at the next launch.
dest="${HECATE_APP_DEST:-/Applications/Hecate.app}"
dir="$(dirname "$dest")"
mkdir -p "$dir"
new="$dir/.Hecate.app.new"
old="$dir/.Hecate.app.old"
rm -rf "$new" "$old"
cp -R "build.noindex/Build/Products/$config/Hecate.app" "$new"
[ -e "$dest" ] && mv "$dest" "$old"
mv "$new" "$dest"
rm -rf "$old"
if pgrep -x Hecate > /dev/null; then echo "installed: $dest (a running copy updates at its next launch)"; else echo "installed: $dest"; fi
