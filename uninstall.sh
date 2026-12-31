#!/usr/bin/env bash
# Removes what install.sh added and puts the previous libadwaita styling back. For Snaps: snap.sh remove.
set -euo pipefail

data="${XDG_DATA_HOME:-$HOME/.local/share}"
gtk4="${XDG_CONFIG_HOME:-$HOME/.config}/gtk-4.0"
# samvivan-glass is what the project was called up to 0.14. What people cannot see keeps it, so that updates find it.
backup="$gtk4/samvivan-glass-backup"
apps="$data/samvivan-glass"
flatpak_added="$data/samvivan-glass-flatpak"
flatpak_overrides="${FLATPAK_USER_DIR:-$data/flatpak}/overrides/global"
units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
unit='samvivan-glass-solid.service'
uuid='glass-surfaces@samvivan'

gnome-extensions disable "$uuid" 2>/dev/null || true

# The backup folder marks our install: without it, the files here are not ours to delete.
if [[ -d "$backup" ]]; then
  if cmp -s "$gtk4/gtk.css" "$apps/solid.css" || cmp -s "$gtk4/gtk.css" "$apps/glass.css" || cmp -s "$gtk4/gtk.css" "$apps/mac.css"; then rm "$gtk4/gtk.css"; fi
  # What came after us is not ours either, but makes way for what was here before.
  for item in gtk.css assets windows-assets; do
    if [[ -e "$gtk4/$item" || -L "$gtk4/$item" ]]; then
      mv -T --backup=numbered "$gtk4/$item" "$gtk4/$item.changed"
    fi
  done
  find "$backup" -mindepth 1 -maxdepth 1 -exec mv -t "$gtk4" {} +
  rmdir "$backup"
fi

rm -rf "$data/gnome-shell/extensions/$uuid" "$HOME/.themes/"{Meniscus,SamvivanGlass}-{Dark,Light}{,-Clear,-Mac} "$data/icons/Meniscus-Icons"{,-Light,-Dark} "$apps"
rm -f "$data/nautilus-python/extensions/nautilus-meniscus-link.py"
rm -f "$units/$unit" "$units/graphical-session-pre.target.wants/$unit"
systemctl --user daemon-reload 2>/dev/null || true

# "flatpak override --nofilesystem" would forbid the folders instead of forgetting them.
if [[ -f "$flatpak_added" ]]; then
  while read -r entry; do
    [[ -f "$flatpak_overrides" ]] && sed -i "/^filesystems=/s|\([=;]\)$entry;|\1|" "$flatpak_overrides"
  done < "$flatpak_added"
  [[ -f "$flatpak_overrides" ]] && sed -i '/^filesystems=$/d' "$flatpak_overrides"
  rm "$flatpak_added"
fi

echo 'Removed. If the theme was in use, pick another one in GNOME Tweaks.'
