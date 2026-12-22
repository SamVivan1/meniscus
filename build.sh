#!/usr/bin/env bash
# Compiles both theme variants and the extension into build/.
set -euo pipefail

root="$(dirname "$(readlink -f "$0")")"
src="$root/src/theme"
out="$root/build"

for tool in sassc zip glib-compile-schemas python3; do
  command -v "$tool" >/dev/null || { echo "Missing dependency: $tool" >&2; exit 1; }
done

rm -rf "$out"

for variant in Light Dark; do
  theme="$out/themes/SamvivanGlass-$variant"
  shell="$theme/gnome-shell"
  mkdir -p "$shell/assets"

  cat > "$theme/index.theme" <<INDEX
[Desktop Entry]
Type=X-GNOME-Metatheme
Name=SamvivanGlass-$variant
Comment=Liquid glass theme for GNOME, based on MacTahoe
Encoding=UTF-8

[X-GNOME-Metatheme]
GtkTheme=SamvivanGlass-$variant
INDEX

  sassc -M -t expanded "$src/gnome-shell-$variant.scss" "$shell/gnome-shell.css"
  cp "$src/assets/gnome-shell/"{common-assets,"assets-$variant",theme}/* "$shell/assets/"
  cp "$src/assets/gnome-shell/activities-apple.svg" "$shell/assets/activities.svg"
  cp "$src/assets/gnome-shell/activities-apple.svg" "$shell/assets/activities-white.svg"
  cp -r "$src/assets/gnome-shell/icons" "$src/assets/gnome-shell/pad-osd.css" "$shell/"
  mv "$shell/assets/"{no-events,no-notifications,process-working}.svg "$shell/"

  mkdir -p "$theme/gtk-2.0"
  cp "$src/gtk2/"{main,apps,panel}.rc "$theme/gtk-2.0/"
  cp "$src/gtk2/gtkrc-$variant" "$theme/gtk-2.0/gtkrc"
  cp "$src/gtk2/menubar-toolbar-$variant.rc" "$theme/gtk-2.0/menubar-toolbar.rc"
  cp -r "$src/assets/gtk2/$variant" "$theme/gtk-2.0/assets"

  for gtk in 3 4; do
    dir="$theme/gtk-$gtk.0"
    mkdir -p "$dir"
    sassc -M -t expanded "$src/gtk$gtk-$variant.scss" "$dir/gtk.css"
    sassc -M -t expanded "$src/gtk$gtk-Dark.scss" "$dir/gtk-dark.css"
    cp -r "$src/assets/gtk/assets" "$dir/assets"
    cp -r "$src/assets/gtk/scalable" "$dir/assets/scalable"
    cp -r "$src/assets/gtk/windows-assets/titlebutton" "$dir/windows-assets"
  done
done

# What libadwaita reads: one file per preferred variant that follows the system to the other one.
gtk4_css() { echo "$out/themes/SamvivanGlass-$1/gtk-4.0/gtk.css"; }
mkdir -p "$out/libadwaita"
python3 "$root/tools/universal-gtk4.py" "$(gtk4_css Dark)" "$(gtk4_css Light)" light > "$out/libadwaita/gtk-Dark.css"
python3 "$root/tools/universal-gtk4.py" "$(gtk4_css Light)" "$(gtk4_css Dark)" dark > "$out/libadwaita/gtk-Light.css"

cp -r "$root/src/extension" "$out/extension"
glib-compile-schemas --strict "$out/extension/schemas"
(cd "$out/extension" && zip -qr "$out/glass-surfaces@samvivan.shell-extension.zip" .)
echo "Built in $out"
