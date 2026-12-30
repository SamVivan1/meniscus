#!/usr/bin/env python3
"""Applies Meniscus brand identity onto src/icons/Meniscus-Icons/:
  1. places/scalable/start-here.svg  — 64x64 liquid-glass squircle emblem
  2. places/symbolic/start-here-symbolic.svg & actions/symbolic/start-here-symbolic.svg
     — 16x16 pure-fill, zero-stroke monochrome Meniscus emblem
  3. Upgrades the 18 default blue folders in places/scalable/ to Meniscus's
     sky-to-periwinkle liquid-glass gradient with a concave specular rim glow.
"""
import pathlib
import re
import xml.etree.ElementTree as ET

SQUIRCLE_PATH = (
    "M20.26 4c-5.782 0-9.743 1.725-12.321 4.535C5.374 11.331 4 15.34 4 19.876"
    "v24.248c0 4.538 1.374 8.545 3.939 11.341C10.517 58.275 14.479 60 20.26 60"
    "h23.549c5.782 0 9.743-1.724 12.321-4.535C58.695 52.67 60 49.03 60 44.125"
    "V20.786c0-5.935-1.305-9.456-3.87-12.252C53.552 5.725 49.59 4 43.809 4H25.494z"
)

START_HERE_SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">
  <defs>
    <clipPath id="meniscus-sq">
      <path d="{SQUIRCLE_PATH}"/>
    </clipPath>
    <linearGradient id="meniscus-body" x1="8" y1="5" x2="56" y2="59" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#1e2942"/>
      <stop offset="55%" stop-color="#111829"/>
      <stop offset="100%" stop-color="#0b0d14"/>
    </linearGradient>
    <linearGradient id="meniscus-rim" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#e0f2fe" stop-opacity="0.95"/>
      <stop offset="48%" stop-color="#7dd3fc" stop-opacity="0.6"/>
      <stop offset="100%" stop-color="#b3a9ff" stop-opacity="0.8"/>
    </linearGradient>
    <linearGradient id="meniscus-liquid" x1="12" y1="26" x2="52" y2="54" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#7dd3fc" stop-opacity="0.94"/>
      <stop offset="52%" stop-color="#60a5fa" stop-opacity="0.9"/>
      <stop offset="100%" stop-color="#8b7bff" stop-opacity="0.9"/>
    </linearGradient>
    <radialGradient id="meniscus-glow" cx="50%" cy="28%" r="46%">
      <stop offset="0%" stop-color="#bae6fd" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="#7dd3fc" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="meniscus-sheen" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.28"/>
      <stop offset="35%" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <g clip-path="url(#meniscus-sq)">
    <rect x="4" y="4" width="56" height="56" fill="url(#meniscus-body)"/>
    <rect x="4" y="4" width="56" height="56" fill="url(#meniscus-glow)"/>
    <path d="M11 29.8C17.2 37.2 23.8 40.2 32 40.2C40.2 40.2 46.8 37.2 53 29.8V43.8C53 49.4 48.5 53.9 42.9 53.9H21.1C15.5 53.9 11 49.4 11 43.8V29.8Z" fill="url(#meniscus-liquid)"/>
    <path d="M12.2 28.7C18.5 35.8 24.4 38.4 32 38.4C39.6 38.4 45.5 35.8 51.8 28.7" fill="none" stroke="#f0f9ff" stroke-width="2.4" stroke-linecap="round" opacity="0.9"/>
    <ellipse cx="32" cy="48.5" rx="14" ry="3.2" fill="#e0f2fe" opacity="0.16"/>
    <circle cx="32" cy="21" r="5" fill="#bae6fd" opacity="0.95"/>
    <circle cx="30.5" cy="19.3" r="1.5" fill="#ffffff" opacity="0.85"/>
    <rect x="4" y="4" width="56" height="56" fill="url(#meniscus-sheen)"/>
  </g>
  <path d="{SQUIRCLE_PATH}" fill="none" stroke="url(#meniscus-rim)" stroke-width="2.2"/>
</svg>
"""

# 16x16 pure-fill, zero-stroke monochrome Meniscus emblem:
# Rounded frame cutout (even-odd) + concave meniscus liquid basin + floating droplet.
START_HERE_SYMBOLIC_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">'
    '<path fill="#363636" fill-rule="evenodd" d="'
    'M4.8 1H11.2A3.8 3.8 0 0 1 15 4.8V11.2A3.8 3.8 0 0 1 11.2 15H4.8A3.8 3.8 0 0 1 1 11.2V4.8A3.8 3.8 0 0 1 4.8 1Z '
    'M4.8 2.3A2.5 2.5 0 0 0 2.3 4.8V11.2A2.5 2.5 0 0 0 4.8 13.7H11.2A2.5 2.5 0 0 0 13.7 11.2V4.8A2.5 2.5 0 0 0 11.2 2.3Z"/>'
    '<path fill="#363636" d="'
    'M3.2 8.2C4.65 9.95 6.2 10.75 8 10.75C9.8 10.75 11.35 9.95 12.8 8.2V11.2A1.6 1.6 0 0 1 11.2 12.8H4.8A1.6 1.6 0 0 1 3.2 11.2Z"/>'
    '<circle cx="8" cy="5.55" r="1.45" fill="#363636"/>'
    '</svg>\n'
)

DEFAULT_BLUE_FOLDERS = [
    "folder.svg",
    "folder-bookmark.svg",
    "folder-cloud.svg",
    "folder-code.svg",
    "folder-documents.svg",
    "folder-download.svg",
    "folder-games.svg",
    "folder-html.svg",
    "folder-images.svg",
    "folder-music.svg",
    "folder-open.svg",
    "folder-public.svg",
    "folder-root.svg",
    "folder-temp.svg",
    "folder-templates.svg",
    "folder-videos.svg",
    "user-desktop.svg",
    "user-home.svg",
]

FRONT_OLD = (
    '<stop offset="0" stop-color="#88ccf2"/>'
    '<stop offset="1" stop-color="#67b1de"/>'
)
FRONT_NEW = (
    '<stop offset="0" stop-color="#92dcff"/>'
    '<stop offset=".55" stop-color="#5ea8ec"/>'
    '<stop offset="1" stop-color="#6d88f2"/>'
)

BACK_OLD = (
    '<stop offset="0" stop-color="#7cc1ea"/>'
    '<stop offset="1" stop-color="#56a1d3"/>'
)
BACK_NEW = (
    '<stop offset="0" stop-color="#78c4f4"/>'
    '<stop offset="1" stop-color="#4e86d4"/>'
)

# Subtle concave meniscus liquid-glass specular lip on the upper front folder panel.
# Uses MacTahoe's 16.933 viewBox coordinates.
MENISCUS_GLOW_OVERLAY = (
    '<path fill="#f0f9ff" opacity=".32" '
    'd="M1.852 4.498c-.586 0-1.058.472-1.058 1.058v.42c2.2.78 4.8 1.18 7.672 1.18'
    's5.473-.4 7.673-1.18v-.42c0-.586-.472-1.058-1.058-1.058H1.852z"/>'
    '<path fill="#e0f2fe" opacity=".18" '
    'd="M.794 5.976v.35c2.2.82 4.8 1.24 7.672 1.24s5.473-.42 7.673-1.24v-.35'
    'c-2.2.78-4.8 1.18-7.673 1.18s-5.472-.4-7.672-1.18z"/>'
)


def write_unlink(path: pathlib.Path, content: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() or path.is_symlink():
        path.unlink()
    path.write_text(content, encoding="utf-8")


def main():
    root = pathlib.Path(__file__).resolve().parent.parent
    theme = root / "src" / "icons" / "Meniscus-Icons"

    # 1. start-here (full-color) & start-here-symbolic (pure-fill monochrome)
    start_full = theme / "places" / "scalable" / "start-here.svg"
    write_unlink(start_full, START_HERE_SVG)
    ET.parse(start_full)

    for rel in ("places/symbolic/start-here-symbolic.svg", "actions/symbolic/start-here-symbolic.svg"):
        dst = theme / rel
        write_unlink(dst, START_HERE_SYMBOLIC_SVG)
        raw = dst.read_text(encoding="utf-8")
        assert "stroke=" not in raw and "stroke-width=" not in raw, f"Unexpected stroke in {dst}"
        ET.parse(dst)
    print("Wrote Meniscus start-here.svg and start-here-symbolic.svg (places & actions).")

    # 2. Upgrade the 18 default blue folders to Meniscus liquid-glass folders
    upgraded = 0
    for name in DEFAULT_BLUE_FOLDERS:
        fp = theme / "places" / "scalable" / name
        if not fp.exists() or fp.is_symlink():
            raise FileNotFoundError(f"Expected real folder SVG: {fp}")
        text = fp.read_text(encoding="utf-8")
        orig = text
        # Apply gradient upgrades (idempotent)
        text = text.replace(FRONT_OLD, FRONT_NEW)
        text = text.replace(BACK_OLD, BACK_NEW)
        # Also handle alternate attribute order or whitespace if any
        if "#88ccf2" in text:
            text = text.replace("#88ccf2", "#92dcff").replace("#67b1de", "#6d88f2")
        if "#7cc1ea" in text:
            text = text.replace("#7cc1ea", "#78c4f4").replace("#56a1d3", "#4e86d4")
        # Inject specular meniscus lip once (marked with data-meniscus or exact substring)
        if MENISCUS_GLOW_OVERLAY not in text and 'd="M1.852 4.498' in text:
            # Insert right after the front rect (rx="1.058" ry="1.058"/>)
            if 'ry="1.058"/>' in text:
                text = text.replace('ry="1.058"/>', 'ry="1.058"/>' + MENISCUS_GLOW_OVERLAY, 1)
            else:
                text = re.sub(r"</svg>\s*$", MENISCUS_GLOW_OVERLAY + "</svg>", text)
        if text != orig:
            fp.write_text(text, encoding="utf-8")
            upgraded += 1
        ET.parse(fp)
    print(f"Upgraded {upgraded}/{len(DEFAULT_BLUE_FOLDERS)} default folders to Meniscus liquid-glass (all XML valid).")


if __name__ == "__main__":
    main()
