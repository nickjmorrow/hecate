#!/bin/sh
# Builds the iPhone app. Usage:
#   scripts/build-ios.sh sim                  for the simulator (ad-hoc signed, no team)
#   scripts/build-ios.sh device <device-id>   signed with DEVELOPMENT_TEAM from app/.env, then installed with devicectl
set -e
root="$(cd "$(dirname "$0")/.." && pwd)"
"$root/scripts/generate-project.sh"
cd "$root/App"
mkdir -p build-sim.noindex build-device.noindex
case "${1:-sim}" in
sim)
  # Ad-hoc signed, not unsigned: an unsigned simulator build carries no entitlements at all (no application-identifier),
  # so the Keychain refuses it (errSecMissingEntitlement, -34018) and the pairing token was lost on relaunch. Signing
  # with identity "-" and no team embeds the application-identifier the simulator's Keychain needs. DEVELOPMENT_TEAM is
  # cleared so this works without app/.env.
  xcodebuild -project Hecate.xcodeproj -scheme HecateiOS -configuration Debug -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath build-sim.noindex CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=YES build > build-sim.noindex/build.log 2>&1 ||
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
