#!/bin/sh
# Clears what a job may have left in the runner account, before and after every job (both hooks run it, as that
# account). Root-owned in /usr/local/hecate-ci/hooks, so no job can change it. Every step goes on if one fails.
set -u
RUNNER=/usr/local/hecate-ci/runner
me=$(/usr/bin/id -u)
[ "$me" != 0 ] || {
  echo "hecate-ci cleanup: refusing to run as root"
  exit 1
}

# 1. Processes: every process of this account except this script and its ancestors (the hook's runner, the listener,
# the service). Three passes, for anything that forks while the first is killed.
keep=" "
p=$$
while [ -n "$p" ] && [ "$p" -gt 1 ]; do
  keep="$keep$p "
  p=$(/bin/ps -o ppid= -p "$p" | /usr/bin/tr -d ' ')
done
for pass in 1 2 3; do
  for pid in $(/usr/bin/pgrep -U "$me"); do
    case "$keep" in *" $pid "*) continue ;; esac
    /bin/kill -9 "$pid" 2>/dev/null || true
  done
done

# 2. Anything scheduled to run later as this account: its crontab, and every service it loaded into its own launchd
# domain that is not Apple's.
/usr/bin/crontab -r 2>/dev/null || true
/bin/launchctl print "user/$me" 2>/dev/null |
  /usr/bin/awk '/^[[:space:]]*services = \{/ { f = 1; next } f && /^[[:space:]]*\}/ { f = 0 } f { print $NF }' |
  /usr/bin/grep -v '^com\.apple\.' |
  while read -r label; do /bin/launchctl bootout "user/$me/$label" 2>/dev/null || true; done

# 3. Settings and folders a job could leave to change the next one (flags and modes cleared first; a link is removed,
# never followed). The caches that stay (~/.npm, SwiftPM's in ~/Library/Caches) only hold checked downloads.
clear() {
  if [ -L "$1" ]; then
    /bin/rm -f "$1"
  elif [ -e "$1" ]; then
    /usr/bin/chflags -R 0 "$1" 2>/dev/null
    /bin/chmod -R u+rwX "$1" 2>/dev/null
    /bin/rm -rf "$1"
  fi
}
home=$(/usr/bin/dscl . -read "/Users/$(/usr/bin/id -un)" NFSHomeDirectory | /usr/bin/awk '{ print $2 }')
if [ -n "$home" ] && [ "$home" != / ]; then
  for x in .gitconfig .config .npmrc .ssh .swiftpm Library/LaunchAgents; do clear "$home/$x"; done
fi
clear "$RUNNER/_work/_tool"
tmp=$(/usr/bin/getconf DARWIN_USER_TEMP_DIR 2>/dev/null || true)
[ -n "$tmp" ] && clear "${tmp}hecate-ci"
echo "hecate-ci cleanup: done"
exit 0
