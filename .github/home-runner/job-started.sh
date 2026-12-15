#!/bin/sh
# The home runner's job-started hook (docs/home-runner.md). Installed root-owned in /usr/local/hecate-ci/hooks and run
# by the runner, as the runner account, before every job; any exit but 0 fails the job before its first step.
#
# The gate reads the event the runner wrote for this job, at a fixed path under the root-owned install, not the
# GITHUB_* variables (a workflow could set those in its own `env:`). Only a push to main of this repository passes:
# no pull_request key, a pusher, the ref, the repository. Anything missing or unreadable is a refusal.
set -u
EVENT=/usr/local/hecate-ci/runner/_work/_temp/_github_workflow/event.json
REPO=nickjmorrow/hecate
REF=refs/heads/main
refuse() {
  echo "hecate-ci gate: refused: $*"
  exit 1
}
[ -f "$EVENT" ] && [ ! -L "$EVENT" ] || refuse "no event file at $EVENT"
/usr/bin/plutil -extract pull_request json -o /dev/null "$EVENT" 2>/dev/null && refuse "a pull request"
/usr/bin/plutil -extract pusher json -o /dev/null "$EVENT" 2>/dev/null || refuse "not a push (no pusher in the event)"
repo=$(/usr/bin/plutil -extract repository.full_name raw -o - "$EVENT" 2>/dev/null) || refuse "no repository in the event"
ref=$(/usr/bin/plutil -extract ref raw -o - "$EVENT" 2>/dev/null) || refuse "no ref in the event"
[ "$repo" = "$REPO" ] || refuse "repository $repo"
[ "$ref" = "$REF" ] || refuse "ref $ref"
echo "hecate-ci gate: a push to $ref of $repo"
exec /bin/sh /usr/local/hecate-ci/hooks/cleanup.sh
