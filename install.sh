#!/usr/bin/env bash
# Opens the wizard, which installs, updates and removes the theme. With a style, or without a terminal, it asks nothing:
# it builds and installs the themes, the glass extension and the libadwaita styling for the current user.
# Nothing looks different until settings.py turns it on. Snaps need root: see snap.sh.
# Usage: ./install.sh [dark|light]   (without a terminal and a style: follows the system color scheme)
set -euo pipefail

root="$(dirname "$(readlink -f "$0")")"
data="${XDG_DATA_HOME:-$HOME/.local/share}"
gtk4="${XDG_CONFIG_HOME:-$HOME/.config}/gtk-4.0"
# samvivan-glass is what the project was called up to 0.14. What people cannot see keeps it, so that updates find it.
backup="$gtk4/samvivan-glass-backup"
apps="$data/samvivan-glass"
units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
unit='samvivan-glass-solid.service'
uuid='glass-surfaces@samvivan'

if [[ $# == 0 && -t 0 && -t 1 ]]; then
  command -v python3 >/dev/null || { echo 'The installer needs python3.' >&2; exit 1; }
  exec python3 "$root/tools/wizard.py"
fi

case "${1:-}" in
  dark) variant=Dark ;;
  light) variant=Light ;;
  '')
    variant=Light
    [[ "$(gsettings get org.gnome.desktop.interface color-scheme)" == *dark* ]] && variant=Dark
    ;;
  *) echo "Usage: $0 [dark|light]" >&2; exit 2 ;;
esac

found="$(gnome-shell --version 2>/dev/null || true)"
if [[ ! "$found" =~ ^GNOME\ Shell\ 51(\.|$) ]]; then
  found="${found:+found $found}"
  echo "This theme needs GNOME 51, but ${found:-GNOME Shell was not found}. Nothing was changed." >&2
  exit 1
fi

"$root/build.sh"

for theme in "$root/build/themes/"*; do
  name="$(basename "$theme")"
  rm -rf "$HOME/.themes/$name"
  mkdir -p "$HOME/.themes"
  cp -r "$theme" "$HOME/.themes/"
done

# Up to 0.14 they were called SamvivanGlass. The extension that runs now only knows that name, so they are solid until the next login.
for key in /org/gnome/desktop/interface/gtk-theme /org/gnome/shell/extensions/user-theme/name; do
  now="$(dconf read "$key" 2>/dev/null || true)"
  if [[ "$now" == *SamvivanGlass-* ]]; then
    now="${now/SamvivanGlass/Meniscus}"
    dconf write "$key" "${now/-Clear/}"
  fi
done
rm -rf "$HOME/.themes/SamvivanGlass-"{Dark,Light}{,-Clear}

rm -rf "$data/gnome-shell/extensions/$uuid"
mkdir -p "$data/gnome-shell/extensions"
cp -r "$root/build/extension" "$data/gnome-shell/extensions/$uuid"

# Meniscus Link Nautilus integration (degrades silently when Meniscus Link is off).
if [[ -f "$data/gnome-shell/extensions/$uuid/nautilus-meniscus-link.py" ]]; then
  mkdir -p "$data/nautilus-python/extensions"
  ln -sf "$data/gnome-shell/extensions/$uuid/nautilus-meniscus-link.py" \
    "$data/nautilus-python/extensions/nautilus-meniscus-link.py"
fi

# Complete Meniscus Light & Dark icon and cursor themes (bundled MacTahoe base + Meniscus identity).
rm -rf "$data/icons/Meniscus-Icons"
for icon_theme in Meniscus-Icons-Light Meniscus-Icons-Dark; do
  if [[ -d "$root/build/icons/$icon_theme" ]]; then
    rm -rf "$data/icons/$icon_theme"
    mkdir -p "$data/icons"
    cp -a "$root/build/icons/$icon_theme" "$data/icons/$icon_theme"
    if command -v gtk-update-icon-cache >/dev/null; then
      gtk-update-icon-cache -f -q "$data/icons/$icon_theme" 2>/dev/null || rm -f "$data/icons/$icon_theme/icon-theme.cache"
    else
      rm -f "$data/icons/$icon_theme/icon-theme.cache"
    fi
  fi
done

# What styles the apps once the theme is turned on. The glass is for the extension: see tools/apps.sh.
look=solid
if cmp -s "$gtk4/gtk.css" "$apps/glass.css"; then
  look=glass
elif cmp -s "$gtk4/gtk.css" "$apps/mac.css"; then
  look=mac
fi
# Someone else's by now, so an update may not throw it away. Version 0.11 left nothing to tell by.
if [[ -d "$backup" && -f "$gtk4/gtk.css" ]] && ! cmp -s "$gtk4/gtk.css" "$apps/$look.css"; then
  mv -T --backup=numbered "$gtk4/gtk.css" "$gtk4/gtk.css.changed"
fi
rm -rf "$apps"
mkdir -p "$apps" "$units/graphical-session-pre.target.wants"
cp "$root/build/libadwaita/gtk-$variant.css" "$apps/solid.css"
cp "$root/build/libadwaita/gtk-$variant-Clear.css" "$apps/glass.css"
cp "$root/build/libadwaita/gtk-$variant-Mac.css" "$apps/mac.css"
cp "$root/tools/apps.sh" "$apps/"

# An update: it is on already, so apps get the new files at once.
if [[ -d "$backup" ]]; then
  rm -f "$gtk4/gtk.css"
  cp "$apps/$look.css" "$gtk4/gtk.css"
fi

cat > "$units/$unit" <<UNIT
[Unit]
Description=Solid app windows until the Glass Surfaces extension runs
Before=graphical-session-pre.target

[Service]
Type=oneshot
ExecStart="${apps//%/%%}/apps.sh" solid
UNIT
ln -sf "../$unit" "$units/graphical-session-pre.target.wants/$unit"
systemctl --user daemon-reload 2>/dev/null || true

cat <<DONE

Installed, but not turned on: nothing looks different yet. This saves your settings and turns it on:

  "$root/settings.py" on ${variant,,}

It also turns off other docks and Blur my Shell, or you get two docks and blur on top of blur. Add --keep-others
to leave them on. Then log out and back in, so the Shell finds the extension. Until then app windows are solid.

Snaps only take themes from another Snap. This asks for your password:

  "$root/snap.sh" install
DONE
