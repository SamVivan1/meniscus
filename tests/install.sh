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

# On another GNOME, or without one, nothing may be built or changed.
bin="$home/bin"
mkdir "$bin"
ln -s /usr/bin/* "$bin/"
rm -f "$bin/gnome-shell"
files() { find "$home" "$root" -name .git -prune -o -printf '%p %T@\n' | sort; }
refuses() {
  local there said
  there="$(files)"
  if said="$(PATH="$bin" "$root/install.sh" dark 2>&1)"; then echo "Installed anyway: $1" >&2; exit 1; fi
  [[ "$said" == *"$1"* ]] || { echo "Said '$said' instead of '$1'" >&2; exit 1; }
  [[ "$there" == "$(files)" ]] || { echo "Changed something: $1" >&2; exit 1; }
}
refuses 'GNOME Shell was not found'
for version in 50.2 52.0; do
  printf '#!/bin/sh\necho GNOME Shell %s\n' "$version" > "$bin/gnome-shell"
  chmod +x "$bin/gnome-shell"
  refuses "found GNOME Shell $version"
done

# Installed, but not turned on.
"$root/install.sh" dark >/dev/null
[[ "$before" == "$(cd "$gtk4" && find . -type f -exec sha256sum {} + | sort)" ]]
[[ "$(cat "$overrides")" == $'[Context]\nfilesystems=~/.icons:ro;' ]]

# GTK 4 apps without libadwaita have only the colors that the theme defines. The two left out are from apps themselves.
for theme in "$root/build/themes/"*/gtk-4.0/gtk*.css; do
  missing="$(comm -23 <(grep -oP '(?<!^)@\w+_\w+' "$theme" | sort -u) <(sed -n 's/^@define-color \(\w*\) .*/@\1/p' "$theme" | sort -u) \
    | grep -vE '^@(colorpad|colorsetter)_' || true)"
  [[ -z "$missing" ]] || { echo "Not defined in $theme:" $missing >&2; exit 1; }
done

# Turned on, twice. The extension is not running.
"$data/apps.sh" on >/dev/null
"$data/apps.sh" on >/dev/null
cmp "$gtk4/gtk.css" "$css/gtk-Dark.css"
"$root/install.sh" light >/dev/null
[[ -f "$home/.themes/Meniscus-Dark/gnome-shell/gnome-shell.css" ]]
[[ -d "$home/.themes/Meniscus-Dark-Mac/gtk-4.0" && -d "$home/.themes/Meniscus-Light-Mac/gtk-4.0" ]]
[[ -f "$home/.local/share/gnome-shell/extensions/glass-surfaces@samvivan/pane.js" ]]
[[ -f "$home/.themes/Meniscus-Dark/gtk-2.0/gtkrc" ]]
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
# Same for macOS Adaptive mode.
cp "$css/gtk-Dark-Mac.css" "$gtk4/gtk.css"
"$root/install.sh" light >/dev/null
cmp "$gtk4/gtk.css" "$css/gtk-Light-Mac.css"
bash -c "$login"
cmp "$gtk4/gtk.css" "$css/gtk-Light.css"
# What someone wrote there in the meantime is theirs.
echo '/* mine */' > "$gtk4/gtk.css"
bash -c "$login"
[[ "$(cat "$gtk4/gtk.css")" == '/* mine */' ]]

# Neither an update nor removing it may throw that away.
"$root/install.sh" dark >/dev/null
cmp "$gtk4/gtk.css" "$css/gtk-Dark.css"
[[ "$(cat "$gtk4/gtk.css.changed")" == '/* mine */' ]]
echo '/* newer */' > "$gtk4/gtk.css"

# It has to come off on any GNOME: this is still the wrong one.
PATH="$bin" "$root/uninstall.sh" >/dev/null
PATH="$bin" "$root/uninstall.sh" >/dev/null
[[ "$(cat "$gtk4/gtk.css.changed")" == '/* newer */' && "$(cat "$gtk4/gtk.css.changed.~1~")" == '/* mine */' ]]
rm "$gtk4/gtk.css.changed"*
[[ "$before" == "$(cd "$gtk4" && find . -type f -exec sha256sum {} + | sort)" ]]
[[ -z "$(ls "$home/.themes")" ]]
[[ ! -e "$data" && -z "$(find "$home/.config/systemd" -name '*samvivan*')" ]]
[[ "$(cat "$overrides")" == $'[Context]\nfilesystems=~/.icons:ro;' ]]
echo PASS
