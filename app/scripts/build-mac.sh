#!/bin/sh
# Builds the Mac app and installs it at /Applications/Hecate.app, replacing a copy already there.
# Usage: scripts/build-mac.sh [Debug|Release]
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
new="/Applications/.Hecate.app.new"
old="/Applications/.Hecate.app.old"
rm -rf "$new" "$old"
cp -R "build.noindex/Build/Products/$config/Hecate.app" "$new"
[ -e /Applications/Hecate.app ] && mv /Applications/Hecate.app "$old"
mv "$new" /Applications/Hecate.app
rm -rf "$old"
if pgrep -x Hecate > /dev/null; then echo "installed: /Applications/Hecate.app (the running copy updates at its next launch)"; else echo "installed: /Applications/Hecate.app"; fi
