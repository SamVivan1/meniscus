#!/usr/bin/env bash
# Installs twice and uninstalls in a throwaway home: earlier GTK 4 files and Flatpak overrides must survive.
set -euo pipefail

root="$(dirname "$(dirname "$(readlink -f "$0")")")"
home="$(mktemp -d)"
trap 'rm -rf "$home"' EXIT
export HOME="$home" XDG_DATA_HOME="$home/.local/share" XDG_CONFIG_HOME="$home/.config"
gtk4="$home/.config/gtk-4.0"
# Without this, uninstall.sh turns the extension off in the session of whoever runs the test.
mkdir -m 700 "$home/run"
export XDG_RUNTIME_DIR="$home/run" DBUS_SESSION_BUS_ADDRESS="unix:path=$home/run/none"

mkdir -p "$gtk4/assets"
echo 'mine' > "$gtk4/gtk.css"
echo 'mine' > "$gtk4/assets/mine.svg"
echo 'mine' > "$gtk4/settings.ini"
overrides="$home/.local/share/flatpak/overrides/global"
mkdir -p "$(dirname "$overrides")"
printf '[Context]\nfilesystems=~/.icons:ro;\n' > "$overrides"
before="$(cd "$gtk4" && find . -type f -exec sha256sum {} + | sort)"

"$root/install.sh" dark >/dev/null
"$root/install.sh" light >/dev/null
[[ -f "$home/.themes/SamvivanGlass-Dark/gnome-shell/gnome-shell.css" ]]
[[ -f "$home/.local/share/gnome-shell/extensions/glass-surfaces@samvivan/pane.js" ]]
[[ -f "$home/.themes/SamvivanGlass-Dark/gtk-2.0/gtkrc" ]]
cmp "$gtk4/gtk.css" "$root/build/libadwaita/gtk-Light.css"
grep -q '@media (prefers-color-scheme: dark)' "$gtk4/gtk.css"
if grep -qE 'url\("?(assets|windows-assets)|-gtk-recolor' "$gtk4/gtk.css"; then echo 'Images left outside the stylesheet' >&2; exit 1; fi
if command -v flatpak >/dev/null; then
  [[ "$(grep -o '~/.themes:ro' "$overrides" | wc -l)" == 1 ]]
  grep -q '~/.icons:ro' "$overrides"
fi
if command -v snap >/dev/null; then "$root/snap.sh" pack >/dev/null; fi

"$root/uninstall.sh" >/dev/null
"$root/uninstall.sh" >/dev/null
[[ "$before" == "$(cd "$gtk4" && find . -type f -exec sha256sum {} + | sort)" ]]
[[ -z "$(ls "$home/.themes")" ]]
[[ "$(cat "$overrides")" == $'[Context]\nfilesystems=~/.icons:ro;' ]]
echo PASS
