#!/usr/bin/env bash
# Styles the apps. Glass is only readable while the extension runs, and nothing in an app can tell. So windows
# are solid by default, and the extension itself changes them to glass while it runs (src/extension/apps.js).
# install.sh puts this next to both stylesheets, in ~/.local/share/samvivan-glass.
# Usage: apps.sh on      style libadwaita, and let Flatpak apps read the themes
#        apps.sh solid   at every login, before the Shell: take back the glass of the last session
set -euo pipefail

here="$(dirname "$(readlink -f "$0")")"
data="${XDG_DATA_HOME:-$HOME/.local/share}"
gtk4="${XDG_CONFIG_HOME:-$HOME/.config}/gtk-4.0"
backup="$gtk4/samvivan-glass-backup"
flatpak_added="$data/samvivan-glass-flatpak"

on() {
  # libadwaita ignores themes and only reads this folder. Whatever was here first is kept
  # once, so that turning it on twice never overwrites it with our own files.
  mkdir -p "$gtk4"
  if [[ ! -d "$backup" ]]; then
    mkdir "$backup"
    for item in gtk.css assets windows-assets; do
      if [[ -e "$gtk4/$item" || -L "$gtk4/$item" ]]; then
        mv "$gtk4/$item" "$backup/"
      fi
    done
    cp "$here/solid.css" "$gtk4/gtk.css"
  fi

  # Flatpak apps see neither folder by default. What is added here is written down for uninstall.sh.
  if command -v flatpak >/dev/null; then
    allowed="$(flatpak override --user --show; flatpak override --system --show 2>/dev/null || true)"
    for path in '~/.themes' xdg-config/gtk-4.0 xdg-data/icons; do
      if ! grep -qE "[=;]$path(:|;|\$)" <<<"$allowed"; then
        flatpak override --user --filesystem="$path:ro"
        echo "$path:ro" >> "$flatpak_added"
      fi
    done
  fi
}

solid() {
  # Only our own glass: the file may have been changed by hand since.
  if cmp -s "$gtk4/gtk.css" "$here/glass.css" || cmp -s "$gtk4/gtk.css" "$here/mac.css"; then
    cp "$here/solid.css" "$gtk4/gtk.css.new"
    mv "$gtk4/gtk.css.new" "$gtk4/gtk.css"
  fi

  theme="$(gsettings get org.gnome.desktop.interface gtk-theme)"
  if [[ "$theme" == *Meniscus-*-Clear* ]]; then
    gsettings set org.gnome.desktop.interface gtk-theme "${theme/-Clear/}"
  elif [[ "$theme" == *Meniscus-*-Mac* ]]; then
    gsettings set org.gnome.desktop.interface gtk-theme "${theme/-Mac/}"
  fi
}

case "${1:-}" in
  on|solid) "$1" ;;
  *) echo "Usage: $0 on|solid" >&2; exit 2 ;;
esac
