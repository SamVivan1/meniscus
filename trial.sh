#!/usr/bin/env bash
# Tries the theme in another account of this computer, which must be logged out. Yours stays as it is.
# Usage: ./trial.sh USER             install and turn it on there (asks for your password)
#        ./trial.sh USER on PARTS    the same with these parts, such as everything, see settings.py
#        ./trial.sh USER off         take it all back
set -euo pipefail

root="$(dirname "$(readlink -f "$0")")"
themes='user-theme@gnome-shell-extensions.gcampax.github.com'

usage() { sed -n '3,5s/^# //p' "$0" >&2; exit 2; }

# What runs in the other account, on a session bus of its own.
if [[ "${1:-}" == --as-user ]]; then
  if [[ "$2" == on ]]; then
    "$root/install.sh" dark >/dev/null
    "$root/settings.py" on dark ${3:+--parts "$3"}
    if [[ -f "$root/tools/test-island.sh" ]]; then
      cp "$root/tools/test-island.sh" "$HOME/test-island.sh"
      chmod +x "$HOME/test-island.sh"
    fi
  else
    "$root/uninstall.sh" >/dev/null
    "$root/settings.py" off
    rm -f "$HOME/test-island.sh"
  fi
  exit
fi

user="${1:-}"
action="${2:-on}"
parts="${3:-}"
[[ -n "$user" && "$action" =~ ^(on|off)$ && "$parts" =~ ^[a-z,]*$ ]] && id "$user" >/dev/null || usage
[[ "$(id -u "$user")" -ge 1000 && "$user" != "$(id -un)" ]] || { echo 'Pick another ordinary account.' >&2; exit 2; }

if loginctl show-user "$user" >/dev/null 2>&1; then
  echo "$user is logged in. Log out there first, or its session overwrites the settings." >&2
  exit 1
fi

copy="$(mktemp -d)"
trap 'rm -rf "$copy"' EXIT
# The files alone, without the Git history.
cp -r "$root/"{src,tools,build.sh,install.sh,uninstall.sh,snap.sh,trial.sh,settings.py,COPYING} "$copy/"
extension="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$themes"
if [[ -d "$extension" ]]; then cp -r "$extension" "$copy/"; fi

# As that user from the start, so nothing there ends up owned by root.
tar -C "$copy" -c . | sudo -u "$user" -H env -i HOME="$(getent passwd "$user" | cut -d: -f6)" PATH=/usr/bin:/bin LANG=C.UTF-8 bash -c '
  set -euo pipefail
  cd "$HOME"
  umask 022
  work="$(mktemp -d)"
  trap "rm -rf \"$work\"" EXIT
  mkdir -m 700 "$work/run"
  mkdir "$work/theme"
  tar --no-same-owner -C "$work/theme" -x
  XDG_RUNTIME_DIR="$work/run" dbus-run-session -- "$work/theme/trial.sh" --as-user "$1" "$2"
' bash "$action" "$parts"

if [[ "$action" == on ]]; then
  echo "Installed for $user. Log in there to try it. To take it back: ./trial.sh $user off"
else
  echo "Taken back for $user."
fi
