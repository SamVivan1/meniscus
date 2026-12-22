#!/usr/bin/env bash
# Tries the theme in another account of this computer, which must be logged out. Yours stays as it is.
# Usage: ./trial.sh USER        install and turn everything on there (asks for your password)
#        ./trial.sh USER off    take it all back
set -euo pipefail

root="$(dirname "$(readlink -f "$0")")"
themes='user-theme@gnome-shell-extensions.gcampax.github.com'

usage() { sed -n '3,4s/^# //p' "$0" >&2; exit 2; }

# What runs in the other account, on a session bus of its own.
if [[ "${1:-}" == --as-user ]]; then
  data="${XDG_DATA_HOME:-$HOME/.local/share}"
  saved="$data/samvivan-glass-trial"
  keys=(
    /org/gnome/desktop/interface/{gtk-theme,color-scheme}
    /org/gnome/shell/extensions/user-theme/name
    /org/gnome/shell/{enabled-extensions,disabled-extensions,disable-user-extensions}
  )

  if [[ "$2" == on ]]; then
    mkdir -p "$data/gnome-shell/extensions"

    # Only the first time, so that trying twice does not save our own settings.
    if [[ ! -f "$saved" ]]; then
      for key in "${keys[@]}"; do printf '%s\t%s\n' "$key" "$(dconf read "$key")"; done > "$saved.new"
      if [[ ! -d "$data/gnome-shell/extensions/$themes" && ! -d "/usr/share/gnome-shell/extensions/$themes" ]]; then
        cp -r "$root/$themes" "$data/gnome-shell/extensions/"
        echo "$themes" >> "$saved.new"
      fi
      mv "$saved.new" "$saved"
    fi

    "$root/install.sh" dark >/dev/null
    dconf write /org/gnome/desktop/interface/gtk-theme "'SamvivanGlass-Dark'"
    dconf write /org/gnome/desktop/interface/color-scheme "'prefer-dark'"
    dconf write /org/gnome/shell/extensions/user-theme/name "'SamvivanGlass-Dark'"
    dconf write /org/gnome/shell/disable-user-extensions false
    python3 - "$themes" <<'PY'
import sys
from gi.repository import Gio

shell = Gio.Settings.new('org.gnome.shell')
ours = [sys.argv[1], 'glass-surfaces@samvivan']
# Other docks and blurs would show up twice.
others = ['ubuntu-dock@ubuntu.com', 'dash-to-dock@micxgx.gmail.com', 'dash2dock-lite@icedman.github.com', 'blur-my-shell@aunetx']
enabled, disabled = shell.get_strv('enabled-extensions'), shell.get_strv('disabled-extensions')
shell.set_strv('enabled-extensions', [x for x in enabled if x not in ours + others] + ours)
shell.set_strv('disabled-extensions', [x for x in disabled if x not in ours + others] + others)
Gio.Settings.sync()
PY
  elif [[ -f "$saved" ]]; then
    "$root/uninstall.sh" >/dev/null
    while IFS=$'\t' read -r key value; do
      if [[ "$key" == "$themes" ]]; then
        rm -rf "$data/gnome-shell/extensions/$themes"
      elif [[ -n "$value" ]]; then
        dconf write "$key" "$value"
      else
        dconf reset "$key"
      fi
    done < "$saved"
    rm "$saved"
  else
    echo 'Nothing to take back: no trial was started here.' >&2
    exit 1
  fi
  exit
fi

user="${1:-}"
action="${2:-on}"
[[ -n "$user" && "$action" =~ ^(on|off)$ ]] && id "$user" >/dev/null || usage
[[ "$(id -u "$user")" -ge 1000 && "$user" != "$(id -un)" ]] || { echo 'Pick another ordinary account.' >&2; exit 2; }

if loginctl show-user "$user" >/dev/null 2>&1; then
  echo "$user is logged in. Log out there first, or its session overwrites the settings." >&2
  exit 1
fi

copy="$(mktemp -d)"
trap 'rm -rf "$copy"' EXIT
# The files alone, without the Git history.
cp -r "$root/"{src,tools,build.sh,install.sh,uninstall.sh,snap.sh,trial.sh,COPYING} "$copy/"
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
  XDG_RUNTIME_DIR="$work/run" dbus-run-session -- "$work/theme/trial.sh" --as-user "$1"
' bash "$action"

if [[ "$action" == on ]]; then
  echo "Installed for $user. Log in there to try it. To take it back: ./trial.sh $user off"
else
  echo "Taken back for $user."
fi
