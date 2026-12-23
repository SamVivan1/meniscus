#!/usr/bin/env bash
# Apps must stay readable whenever the extension does not run: right after installing, after turning it off,
# after an error when unlocking, after removing it, and on a GNOME that refuses to load it.
# In between it checks that the glass is there when it does run.
# Usage: tests/readable.sh [Dark|Light] [output dir]
# Needs xdg-desktop-portal-gnome: GTK 4 asks it for the name of the theme.
# Runs install.sh, which builds: not at the same time as another test in the same folder.
set -euo pipefail

root="$(dirname "$(dirname "$(readlink -f "$0")")")"
variant="${1:-Dark}"
out="$(readlink -m "${2:-$root/build-readable/$variant}")"
home="$(mktemp -d)"
trap 'rm -rf "$home"' EXIT

extensions="$home/.local/share/gnome-shell/extensions"
rm -rf "$out"
mkdir -p "$out" "$home/run" "$extensions/other-test@samvivan"
chmod 700 "$home/run"
cp -r "$root/tests/readable-test@samvivan" "$extensions/"
echo '{"uuid": "other-test@samvivan", "name": "Other", "description": "Does nothing.", "shell-version": ["51"]}' \
  > "$extensions/other-test@samvivan/metadata.json"
echo 'export default class { enable() {} disable() {} }' > "$extensions/other-test@samvivan/extension.js"

scheme='default'
[[ "$variant" == Dark ]] && scheme='prefer-dark'
unit="$home/.config/systemd/user/samvivan-glass-solid.service"

phase() {
  env -u WAYLAND_DISPLAY -u DISPLAY -u DBUS_SESSION_BUS_ADDRESS -u XDG_DATA_DIRS \
    HOME="$home" XDG_RUNTIME_DIR="$home/run" XDG_CONFIG_HOME="$home/.config" XDG_CURRENT_DESKTOP=GNOME \
    XDG_DATA_HOME="$home/.local/share" XDG_CACHE_HOME="$home/.cache" \
    GLASS_TEST_ROOT="$root" GLASS_TEST_OUT="$out" GLASS_TEST_PHASE="$1" VARIANT="$variant" SCHEME="$scheme" UNIT="$unit" \
    timeout 240 dbus-run-session -- bash -c '
      export DBUS_SYSTEM_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS"
      if [[ "$GLASS_TEST_PHASE" == installed ]]; then
        gsettings set org.gnome.desktop.interface color-scheme "$SCHEME"
        gsettings set org.gnome.desktop.interface enable-hot-corners false
        gsettings set org.gnome.shell welcome-dialog-last-shown-version 999
        gsettings set org.gnome.shell enabled-extensions "[\"readable-test@samvivan\", \"other-test@samvivan\"]"
      elif [[ -f "$UNIT" ]]; then
        # What systemd does before the Shell starts.
        bash -c "$(sed -n "s/^ExecStart=//p" "$UNIT")"
      fi
      exec gnome-shell --headless --no-x11 --force-animations --wayland-display glass-test --virtual-monitor 1600x1000
    ' > "$out/$1.log" 2>&1 || true
  # The portal for documents leaves its mount behind.
  fusermount3 -uz "$home/run/doc" 2>/dev/null || true
  rm -rf "$home/run/"*
  if [[ ! -f "$out/$1.txt" ]]; then echo "FAIL: $1: the Shell stopped early, see $out/$1.log" > "$out/$1.txt"; fi
  grep -h '^.*TEST ' "$out/$1.log" | sed 's/.*TEST /  /' || true
  cat "$out/$1.txt"
}

phase installed
phase active
# The Shell compares its own version with this list, so this is what an upgrade to GNOME 52 looks like to it.
sed -i 's/"shell-version": \["51"\]/"shell-version": ["50"]/' "$extensions/glass-surfaces@samvivan/metadata.json"
phase newer
sed -i 's/"shell-version": \["50"\]/"shell-version": ["51"]/' "$extensions/glass-surfaces@samvivan/metadata.json"
phase removed

# One error is part of the test.
if grep -h 'JS ERROR' "$out/"*.log | grep -v 'on purpose, from the test'; then exit 1; fi
[[ "$(cat "$out/"{installed,active,newer,removed}.txt)" == $'PASS\nPASS\nPASS\nPASS' ]]
