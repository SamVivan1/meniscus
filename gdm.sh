#!/usr/bin/env bash
# Builds, installs, checks, or removes the Meniscus Liquid Glass GDM login screen theme.
# Usage:
#   ./gdm.sh build   [--wallpaper PATH|current] [--blur N] [--brightness F]
#   ./gdm.sh install [--wallpaper PATH|current] [--blur N] [--brightness F]
#   ./gdm.sh remove
#   ./gdm.sh status
set -euo pipefail

root="$(dirname "$(readlink -f "$0")")"
out_dir="$root/build/gdm"
out_file="$out_dir/gdm-theme.gresource"
dest_dir='/usr/share/gnome-shell/theme/Meniscus'
dest_file="$dest_dir/gdm-theme.gresource"
alt_link='/usr/share/gnome-shell/gdm-theme.gresource'
alt_name='gdm-theme.gresource'

usage() {
  sed -n '3,7s/^# //p' "$0" >&2
  exit 2
}

resolve_current_wallpaper() {
  local key='picture-uri-dark'
  local scheme
  scheme="$(gsettings get org.gnome.desktop.interface color-scheme 2>/dev/null || echo "'default'")"
  [[ "$scheme" != *dark* ]] && key='picture-uri'

  local uri
  uri="$(gsettings get org.gnome.desktop.background "$key" 2>/dev/null | tr -d "'")"
  if [[ "$uri" == file://* ]]; then
    python3 -c 'import sys, urllib.parse; print(urllib.parse.unquote(sys.argv[1][7:]))' "$uri"
  fi
}

cmd="${1:-}"
[[ -n "$cmd" ]] || usage
shift || true

build_args=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --wallpaper)
      [[ $# -ge 2 ]] || usage
      if [[ "$2" == current ]]; then
        wp="$(resolve_current_wallpaper)"
        if [[ -n "$wp" && -f "$wp" ]]; then
          build_args+=(--wallpaper "$wp")
        else
          echo "Warning: could not resolve current wallpaper; using Meniscus default." >&2
        fi
      else
        build_args+=(--wallpaper "$2")
      fi
      shift 2
      ;;
    --blur|--brightness|--size)
      [[ $# -ge 2 ]] || usage
      build_args+=("$1" "$2")
      shift 2
      ;;
    *) usage ;;
  esac
done

case "$cmd" in
  build)
    python3 "$root/tools/build-gdm.py" "$root" "$out_dir" "${build_args[@]}"
    ;;
  install)
    python3 "$root/tools/build-gdm.py" "$root" "$out_dir" "${build_args[@]}"
    sudo mkdir -p "$dest_dir"
    sudo cp "$out_file" "$dest_file"
    sudo chmod 644 "$dest_file"
    sudo update-alternatives --install "$alt_link" "$alt_name" "$dest_file" 20
    sudo update-alternatives --set "$alt_name" "$dest_file"
    echo "Installed Meniscus GDM theme at $dest_file."
    echo "Log out or reboot to see the new login screen. Revert with: ./gdm.sh remove"
    ;;
  remove)
    if [[ -e "$dest_file" ]]; then
      sudo update-alternatives --remove "$alt_name" "$dest_file" || true
      sudo update-alternatives --auto "$alt_name" || true
      sudo rm -rf "$dest_dir"
      echo "Removed Meniscus GDM theme and restored default GDM theme."
    else
      echo "Meniscus GDM theme is not installed at $dest_file."
    fi
    ;;
  status)
    update-alternatives --query "$alt_name"
    ;;
  *)
    usage
    ;;
esac
