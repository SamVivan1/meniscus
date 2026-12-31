#!/usr/bin/env bash
# Snaps cannot read ~/.themes. This packs the themes as a Snap of their own and connects it to
# every installed Snap that takes GTK themes. Run it again after installing new Snaps.
# Usage: ./snap.sh pack|install|remove
set -euo pipefail

root="$(dirname "$(readlink -f "$0")")"
name=samvivan-glass-themes
file="$root/build/$name.snap"

pack() {
  [[ -d "$root/build/themes" ]] || "$root/build.sh"
  local dir="$root/build/snap"
  rm -rf "$dir" "$file"
  mkdir -p "$dir/meta" "$dir/share/themes"
  cp -r "$root/build/themes/"* "$dir/share/themes/"
  rm -rf "$dir/share/themes/"*/{gnome-shell,gtk-2.0}
  cat > "$dir/meta/snap.yaml" <<YAML
name: $name
version: '1'
summary: Meniscus GTK themes
description: Shares the Meniscus GTK 3 and GTK 4 themes with other Snaps.
architectures: [all]
base: bare
confinement: strict
grade: stable
slots:
  gtk-3-themes:
    interface: content
    source:
      read:
      - \$SNAP/share/themes/Meniscus-Dark
      - \$SNAP/share/themes/Meniscus-Dark-Clear
      - \$SNAP/share/themes/Meniscus-Dark-Mac
      - \$SNAP/share/themes/Meniscus-Light
      - \$SNAP/share/themes/Meniscus-Light-Clear
      - \$SNAP/share/themes/Meniscus-Light-Mac
YAML
  chmod -R a+rX "$dir"
  snap pack --filename="$name.snap" "$dir" "$root/build" >/dev/null
}

case "${1:-}" in
  pack)
    pack
    echo "Packed $file"
    ;;
  install)
    pack
    sudo snap install --dangerous "$file"
    snap connections | awk '$2 ~ /:gtk-3-themes$/ { print $2 }' | sort -u | while read -r plug; do
      sudo snap connect "$plug" "$name:gtk-3-themes" </dev/null || echo "Skipped $plug" >&2
    done
    echo 'Done. Restart open Snaps to see the theme.'
    ;;
  remove) sudo snap remove --purge "$name" ;;
  *) echo "Usage: $0 pack|install|remove" >&2; exit 2 ;;
esac
