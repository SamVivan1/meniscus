#!/usr/bin/env bash
# Installs twice and uninstalls in a throwaway home: earlier GTK 4 files must survive.
set -euo pipefail

root="$(dirname "$(dirname "$(readlink -f "$0")")")"
home="$(mktemp -d)"
trap 'rm -rf "$home"' EXIT
export HOME="$home" XDG_DATA_HOME="$home/.local/share" XDG_CONFIG_HOME="$home/.config"
gtk4="$home/.config/gtk-4.0"

mkdir -p "$gtk4/assets"
echo 'mine' > "$gtk4/gtk.css"
echo 'mine' > "$gtk4/assets/mine.svg"
echo 'mine' > "$gtk4/settings.ini"
before="$(cd "$gtk4" && find . -type f -exec sha256sum {} + | sort)"

"$root/install.sh" dark >/dev/null
"$root/install.sh" light >/dev/null
[[ -f "$home/.themes/SamvivanGlass-Dark/gnome-shell/gnome-shell.css" ]]
[[ -f "$home/.local/share/gnome-shell/extensions/glass-surfaces@samvivan/pane.js" ]]
cmp "$gtk4/gtk.css" "$home/.themes/SamvivanGlass-Light/gtk-4.0/gtk.css"

"$root/uninstall.sh" >/dev/null
"$root/uninstall.sh" >/dev/null
[[ "$before" == "$(cd "$gtk4" && find . -type f -exec sha256sum {} + | sort)" ]]
[[ -z "$(ls "$home/.themes")" ]]
echo PASS
