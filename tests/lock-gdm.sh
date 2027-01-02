#!/usr/bin/env bash
# Visually tests Meniscus Lock Screen (Dark & Light) and GDM 51 Login Screen in isolated headless Shell sessions.
# Usage: tests/lock-gdm.sh [all|lock|gdm|smoke] [output dir]
set -euo pipefail

root="$(dirname "$(dirname "$(readlink -f "$0")")")"
target="${1:-all}"
out="$(readlink -m "${2:-$root/build/test-lock-gdm}")"
mkdir -p "$out"
rm -f "$out"/*.png "$out"/*.log "$out"/result*.txt

# Prefer the user's MacTahoe night wallpaper for authentic lock-screen blur testing.
wallpaper="${GLASS_TEST_WALLPAPER:-}"
if [[ -z "$wallpaper" ]]; then
  for candidate in \
    "$HOME/.local/share/backgrounds/MacTahoe/MacTahoe-night.jpeg" \
    "$root/src/extension/assets/bloom-dark.jpg" \
    "$(find -L /usr/share/backgrounds -type f -name '*.[jp][pn]g' | sort | head -n 1)"; do
    if [[ -n "$candidate" && -f "$candidate" ]]; then
      wallpaper="$candidate"
      break
    fi
  done
fi

themes='user-theme@gnome-shell-extensions.gcampax.github.com'

run_headless() {
  local mode="$1"
  local variant="$2"
  local log="$out/shell-${mode}-${variant}.log"
  local result_dir="$out/.res-${mode}-${variant}"
  local home
  home="$(mktemp -d)"
  mkdir -p "$result_dir" "$home/run" "$home/.themes" "$home/.local/share/gnome-shell/extensions" "$home/.config/gtk-4.0"
  chmod 700 "$home/run"
  cp -r "$root/build/themes/"* "$home/.themes/"

  local extensions="$home/.local/share/gnome-shell/extensions"
  cp -r "$root/build/extension" "$extensions/glass-surfaces@samvivan"
  cp -r "$root/tests/lock-gdm-test@samvivan" "$extensions/"

  mkdir -p "$home/.local/share/samvivan-glass"
  cp "$root/build/libadwaita/gtk-$variant.css" "$home/.local/share/samvivan-glass/solid.css"
  cp "$root/build/libadwaita/gtk-$variant-Clear.css" "$home/.local/share/samvivan-glass/glass.css"
  cp "$root/build/libadwaita/gtk-$variant-Mac.css" "$home/.local/share/samvivan-glass/mac.css"
  cp "$home/.local/share/samvivan-glass/solid.css" "$home/.config/gtk-4.0/gtk.css"

  for dir in "$HOME/.local/share" /usr/share; do
    if [[ -d "$dir/gnome-shell/extensions/$themes" ]]; then
      cp -r "$dir/gnome-shell/extensions/$themes" "$extensions/"
      break
    fi
  done

  local scheme='default'
  [[ "$variant" == Dark ]] && scheme='prefer-dark'

  local ext_list="[\"$themes\", \"glass-surfaces@samvivan\", \"lock-gdm-test@samvivan\"]"
  if [[ "$mode" == gdm ]]; then
    ext_list='["lock-gdm-test@samvivan"]'
  fi

  echo "=== Running headless ${mode} (${variant}) ==="
  env -u WAYLAND_DISPLAY -u DISPLAY -u DBUS_SESSION_BUS_ADDRESS \
    HOME="$home" XDG_RUNTIME_DIR="$home/run" XDG_CONFIG_HOME="$home/.config" \
    XDG_DATA_HOME="$home/.local/share" XDG_CACHE_HOME="$home/.cache" \
    GLASS_TEST_OUT="$result_dir" GLASS_LOCK_GDM_MODE="$mode" VARIANT="$variant" \
    GLASS_GDM_RESOURCE="$root/build/gdm/gdm-theme.gresource" \
    SCHEME="$scheme" WALLPAPER="$wallpaper" THEMES="$themes" EXT_LIST="$ext_list" \
    timeout 120 dbus-run-session -- bash -c '
      export DBUS_SYSTEM_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS"
      gsettings set org.gnome.desktop.interface color-scheme "$SCHEME"
      gsettings set org.gnome.desktop.interface accent-color "blue"
      gsettings set org.gnome.desktop.interface gtk-theme "Meniscus-$VARIANT"
      gsettings set org.gnome.desktop.interface enable-hot-corners false
      gsettings set org.gnome.desktop.notifications show-in-lock-screen true
      gsettings set org.gnome.shell welcome-dialog-last-shown-version 999
      gsettings set org.gnome.desktop.background picture-uri "file://$WALLPAPER"
      gsettings set org.gnome.desktop.background picture-uri-dark "file://$WALLPAPER"
      gsettings set org.gnome.shell enabled-extensions "$EXT_LIST"
      dconf write /org/gnome/shell/extensions/user-theme/name "\"Meniscus-$VARIANT\""
      exec gnome-shell --headless --no-x11 --force-animations --wayland-display "meniscus-${GLASS_LOCK_GDM_MODE}-${VARIANT}" --virtual-monitor 1600x1000
    ' > "$log" 2>&1 || true

  mv -f "$result_dir"/*.png "$out/" 2>/dev/null || true
  cp -f "$result_dir/result.txt" "$out/result-${mode}-${variant}.txt" 2>/dev/null || true
  rm -rf "$result_dir" "$home"

  if [[ ! -f "$out/result-${mode}-${variant}.txt" ]]; then
    echo "FAIL (${mode}-${variant}): Shell exited early; see $log" >&2
    tail -n 30 "$log" >&2 || true
    return 1
  fi

  cat "$out/result-${mode}-${variant}.txt"
  if grep -E "JS ERROR|St-WARNING" "$log"; then
    echo "FAIL (${mode}-${variant}): Found JS ERROR or St-WARNING in $log" >&2
    return 1
  fi
  grep -qx PASS "$out/result-${mode}-${variant}.txt"
}

run_gdm_smoke() {
  echo "=== Running real --mode=gdm smoke test ==="
  local log="$out/shell-gdm-smoke.log"
  local gdm_data
  local home
  gdm_data="$(mktemp -d)"
  home="$(mktemp -d)"
  mkdir -p "$home/run"
  chmod 700 "$home/run"

  for item in /usr/share/gnome-shell/*; do
    base="$(basename "$item")"
    [[ "$base" == gdm-theme.gresource ]] && continue
    ln -s "$item" "$gdm_data/$base"
  done
  cp "$root/build/gdm/gdm-theme.gresource" "$gdm_data/gdm-theme.gresource"

  env -u WAYLAND_DISPLAY -u DISPLAY -u DBUS_SESSION_BUS_ADDRESS \
    HOME="$home" XDG_RUNTIME_DIR="$home/run" GNOME_SHELL_DATADIR="$gdm_data" \
    timeout 6 dbus-run-session -- bash -c '
      export DBUS_SYSTEM_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS"
      exec gnome-shell --headless --no-x11 --mode=gdm --wayland-display meniscus-gdm-smoke --virtual-monitor 1600x1000
    ' > "$log" 2>&1 || true

  rm -rf "$gdm_data" "$home"
  if grep -E "No valid stylesheet|Failed to load resource|St-WARNING|Couldn't find stylesheet|Error loading.*gdm" "$log"; then
    echo "FAIL (gdm-smoke): resource or CSS error found in $log" >&2
    return 1
  fi
  echo "PASS (gdm-smoke)"
}

[[ -f "$root/build/gdm/gdm-theme.gresource" ]] || { echo "Run ./build.sh first." >&2; exit 1; }

case "$target" in
  lock)
    run_headless lock Dark
    run_headless lock Light
    ;;
  gdm)
    run_headless gdm Dark
    ;;
  smoke)
    run_gdm_smoke
    ;;
  all)
    run_headless lock Dark
    run_headless lock Light
    run_gdm_smoke
    run_headless gdm Dark
    ;;
  *)
    echo "Usage: $0 [all|lock|gdm|smoke] [output dir]" >&2
    exit 2
    ;;
esac

echo "Screenshots saved in $out:"
ls -lh "$out"/*.png 2>/dev/null || true
