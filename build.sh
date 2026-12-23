#!/usr/bin/env bash
# Compiles both theme variants, each with solid and with see-through windows, and the extension into build/.
set -euo pipefail

root="$(dirname "$(readlink -f "$0")")"
src="$root/src/theme"
out="$root/build"

for tool in sassc zip glib-compile-schemas python3; do
  command -v "$tool" >/dev/null || { echo "Missing dependency: $tool" >&2; exit 1; }
done

rm -rf "$out"

# GTK 3 or 4, light or dark, and whether windows are see-through.
gtk_css() { { echo "\$clear: $3;"; cat "$src/gtk$1-$2.scss"; } | sassc -s -I "$src" -M -t expanded; }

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
    gtk_css "$gtk" "$variant" false > "$dir/gtk.css"
    gtk_css "$gtk" Dark false > "$dir/gtk-dark.css"
    cp -r "$src/assets/gtk/assets" "$dir/assets"
    cp -r "$src/assets/gtk/scalable" "$dir/assets/scalable"
    cp -r "$src/assets/gtk/windows-assets/titlebutton" "$dir/windows-assets"
  done

  # The same for GTK with see-through windows. The extension picks it while it runs.
  mkdir "$theme-Clear"
  cp -r "$theme/gtk-"* "$theme-Clear/"
  sed "s/SamvivanGlass-$variant/&-Clear/" "$theme/index.theme" > "$theme-Clear/index.theme"
  for gtk in 3 4; do
    gtk_css "$gtk" "$variant" true > "$theme-Clear/gtk-$gtk.0/gtk.css"
    gtk_css "$gtk" Dark true > "$theme-Clear/gtk-$gtk.0/gtk-dark.css"
  done
done

# What libadwaita reads: one file per preferred variant that follows the system to the other one.
gtk4_css() { echo "$out/themes/SamvivanGlass-$1/gtk-4.0/gtk.css"; }
mkdir -p "$out/libadwaita"
for clear in '' -Clear; do
  dark="$(gtk4_css "Dark$clear")" light="$(gtk4_css "Light$clear")"
  python3 "$root/tools/universal-gtk4.py" "$dark" "$light" light > "$out/libadwaita/gtk-Dark$clear.css"
  python3 "$root/tools/universal-gtk4.py" "$light" "$dark" dark > "$out/libadwaita/gtk-Light$clear.css"
done

# After that, because these are not for libadwaita, which has its own.
for variant in Light Dark; do
  dir="$out/themes/SamvivanGlass-$variant/gtk-4.0"
  gtk_css 4 plain "false; \$variant: '${variant,,}'" >> "$dir/gtk.css"
  gtk_css 4 plain "false; \$variant: 'dark'" >> "$dir/gtk-dark.css"
done

cp -r "$root/src/extension" "$out/extension"
glib-compile-schemas --strict "$out/extension/schemas"
(cd "$out/extension" && zip -qr "$out/glass-surfaces@samvivan.shell-extension.zip" .)
echo "Built in $out"
