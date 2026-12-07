#!/bin/sh
# Hecate's ship guard: the `git` first on PATH for a ship step (written from this template by ship-guard.ts, with
# the real git and the hooks folder filled in). A push must go through Hecate's pre-push check. This catches ordinary pushes and
# the cheap ways around the hook; it can't stop a determined script (git by its full path, a cleared environment,
# another program that pushes), which is why a step's own scripts are trusted code.
real=@REAL@
hooks=@HOOKS@
deny() { echo "hecate: refused in a ship step: $1" >&2; exit 1; }
# Text with quotes and backslashes taken out, lower-cased, so p"u"sh and PUSH read as push.
plain() { printf '%s' "$1" | tr -d "\"'\\\\" | tr '[:upper:]' '[:lower:]'; }
# Settings a step may not make on the command line or in the environment: the hooks path, aliases, includes.
risky_setting() {
  case "$(plain "$1")" in
    *hookspath*|alias.*|*include.*|*includeif.*) return 0 ;;
  esac
  return 1
}
# An argument (an alias, a rebase --exec, a submodule foreach command) that would push past the hook.
pushes_past() {
  case "$1" in
    *[\"\'\\]*|*[Pp][Uu][Ss][Hh]*|*[Pp][Aa][Cc][Kk]*) ;;
    *) return 1 ;;
  esac
  p=$(plain "$1")
  case "$p" in
    *send-pack*|*http-push*|*receive-pack*) return 0 ;;
  esac
  case "$p" in
    *push*) case "$p" in *--no-v*|*hookspath*|*alias.*|*include.*|*includeif*) return 0 ;; esac ;;
  esac
  return 1
}
cmd=""; next=""; nv=""
for a in "$@"; do
  if [ -n "$next" ]; then
    [ "$next" = c ] && risky_setting "$a" && deny "git -c $(plain "$a" | cut -d= -f1) (a hooks path, alias or include of its own)"
    next=""; continue
  fi
  if [ -z "$cmd" ]; then
    case "$a" in
      -c|--config-env) next=c ;;
      -C|--git-dir|--work-tree|--namespace|--exec-path|--super-prefix|--attr-source) next=1 ;;
      -c*|--config-env=*) risky_setting "$a" && deny "git $a" ;;
      -*) ;;
      *) cmd="$a" ;;
    esac
  else
    case "$a" in
      --no-v|--no-ve|--no-ver|--no-veri|--no-verif|--no-verify|--no-verify=*) nv=1 ;;
    esac
    pushes_past "$a" && deny "an argument that pushes past Hecate's pre-push check"
  fi
done
case "$cmd" in
  send-pack|receive-pack|http-push|remote-*) deny "git $cmd (only git push, through Hecate's pre-push check)" ;;
  push) [ -n "$nv" ] && deny "git push --no-verify (a push must run Hecate's pre-push check)" ;;
  ""|@BUILTINS@) ;;
  *)
    al=$("$real" config --get "alias.$cmd" 2>/dev/null)
    [ -n "$al" ] && case "$(plain "$al")" in
      *push*|*send-pack*|*receive-pack*) deny "an alias that pushes ($cmd): write git push in the step" ;;
    esac
    ;;
esac
[ -n "${GIT_CONFIG_PARAMETERS:-}" ] && case "$(plain "$GIT_CONFIG_PARAMETERS")" in
  *hookspath*|*alias.*|*include.*|*includeif*) deny "GIT_CONFIG_PARAMETERS with a hooks path, alias or include" ;;
esac
# Settings the step added through GIT_CONFIG_COUNT: no aliases or includes; Hecate's hooks path goes back on last
# (the last setting wins) if the step dropped or covered it.
n="${GIT_CONFIG_COUNT:-0}"
case "$n" in ""|*[!0-9]*) n=0 ;; esac
i=0
while [ "$i" -lt "$n" ]; do
  eval "k=\"\${GIT_CONFIG_KEY_$i:-}\""
  case "$(plain "$k")" in alias.*|include.*|includeif.*) deny "GIT_CONFIG_KEY_$i=$k" ;; esac
  i=$((i + 1))
done
lk=""; lv=""
if [ "$n" -gt 0 ]; then eval "lk=\"\${GIT_CONFIG_KEY_$((n - 1)):-}\"; lv=\"\${GIT_CONFIG_VALUE_$((n - 1)):-}\""; fi
if [ "$lk" != "core.hooksPath" ] || [ "$lv" != "$hooks" ]; then
  eval "export GIT_CONFIG_KEY_$n=core.hooksPath GIT_CONFIG_VALUE_$n=\"\$hooks\""
  export GIT_CONFIG_COUNT=$((n + 1))
fi
exec "$real" "$@"
