#!/bin/sh
# Generates App/Hecate.xcodeproj, injecting machine-specific values from app/.env (DEVELOPMENT_TEAM, for device builds).
set -e
root="$(cd "$(dirname "$0")/.." && pwd)"
if [ -f "$root/.env" ]; then set -a; . "$root/.env"; set +a; fi
export DEVELOPMENT_TEAM="${DEVELOPMENT_TEAM:-}"
cd "$root/App"
xcodegen generate --quiet "$@"
