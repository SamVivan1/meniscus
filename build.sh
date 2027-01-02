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

# GTK 3 or 4, light or dark, whether windows are see-through, and glass style ('clear' or 'mac').
gtk_css() { { echo "\$clear: $3; \$glass_style: '${4:-clear}';"; cat "$src/gtk$1-$2.scss"; } | sassc -s -I "$src" -M -t expanded; }

for variant in Light Dark; do
  theme="$out/themes/Meniscus-$variant"
  shell="$theme/gnome-shell"
  mkdir -p "$shell/assets"

  cat > "$theme/index.theme" <<INDEX
[Desktop Entry]
Type=X-GNOME-Metatheme
Name=Meniscus-$variant
Comment=Liquid glass theme for GNOME, based on MacTahoe
Encoding=UTF-8

[X-GNOME-Metatheme]
GtkTheme=Meniscus-$variant
INDEX

  sassc -M -t expanded "$src/gnome-shell-$variant.scss" "$shell/gnome-shell.css"
  cp "$src/assets/gnome-shell/"{common-assets,"assets-$variant",theme}/* "$shell/assets/"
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
  sed "s/Meniscus-$variant/&-Clear/" "$theme/index.theme" > "$theme-Clear/index.theme"
  for gtk in 3 4; do
    gtk_css "$gtk" "$variant" true clear > "$theme-Clear/gtk-$gtk.0/gtk.css"
    gtk_css "$gtk" Dark true clear > "$theme-Clear/gtk-$gtk.0/gtk-dark.css"
  done

  # Selective macOS-style glass: clear floating chrome and sidebars, solid dark/light app content.
  mkdir "$theme-Mac"
  cp -r "$theme/gtk-"* "$theme-Mac/"
  sed "s/Meniscus-$variant/&-Mac/" "$theme/index.theme" > "$theme-Mac/index.theme"
  for gtk in 3 4; do
    gtk_css "$gtk" "$variant" true mac > "$theme-Mac/gtk-$gtk.0/gtk.css"
    gtk_css "$gtk" Dark true mac > "$theme-Mac/gtk-$gtk.0/gtk-dark.css"
  done
done

# What libadwaita reads: one file per preferred variant that follows the system to the other one.
gtk4_css() { echo "$out/themes/Meniscus-$1/gtk-4.0/gtk.css"; }
mkdir -p "$out/libadwaita"
for clear in '' -Clear -Mac; do
  dark="$(gtk4_css "Dark$clear")" light="$(gtk4_css "Light$clear")"
  python3 "$root/tools/universal-gtk4.py" "$dark" "$light" light > "$out/libadwaita/gtk-Dark$clear.css"
  python3 "$root/tools/universal-gtk4.py" "$light" "$dark" dark > "$out/libadwaita/gtk-Light$clear.css"
done

# After that, because these are not for libadwaita, which has its own.
for theme in {Light,Dark}{,-Clear,-Mac}; do
  dir="$out/themes/Meniscus-$theme/gtk-4.0"
  variant="${theme%-Clear}"
  variant="${variant%-Mac}"
  gtk_css 4 plain "false; \$variant: '${variant,,}'" >> "$dir/gtk.css"
  gtk_css 4 plain "false; \$variant: 'dark'" >> "$dir/gtk-dark.css"
done

mkdir -p "$out/icons"
python3 "$root/tools/build-icons.py" "$root/src/icons" "$out/icons"
mkdir -p "$out/extension"
if command -v git >/dev/null && git -C "$root" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  # Package tracked and untracked non-ignored extension files so new modules like lockScreen.js are included,
  # while keeping local temp folders (e.g. assets_tmp_*) out of the zip.
  (
    cd "$root/src/extension"
    git -C "$root" ls-files --cached --others --exclude-standard -z -- src/extension \
      | sed -z 's|^src/extension/||' \
      | grep -zvE '(^|/)(assets_tmp_[^/]*|__pycache__)(/|$)|\.pyc$|\.DS_Store$' \
      | tar --null -T - -cf -
  ) | tar -xf - -C "$out/extension"
else
  cp -r "$root/src/extension/." "$out/extension/"
  find "$out/extension" \( -name 'assets_tmp_*' -o -name '__pycache__' -o -name '*.pyc' -o -name '.DS_Store' \) -exec rm -rf {} +
fi
glib-compile-schemas --strict "$out/extension/schemas"
(cd "$out/extension" && zip -qr "$out/glass-surfaces@samvivan.shell-extension.zip" .)
if command -v glib-compile-resources >/dev/null && python3 -c "import PIL" 2>/dev/null; then
  python3 "$root/tools/build-gdm.py" "$root" "$out/gdm"
else
  echo "Skipping GDM gresource build (needs glib-compile-resources and python3-pil)" >&2
fi
if [[ -d "$root/src/plymouth" ]]; then
  cp -a "$root/src/plymouth" "$out/plymouth"
fi
echo "Built in $out"
