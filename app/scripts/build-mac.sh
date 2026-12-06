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
pkill -x Hecate 2>/dev/null || true
rm -rf /Applications/Hecate.app
cp -R "build.noindex/Build/Products/$config/Hecate.app" /Applications/Hecate.app
echo "installed: /Applications/Hecate.app"
