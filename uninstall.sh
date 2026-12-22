#!/usr/bin/env bash
# Removes what install.sh added and puts the previous libadwaita styling back.
set -euo pipefail

data="${XDG_DATA_HOME:-$HOME/.local/share}"
gtk4="${XDG_CONFIG_HOME:-$HOME/.config}/gtk-4.0"
backup="$gtk4/samvivan-glass-backup"
uuid='glass-surfaces@samvivan'

gnome-extensions disable "$uuid" 2>/dev/null || true
rm -rf "$data/gnome-shell/extensions/$uuid" "$HOME/.themes/SamvivanGlass-"{Dark,Light}

# The backup folder marks our install: without it, the files here are not ours to delete.
if [[ -d "$backup" ]]; then
  rm -rf "$gtk4/gtk.css" "$gtk4/assets" "$gtk4/windows-assets"
  find "$backup" -mindepth 1 -maxdepth 1 -exec mv -t "$gtk4" {} +
  rmdir "$backup"
fi

echo 'Removed. If the theme was in use, pick another one in GNOME Tweaks.'
