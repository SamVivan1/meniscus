#!/usr/bin/env bash
# Installs, checks, or removes the Meniscus minimal fluid Plymouth boot animation.
# Automatically backs up any previous non-Meniscus Plymouth theme and configuration before installing.
#
# Usage:
#   ./plymouth.sh install
#   ./plymouth.sh remove
#   ./plymouth.sh status
set -euo pipefail

root="$(dirname "$(readlink -f "$0")")"
src_dir="$root/src/plymouth"
if [[ ! -d "$src_dir" && -d "$root/build/plymouth" ]]; then
  src_dir="$root/build/plymouth"
fi

dest_dir='/usr/share/plymouth/themes/meniscus'
alt_link='/usr/share/plymouth/themes/default.plymouth'
alt_name='default.plymouth'
plymouth_conf='/etc/plymouth/plymouthd.conf'
data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
backup_root="$data_home/meniscus-plymouth-backup"
latest_link="$backup_root/latest"

usage() {
  sed -n '5,8s/^# //p' "$0" >&2
  exit 2
}

update_boot_image() {
  if command -v update-initramfs >/dev/null 2>&1; then
    sudo update-initramfs -u
  elif command -v dracut >/dev/null 2>&1; then
    sudo dracut --regenerate-all --force
  elif command -v mkinitcpio >/dev/null 2>&1; then
    sudo mkinitcpio -P
  else
    echo "Warning: no initramfs generator found (update-initramfs/dracut/mkinitcpio)." >&2
  fi
}

current_theme_name() {
  local name=''
  if [[ -f "$plymouth_conf" ]]; then
    name="$(awk -F= '/^Theme=/{print $2; exit}' "$plymouth_conf" | tr -d '[:space:]')"
  fi
  if [[ -z "$name" && -L "$alt_link" ]]; then
    local target
    target="$(readlink -f "$alt_link" 2>/dev/null || true)"
    if [[ -n "$target" ]]; then
      name="$(basename "$(dirname "$target")")"
    fi
  fi
  printf '%s' "$name"
}

save_backup_if_needed() {
  local active_name
  active_name="$(current_theme_name)"
  # Preserve the original pre-Meniscus backup across updates/reinstalls.
  if [[ "$active_name" == 'meniscus' && -L "$latest_link" && -d "$latest_link" ]]; then
    echo "Keeping existing pre-Meniscus backup at $(readlink -f "$latest_link")."
    return 0
  fi

  local ts backup_dir alt_target active_dir
  ts="$(date +%Y%m%d-%H%M%S)"
  backup_dir="$backup_root/$ts"
  mkdir -p "$backup_dir"

  [[ -f "$plymouth_conf" ]] && cp -a "$plymouth_conf" "$backup_dir/plymouthd.conf"
  if command -v update-alternatives >/dev/null 2>&1; then
    update-alternatives --query "$alt_name" > "$backup_dir/default.plymouth.query" 2>/dev/null || true
    alt_target="$(readlink -f "$alt_link" 2>/dev/null || true)"
    [[ -n "$alt_target" ]] && printf '%s\n' "$alt_target" > "$backup_dir/default.plymouth.target"
  fi
  if [[ -n "$active_name" && "$active_name" != 'meniscus' ]]; then
    printf '%s\n' "$active_name" > "$backup_dir/previous-theme-name"
    active_dir="/usr/share/plymouth/themes/$active_name"
    if [[ -d "$active_dir" ]]; then
      cp -a "$active_dir" "$backup_dir/$active_name"
    fi
  fi
  ln -sfn "$backup_dir" "$latest_link"
  echo "Backed up previous Plymouth setup (${active_name:-unknown}) to $backup_dir."
}

set_conf_theme() {
  local theme_name="$1"
  if [[ -f "$plymouth_conf" ]]; then
    if grep -q '^Theme=' "$plymouth_conf"; then
      sudo sed -i "s/^Theme=.*/Theme=$theme_name/" "$plymouth_conf"
    elif grep -q '^\[Daemon\]' "$plymouth_conf"; then
      sudo sed -i "/^\[Daemon\]/a Theme=$theme_name" "$plymouth_conf"
    else
      printf '\n[Daemon]\nTheme=%s\n' "$theme_name" | sudo tee -a "$plymouth_conf" >/dev/null
    fi
  else
    sudo mkdir -p "$(dirname "$plymouth_conf")"
    printf '[Daemon]\nTheme=%s\nShowDelay=0\nDeviceTimeout=8\n' "$theme_name" | sudo tee "$plymouth_conf" >/dev/null
  fi
}

cmd="${1:-}"
[[ -n "$cmd" ]] || usage

case "$cmd" in
  install)
    if [[ ! -f "$src_dir/meniscus.plymouth" || ! -f "$src_dir/meniscus.script" ]]; then
      echo "ERROR: Plymouth theme files missing in $src_dir." >&2
      exit 1
    fi
    png_count="$(find "$src_dir" -maxdepth 1 -name '*.png' | wc -l)"
    if (( png_count < 100 )); then
      echo "ERROR: Expected Plymouth PNG sprites in $src_dir (found $png_count)." >&2
      exit 1
    fi

    save_backup_if_needed

    sudo rm -rf "$dest_dir"
    sudo mkdir -p "$dest_dir"
    sudo cp -a "$src_dir/"* "$dest_dir/"
    sudo chmod 644 "$dest_dir/"*
    sudo chmod 755 "$dest_dir"

    if command -v update-alternatives >/dev/null 2>&1; then
      sudo update-alternatives --install "$alt_link" "$alt_name" "$dest_dir/meniscus.plymouth" 250
      sudo update-alternatives --set "$alt_name" "$dest_dir/meniscus.plymouth"
    elif command -v plymouth-set-default-theme >/dev/null 2>&1; then
      sudo plymouth-set-default-theme meniscus
    fi
    set_conf_theme 'meniscus'

    echo "Updating initramfs ..."
    update_boot_image

    echo "Installed Meniscus Plymouth theme at $dest_dir."
    echo "Reboot to see it. Revert anytime with: ./plymouth.sh remove"
    ;;

  remove)
    backup_dir=''
    if [[ -L "$latest_link" && -d "$latest_link" ]]; then
      backup_dir="$(readlink -f "$latest_link")"
    fi

    if [[ -n "$backup_dir" ]]; then
      echo "Restoring previous Plymouth setup from $backup_dir ..."
      if [[ -f "$backup_dir/previous-theme-name" ]]; then
        prev_name="$(cat "$backup_dir/previous-theme-name")"
        if [[ -n "$prev_name" && -d "$backup_dir/$prev_name" ]]; then
          sudo mkdir -p "/usr/share/plymouth/themes/$prev_name"
          sudo cp -a "$backup_dir/$prev_name/"* "/usr/share/plymouth/themes/$prev_name/"
        fi
      fi
      if [[ -f "$backup_dir/plymouthd.conf" ]]; then
        sudo cp -a "$backup_dir/plymouthd.conf" "$plymouth_conf"
      fi
      if command -v update-alternatives >/dev/null 2>&1; then
        if [[ -f "$backup_dir/default.plymouth.target" ]]; then
          prev_target="$(cat "$backup_dir/default.plymouth.target")"
          if [[ -f "$prev_target" ]]; then
            sudo update-alternatives --set "$alt_name" "$prev_target" || true
          else
            sudo update-alternatives --auto "$alt_name" || true
          fi
        else
          sudo update-alternatives --auto "$alt_name" || true
        fi
      fi
    elif command -v update-alternatives >/dev/null 2>&1; then
      sudo update-alternatives --auto "$alt_name" || true
    fi

    if [[ -d "$dest_dir" ]]; then
      if command -v update-alternatives >/dev/null 2>&1; then
        sudo update-alternatives --remove "$alt_name" "$dest_dir/meniscus.plymouth" || true
      fi
      sudo rm -rf "$dest_dir"
    fi

    echo "Updating initramfs ..."
    update_boot_image
    echo "Removed Meniscus Plymouth theme and restored previous boot animation."
    ;;

  status)
    echo "=== $plymouth_conf ==="
    if [[ -f "$plymouth_conf" ]]; then
      cat "$plymouth_conf"
    else
      echo "(not found)"
    fi
    echo ""
    if command -v update-alternatives >/dev/null 2>&1; then
      echo "=== default.plymouth alternative ==="
      update-alternatives --query "$alt_name" 2>/dev/null || echo "(unavailable)"
      echo ""
    fi
    echo "=== Backup ==="
    if [[ -L "$latest_link" && -d "$latest_link" ]]; then
      echo "Latest: $(readlink -f "$latest_link")"
    else
      echo "(none yet)"
    fi
    ;;

  *)
    usage
    ;;
esac
