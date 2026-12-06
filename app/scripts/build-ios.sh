#!/bin/sh
# Builds the iPhone app. Usage:
#   scripts/build-ios.sh sim                  for the simulator (unsigned)
#   scripts/build-ios.sh device <device-id>   signed with DEVELOPMENT_TEAM from app/.env, then installed with devicectl
set -e
root="$(cd "$(dirname "$0")/.." && pwd)"
"$root/scripts/generate-project.sh"
cd "$root/App"
mkdir -p build-sim.noindex build-device.noindex
case "${1:-sim}" in
sim)
  xcodebuild -project Hecate.xcodeproj -scheme HecateiOS -configuration Debug -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath build-sim.noindex CODE_SIGNING_ALLOWED=NO build > build-sim.noindex/build.log 2>&1 ||
    { grep -E "error:" build-sim.noindex/build.log | head -20; exit 1; }
  echo "built: app/App/build-sim.noindex/Build/Products/Debug-iphonesimulator/Hecate.app"
  ;;
device)
  [ -n "$2" ] || { echo "usage: scripts/build-ios.sh device <device-id>"; exit 2; }
  xcodebuild -project Hecate.xcodeproj -scheme HecateiOS -configuration Release -destination 'generic/platform=iOS' \
    -derivedDataPath build-device.noindex -allowProvisioningUpdates build > build-device.noindex/build.log 2>&1 ||
    { grep -E "error:" build-device.noindex/build.log | head -20; exit 1; }
  xcrun devicectl device install app --device "$2" build-device.noindex/Build/Products/Release-iphoneos/Hecate.app
  ;;
esac
