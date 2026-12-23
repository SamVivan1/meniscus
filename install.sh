#!/usr/bin/env bash
# Opens the wizard, which installs, updates and removes the theme. With a style, or without a terminal, it asks nothing:
# it builds and installs the themes, the glass extension and the libadwaita styling for the current user,
# and lets Flatpak apps read them. Snaps need root: see snap.sh.
# Usage: ./install.sh [dark|light]   (without a terminal and a style: follows the system color scheme)
set -euo pipefail

root="$(dirname "$(readlink -f "$0")")"
data="${XDG_DATA_HOME:-$HOME/.local/share}"
gtk4="${XDG_CONFIG_HOME:-$HOME/.config}/gtk-4.0"
backup="$gtk4/samvivan-glass-backup"
flatpak_added="$data/samvivan-glass-flatpak"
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

if [[ "$(gnome-shell --version | grep -oE '[0-9]+' | head -n 1)" != 51 ]]; then
  echo "This theme targets GNOME 51; the glass extension will not load on other versions." >&2
fi

"$root/build.sh"

for name in SamvivanGlass-Dark SamvivanGlass-Light; do
  rm -rf "$HOME/.themes/$name"
  mkdir -p "$HOME/.themes"
  cp -r "$root/build/themes/$name" "$HOME/.themes/"
done

rm -rf "$data/gnome-shell/extensions/$uuid"
mkdir -p "$data/gnome-shell/extensions"
cp -r "$root/build/extension" "$data/gnome-shell/extensions/$uuid"

# libadwaita ignores themes and only reads this folder. Whatever was here first is kept
# once, so that installing twice never overwrites it with our own files.
mkdir -p "$gtk4"
if [[ ! -d "$backup" ]]; then
  mkdir "$backup"
  for item in gtk.css assets windows-assets; do
    if [[ -e "$gtk4/$item" || -L "$gtk4/$item" ]]; then
      mv "$gtk4/$item" "$backup/"
    fi
  done
fi
rm -rf "$gtk4/gtk.css" "$gtk4/assets" "$gtk4/windows-assets"
cp "$root/build/libadwaita/gtk-$variant.css" "$gtk4/gtk.css"

# Flatpak apps see neither folder by default. What is added here is written down for uninstall.sh.
if command -v flatpak >/dev/null; then
  allowed="$(flatpak override --user --show; flatpak override --system --show 2>/dev/null || true)"
  for path in '~/.themes' xdg-config/gtk-4.0; do
    if ! grep -qE "[=;]$path(:|;|\$)" <<<"$allowed"; then
      flatpak override --user --filesystem="$path:ro"
      echo "$path:ro" >> "$flatpak_added"
    fi
  done
fi

scheme=default
[[ $variant == Dark ]] && scheme=prefer-dark

cat <<DONE

Installed. Log out and back in so the Shell finds the extension, then turn everything on:

  gsettings set org.gnome.desktop.interface color-scheme $scheme
  gsettings set org.gnome.desktop.interface gtk-theme SamvivanGlass-$variant
  dconf write /org/gnome/shell/extensions/user-theme/name "'SamvivanGlass-$variant'"
  gnome-extensions enable $uuid

Glass Surfaces replaces Blur my Shell. Turn that off, or the effects stack:

  gnome-extensions disable blur-my-shell@aunetx

The extension brings its own dock. Turn off any other one, for example Dash2Dock Lite:

  gnome-extensions disable dash2dock-lite@icedman.github.com

Snaps only take themes from another Snap. This asks for your password:

  "$root/snap.sh" install
DONE
