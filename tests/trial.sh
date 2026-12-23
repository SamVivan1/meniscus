#!/usr/bin/env bash
# Turns a trial on twice and off again in a throwaway home: the settings from before must come back.
set -euo pipefail

root="$(dirname "$(dirname "$(readlink -f "$0")")")"
home="$(mktemp -d)"
trap 'rm -rf "$home"' EXIT
themes='user-theme@gnome-shell-extensions.gcampax.github.com'
mkdir -p "$home/run" "$home/theme/$themes"
chmod 700 "$home/run"
cp -r "$root/"{src,tools,build.sh,install.sh,uninstall.sh,snap.sh,trial.sh,settings.py} "$home/theme/"
echo '{}' > "$home/theme/$themes/metadata.json"

env -i HOME="$home" PATH=/usr/bin:/bin LANG=C.UTF-8 XDG_RUNTIME_DIR="$home/run" dbus-run-session -- bash -c '
  set -euo pipefail
  dconf write /org/gnome/shell/enabled-extensions "[\"mine@example.org\", \"blur-my-shell@aunetx\"]"
  dconf write /org/gnome/desktop/interface/gtk-theme "\"Yaru\""
  before="$(dconf dump /)"
  "$HOME/theme/trial.sh" --as-user on
  [[ -z "$(dconf read /org/gnome/shell/extensions/glass-surfaces/show-vitals)" ]]
  "$HOME/theme/trial.sh" --as-user on everything
  for part in logo media tray vitals awake; do
    [[ "$(dconf read "/org/gnome/shell/extensions/glass-surfaces/show-$part")" == true ]]
  done
  enabled="$(gsettings get org.gnome.shell enabled-extensions)"
  [[ "$enabled" == "['\''mine@example.org'\'', '\''$1'\'', '\''glass-surfaces@samvivan'\'']" ]]
  [[ "$(gsettings get org.gnome.shell disabled-extensions)" == *ubuntu-dock@ubuntu.com* ]]
  [[ "$(gsettings get org.gnome.desktop.interface gtk-theme)" == "'\''Meniscus-Dark'\''" ]]
  [[ -d "$HOME/.themes/Meniscus-Dark" ]]
  # Only copied where the computer does not have it for everyone.
  if [[ -d "/usr/share/gnome-shell/extensions/$1" ]]; then
    [[ ! -e "$HOME/.local/share/gnome-shell/extensions/$1" ]]
  else
    [[ -d "$HOME/.local/share/gnome-shell/extensions/$1" ]]
  fi
  "$HOME/theme/trial.sh" --as-user off
  [[ "$(dconf dump /)" == "$before" ]]
  [[ ! -e "$HOME/.themes/Meniscus-Dark" && ! -e "$HOME/.local/share/gnome-shell/extensions/$1" ]]
  "$HOME/theme/trial.sh" --as-user off
  [[ "$(dconf dump /)" == "$before" ]]

  # Turned on by hand before, as version 0.11 said to: that theme must not come back once it is gone.
  dconf write /org/gnome/desktop/interface/gtk-theme "\"Meniscus-Dark\""
  "$HOME/theme/trial.sh" --as-user on
  "$HOME/theme/trial.sh" --as-user off
  [[ -z "$(dconf read /org/gnome/desktop/interface/gtk-theme)" ]]
  dconf write /org/gnome/desktop/interface/gtk-theme "\"Yaru\""

  # An update from 0.14, whose themes had another name: they move along, and turning it off still brings back what was there.
  "$HOME/theme/trial.sh" --as-user on
  mv "$HOME/.themes/Meniscus-Dark" "$HOME/.themes/SamvivanGlass-Dark"
  dconf write /org/gnome/desktop/interface/gtk-theme "\"SamvivanGlass-Dark-Clear\""
  dconf write /org/gnome/shell/extensions/user-theme/name "\"SamvivanGlass-Dark\""
  mkdir "$HOME/bin"
  printf "#!/bin/sh\necho GNOME Shell 51.0\n" > "$HOME/bin/gnome-shell"
  chmod +x "$HOME/bin/gnome-shell"
  PATH="$HOME/bin:$PATH" "$HOME/theme/install.sh" dark >/dev/null
  [[ "$(dconf read /org/gnome/desktop/interface/gtk-theme)" == "'\''Meniscus-Dark'\''" ]]
  [[ "$(dconf read /org/gnome/shell/extensions/user-theme/name)" == "'\''Meniscus-Dark'\''" ]]
  [[ -d "$HOME/.themes/Meniscus-Dark" && ! -e "$HOME/.themes/SamvivanGlass-Dark" ]]
  dconf write /org/gnome/desktop/interface/gtk-theme "\"SamvivanGlass-Dark\""
  "$HOME/theme/trial.sh" --as-user off
  [[ "$(dconf read /org/gnome/desktop/interface/gtk-theme)" == "'\''Yaru'\''" ]]

  # What was turned on or picked in the meantime stays.
  "$HOME/theme/trial.sh" --as-user on
  dconf write /org/gnome/shell/enabled-extensions "[\"mine@example.org\", \"new@example.org\", \"$1\", \"glass-surfaces@samvivan\"]"
  dconf write /org/gnome/desktop/interface/gtk-theme "\"Other\""
  "$HOME/theme/trial.sh" --as-user off
  [[ "$(gsettings get org.gnome.shell enabled-extensions)" == "['\''mine@example.org'\'', '\''new@example.org'\'', '\''blur-my-shell@aunetx'\'']" ]]
  [[ "$(gsettings get org.gnome.desktop.interface gtk-theme)" == "'\''Other'\''" ]]
' bash "$themes"
echo PASS
