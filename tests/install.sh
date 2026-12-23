#!/usr/bin/env bash
# Installs twice and uninstalls in a throwaway home: earlier GTK 4 files and Flatpak overrides must survive.
# Apps keep their look until the theme is turned on, and then stay solid unless the extension says otherwise.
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

data="$home/.local/share/samvivan-glass"
css="$root/build/libadwaita"

# Installed, but not turned on.
"$root/install.sh" dark >/dev/null
[[ "$before" == "$(cd "$gtk4" && find . -type f -exec sha256sum {} + | sort)" ]]
[[ "$(cat "$overrides")" == $'[Context]\nfilesystems=~/.icons:ro;' ]]

# Turned on, twice. The extension is not running.
"$data/apps.sh" on >/dev/null
"$data/apps.sh" on >/dev/null
cmp "$gtk4/gtk.css" "$css/gtk-Dark.css"
"$root/install.sh" light >/dev/null
[[ -f "$home/.themes/SamvivanGlass-Dark/gnome-shell/gnome-shell.css" ]]
[[ -f "$home/.local/share/gnome-shell/extensions/glass-surfaces@samvivan/pane.js" ]]
[[ -f "$home/.themes/SamvivanGlass-Dark/gtk-2.0/gtkrc" ]]
cmp "$gtk4/gtk.css" "$css/gtk-Light.css"
grep -q '@media (prefers-color-scheme: dark)' "$gtk4/gtk.css"
if grep -qE 'url\("?(assets|windows-assets)|-gtk-recolor' "$gtk4/gtk.css"; then echo 'Images left outside the stylesheet' >&2; exit 1; fi
if command -v flatpak >/dev/null; then
  [[ "$(grep -o '~/.themes:ro' "$overrides" | wc -l)" == 1 ]]
  grep -q '~/.icons:ro' "$overrides"
fi
if command -v snap >/dev/null; then "$root/snap.sh" pack >/dev/null; fi

# An update leaves the glass of a running extension alone, and the next login takes it away.
login="$(sed -n 's/^ExecStart=//p' "$home/.config/systemd/user/graphical-session-pre.target.wants/samvivan-glass-solid.service")"
cp "$css/gtk-Light-Clear.css" "$gtk4/gtk.css"
"$root/install.sh" dark >/dev/null
cmp "$gtk4/gtk.css" "$css/gtk-Dark-Clear.css"
bash -c "$login"
cmp "$gtk4/gtk.css" "$css/gtk-Dark.css"
# What someone wrote there in the meantime is theirs.
echo '/* mine */' > "$gtk4/gtk.css"
bash -c "$login"
[[ "$(cat "$gtk4/gtk.css")" == '/* mine */' ]]

"$root/uninstall.sh" >/dev/null
"$root/uninstall.sh" >/dev/null
[[ "$before" == "$(cd "$gtk4" && find . -type f -exec sha256sum {} + | sort)" ]]
[[ -z "$(ls "$home/.themes")" ]]
[[ ! -e "$data" && -z "$(find "$home/.config/systemd" -name '*samvivan*')" ]]
[[ "$(cat "$overrides")" == $'[Context]\nfilesystems=~/.icons:ro;' ]]
echo PASS
