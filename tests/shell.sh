#!/usr/bin/env bash
# Runs the built theme and extension in a headless Shell with its own home, away from your session.
# Usage: tests/shell.sh [Dark|Light] [output dir]
# Run ./build.sh first: this tests what is in build/.
# GLASS_TEST_MONITORS=2 adds a monitor. GLASS_TEST_SCALE=1.25 sets a fractional scale, GLASS_TEST_APP=... opens an app behind the glass.
# GLASS_TEST_WINDOWS=1 tests the glass of app windows instead of the Shell's own, GLASS_TEST_BLUR=1 the blurred backgrounds,
# GLASS_TEST_BAR=1 the top bar and how windows open (needs GLASS_TEST_APP=gnome-calculator),
# GLASS_TEST_TOGETHER=1 every part of the top bar at once, and the settings,
# GLASS_TEST_VITALS=1 the numbers in the top bar and their card (with GLASS_TEST_SIZE=1920x1200 GLASS_TEST_SCALE=1.25 as on a laptop),
# GLASS_TEST_MEDIA=1 the media card, also on the lock screen, GLASS_TEST_TRAY=1 the tray, GLASS_TEST_SIDES=1 the dock at the other edges and on every monitor.
set -euo pipefail

root="$(dirname "$(dirname "$(readlink -f "$0")")")"
variant="${1:-Dark}"
out="$(readlink -m "${2:-$root/build/test-$variant}")"
home="$(mktemp -d)"
trap 'rm -rf "$home"' EXIT

mkdir -p "$out" "$home/run" "$home/.themes" "$home/.local/share/gnome-shell/extensions"
chmod 700 "$home/run"
rm -f "$out"/*.png "$out/result.txt"
cp -r "$root/build/themes/"* "$home/.themes/"
extensions="$home/.local/share/gnome-shell/extensions"
mkdir -p "$home/.config/gtk-4.0" "$home/Downloads"
echo 'XDG_DOWNLOAD_DIR="$HOME/Downloads"' > "$home/.config/user-dirs.dirs"
touch -d "2 days ago" "$home/Downloads/old notes.txt"
touch "$home/Downloads/a report with quite a long name that has to be shortened somewhere.pdf"
touch "$home/new.txt"
{
  echo '<?xml version="1.0"?><xbel version="1.0">'
  for file in "2026-01-01 Downloads/old%20notes.txt" "2026-01-02 new.txt" "2026-01-03 gone.txt"; do
    date="${file%% *}T10:00:00Z"
    echo "<bookmark href=\"file://$home/${file#* }\" added=\"$date\" modified=\"$date\" visited=\"$date\"/>"
  done
  echo '</xbel>'
} > "$home/.local/share/recently-used.xbel"
# As install.sh leaves them: solid, until the extension runs.
mkdir "$home/.local/share/samvivan-glass"
cp "$root/build/libadwaita/gtk-$variant.css" "$home/.local/share/samvivan-glass/solid.css"
cp "$root/build/libadwaita/gtk-$variant-Clear.css" "$home/.local/share/samvivan-glass/glass.css"
cp "$root/build/libadwaita/gtk-$variant-Mac.css" "$home/.local/share/samvivan-glass/mac.css"
cp "$home/.local/share/samvivan-glass/solid.css" "$home/.config/gtk-4.0/gtk.css"
cp -r "$root/build/extension" "$extensions/glass-surfaces@samvivan"
cp -r "$root/tests/shell-test@samvivan" "$extensions/"

# The User Themes extension loads the Shell theme.
themes='user-theme@gnome-shell-extensions.gcampax.github.com'
for dir in "$HOME/.local/share" /usr/share; do
  if [[ -d "$dir/gnome-shell/extensions/$themes" ]]; then
    cp -r "$dir/gnome-shell/extensions/$themes" "$extensions/"
    break
  fi
done

# Stands in for the sound of the computer: a beat, as there is no sound server in here.
mkdir "$home/bin"
cat > "$home/bin/pw-record" <<'BEAT'
#!/usr/bin/env python3
import array, math, sys, time
start = time.monotonic()
for turn in range(10 ** 6):
    volume = 20000 if turn % 12 < 4 else 3000
    tones = (80, 300, 1200, 8000)
    sys.stdout.buffer.write(array.array('h', (int(volume / 4 * sum(math.sin(math.tau * hertz * i / 48000) for hertz in tones))
                                              for i in range(2048))).tobytes())
    sys.stdout.buffer.flush()
    time.sleep(max(0, start + turn * 2048 / 48000 - time.monotonic()))
BEAT
chmod +x "$home/bin/pw-record"

# Any detailed picture shows the refraction better than the plain default colour.
wallpaper="${GLASS_TEST_WALLPAPER:-$(find -L /usr/share/backgrounds -type f -name '*.[jp][pn]g' | sort | head -n 1)}"
scheme='default'
[[ "$variant" == Dark ]] && scheme='prefer-dark'

env -u WAYLAND_DISPLAY -u DISPLAY -u DBUS_SESSION_BUS_ADDRESS \
  HOME="$home" PATH="$home/bin:$PATH" XDG_RUNTIME_DIR="$home/run" XDG_CONFIG_HOME="$home/.config" \
  XDG_DATA_HOME="$home/.local/share" XDG_CACHE_HOME="$home/.cache" \
  SECOND="$([[ "${GLASS_TEST_MONITORS:-1}" == 2 ]] && echo "--virtual-monitor 1280x800")" \
  GLASS_TEST_ROOT="$root" GLASS_TEST_OUT="$out" VARIANT="$variant" SCHEME="$scheme" WALLPAPER="$wallpaper" THEMES="$themes" \
  timeout 180 dbus-run-session -- bash -c '
    # Quick Settings would switch the real Wi-Fi, Bluetooth and power profile. This bus has none of them.
    export DBUS_SYSTEM_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS"
    if gdbus call --system -d org.freedesktop.NetworkManager -o / -m org.freedesktop.DBus.Peer.Ping; then
      echo "FAIL: the test can reach the real system" > "$GLASS_TEST_OUT/result.txt"
      exit
    fi
    gsettings set org.gnome.desktop.interface color-scheme "$SCHEME"
    gsettings set org.gnome.desktop.interface gtk-theme "Meniscus-$VARIANT"
    gsettings set org.gnome.desktop.app-folders folder-children "[\"Test\"]"
    folder=org.gnome.desktop.app-folders.folder:/org/gnome/desktop/app-folders/folders/Test/
    gsettings set $folder name Test
    gsettings set $folder apps "[\"org.gnome.Calculator.desktop\", \"org.gnome.TextEditor.desktop\", \"org.gnome.Settings.desktop\"]"
    gsettings set org.gnome.shell welcome-dialog-last-shown-version 999
    # The virtual pointer starts out in the hot corner.
    gsettings set org.gnome.desktop.interface enable-hot-corners false
    gsettings set org.gnome.shell enabled-extensions "[\"$THEMES\", \"glass-surfaces@samvivan\", \"shell-test@samvivan\"]"
    gsettings set org.gnome.desktop.background picture-uri "file://$WALLPAPER"
    gsettings set org.gnome.desktop.background picture-uri-dark "file://$WALLPAPER"
    dconf write /org/gnome/shell/extensions/user-theme/name "\"Meniscus-$VARIANT\""
    [[ -n "${GLASS_TEST_APP:-}" ]] && (sleep 4; WAYLAND_DISPLAY=glass-test $GLASS_TEST_APP) &
    [[ -n "${GLASS_TEST_SCALE:-}" ]] && (
      sleep 2
      display=(gdbus call --session -d org.gnome.Mutter.DisplayConfig -o /org/gnome/Mutter/DisplayConfig -m)
      state="$("${display[@]}" org.gnome.Mutter.DisplayConfig.GetCurrentState)"
      serial="$(grep -oE "uint32 [0-9]+" <<< "$state" | head -n 1)"
      mode="$(grep -oE "${GLASS_TEST_SIZE:-1600x1000}@[0-9.]+" <<< "$state" | head -n 1)"
      "${display[@]}" org.gnome.Mutter.DisplayConfig.ApplyMonitorsConfig "$serial" 1 \
        "[(0, 0, $GLASS_TEST_SCALE, 0, true, [(\"Meta-0\", \"$mode\", {})])]" {}
    ) &
    exec gnome-shell --headless --no-x11 --force-animations --wayland-display glass-test --virtual-monitor ${GLASS_TEST_SIZE:-1600x1000} $SECOND
  ' > "$out/shell.log" 2>&1 || true

cat "$out/result.txt" 2>/dev/null || { echo "FAIL: the Shell stopped early, see $out/shell.log"; exit 1; }
grep -E "JS ERROR|no glass for|GlassSurfaces(Window)?Pane" "$out/shell.log" && exit 1
grep -qx PASS "$out/result.txt"
