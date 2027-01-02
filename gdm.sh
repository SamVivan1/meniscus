#!/usr/bin/env bash
# Builds, installs, checks, or removes the Meniscus Liquid Glass GDM login screen theme.
# Usage:
#   ./gdm.sh build   [--wallpaper PATH|current] [--blur N] [--brightness F] [--highlight glass|subtle|accent]
#   ./gdm.sh install [--wallpaper PATH|current] [--blur N] [--brightness F] [--highlight glass|subtle|accent] [--keep-logo]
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
dconf_dropin_name='95-meniscus-gdm'
ubuntu_dconf_dir='/usr/share/gdm/dconf'
etc_dconf_dir='/etc/dconf/db/gdm.d'
ubuntu_generate_config='/usr/share/gdm/generate-config'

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

reload_gdm_dconf() {
  if [[ -x "$ubuntu_generate_config" ]]; then
    sudo "$ubuntu_generate_config"
  elif command -v dconf >/dev/null; then
    sudo dconf update
  fi
}

hide_gdm_logo() {
  local target_file=''
  if [[ -d "$ubuntu_dconf_dir" ]]; then
    target_file="$ubuntu_dconf_dir/$dconf_dropin_name"
  elif [[ -d "$etc_dconf_dir" ]]; then
    target_file="$etc_dconf_dir/$dconf_dropin_name"
  else
    echo "Warning: GDM dconf directory not found; could not hide distro logo." >&2
    return 0
  fi

  printf '[org/gnome/login-screen]\nlogo=\x27\x27\n' | sudo tee "$target_file" >/dev/null
  sudo chmod 644 "$target_file"
  reload_gdm_dconf
  echo "Hid GDM distro logo via $target_file."
}

restore_gdm_logo() {
  local changed=0
  local file
  for file in "$ubuntu_dconf_dir/$dconf_dropin_name" "$etc_dconf_dir/$dconf_dropin_name"; do
    if [[ -e "$file" ]]; then
      sudo rm -f "$file"
      changed=1
    fi
  done
  if (( changed )); then
    reload_gdm_dconf
    echo "Restored default GDM distro logo."
  fi
}

cmd="${1:-}"
[[ -n "$cmd" ]] || usage
shift || true

build_args=()
keep_logo=0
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
    --blur|--brightness|--size|--highlight)
      [[ $# -ge 2 ]] || usage
      build_args+=("$1" "$2")
      shift 2
      ;;
    --keep-logo)
      keep_logo=1
      shift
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
    if (( keep_logo )); then
      restore_gdm_logo
    else
      hide_gdm_logo
    fi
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
    restore_gdm_logo
    ;;
  status)
    update-alternatives --query "$alt_name"
    echo ""
    if [[ -f "$ubuntu_dconf_dir/$dconf_dropin_name" ]]; then
      echo "Distro logo override: hidden ($ubuntu_dconf_dir/$dconf_dropin_name)"
    elif [[ -f "$etc_dconf_dir/$dconf_dropin_name" ]]; then
      echo "Distro logo override: hidden ($etc_dconf_dir/$dconf_dropin_name)"
    else
      echo "Distro logo override: default (not hidden by Meniscus)"
    fi
    ;;
  *)
    usage
    ;;
esac
