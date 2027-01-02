#!/usr/bin/env python3
"""Builds the Meniscus Liquid Glass GDM gresource bundle (gdm-theme.gresource)."""

from __future__ import annotations

import argparse
import math
import os
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

from PIL import Image, ImageEnhance, ImageFilter

SYSTEM_GRESOURCE = Path('/usr/share/gnome-shell/gnome-shell-theme.gresource')


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Build Meniscus gdm-theme.gresource')
    parser.add_argument('root', type=Path, help='Path to samvivan-glass-theme repository root')
    parser.add_argument('out', type=Path, help='Output directory for gdm-theme.gresource')
    parser.add_argument('--wallpaper', type=Path, default=None, help='Source wallpaper image path')
    parser.add_argument('--blur', type=float, default=28.0, help='Gaussian blur radius (default: 28)')
    parser.add_argument('--brightness', type=float, default=0.72, help='Backdrop brightness multiplier (default: 0.72)')
    parser.add_argument('--size', default='1920x1080', help='Backdrop target dimensions WxH (default: 1920x1080)')
    parser.add_argument(
        '--highlight',
        choices=['glass', 'subtle', 'accent'],
        default='glass',
        help='User card hover/focus highlight style (default: glass)',
    )
    return parser.parse_args(argv)


def parse_size(size_str: str) -> tuple[int, int]:
    w_s, h_s = size_str.lower().split('x', 1)
    return int(w_s), int(h_s)


def make_backdrop(src: Path, dst: Path, width: int, height: int, blur: float, brightness: float) -> None:
    """Cover-crops, blurs, dims, and applies a subtle radial edge vignette."""
    img = Image.open(src).convert('RGB')
    src_ratio = img.width / img.height
    dst_ratio = width / height

    if src_ratio > dst_ratio:
        new_h = height
        new_w = round(height * src_ratio)
    else:
        new_w = width
        new_h = round(width / src_ratio)

    img = img.resize((new_w, new_h), Image.Resampling.LANCZOS)
    left = (new_w - width) // 2
    top = (new_h - height) // 2
    img = img.crop((left, top, left + width, top + height))

    if blur > 0:
        img = img.filter(ImageFilter.GaussianBlur(radius=blur))
    if brightness != 1.0:
        img = ImageEnhance.Brightness(img).enhance(brightness)

    # Subtle radial vignette so the bright center holds focus and edges feel grounded.
    vignette = Image.new('L', (width, height), 255)
    vw, vh = 160, 90
    small = Image.new('L', (vw, vh), 255)
    pixels = small.load()
    cx, cy = (vw - 1) / 2.0, (vh - 1) / 2.0
    max_d = math.hypot(cx, cy)
    for y in range(vh):
        for x in range(vw):
            d = math.hypot((x - cx) / 1.08, (y - cy) * 1.06) / max_d
            t = max(0.0, min(1.0, (d - 0.35) / 0.75))
            strength = 1.0 - 0.36 * (t * t)
            pixels[x, y] = int(255 * strength)
    vignette = small.resize((width, height), Image.Resampling.BICUBIC)
    dark = Image.new('RGB', (width, height), (8, 10, 16))
    img = Image.composite(img, dark, vignette)

    img.save(dst, format='JPEG', quality=92, optimize=True)


def run_sassc(scss_path: Path, out_css: Path, theme_src: Path, highlight: str) -> None:
    source = f"$gdm_user_highlight: '{highlight}';\n" + scss_path.read_text(encoding='utf-8')
    res = subprocess.run(
        ['sassc', '-s', '-I', str(theme_src), '-M', '-t', 'expanded'],
        input=source,
        text=True,
        capture_output=True,
        check=True,
    )
    out_css.write_text(res.stdout, encoding='utf-8')


def extract_system_resource(resource_path: str, dst: Path) -> bool:
    if not SYSTEM_GRESOURCE.exists():
        return False
    res = subprocess.run(
        ['gresource', 'extract', str(SYSTEM_GRESOURCE), resource_path],
        capture_output=True,
    )
    if res.returncode == 0 and res.stdout:
        dst.write_bytes(res.stdout)
        return True
    return False


def main(argv: list[str]) -> int:
    args = parse_args(argv)
    root = args.root.resolve()
    out_dir = args.out.resolve()
    theme_src = root / 'src' / 'theme'

    wallpaper = args.wallpaper
    if wallpaper is None:
        wallpaper = root / 'src' / 'extension' / 'assets' / 'bloom-dark.jpg'
    wallpaper = wallpaper.resolve()
    if not wallpaper.is_file():
        print(f'Wallpaper not found: {wallpaper}', file=sys.stderr)
        return 1

    width, height = parse_size(args.size)
    out_dir.mkdir(parents=True, exist_ok=True)
    out_resource = out_dir / 'gdm-theme.gresource'

    with tempfile.TemporaryDirectory(prefix='meniscus-gdm-') as tmp:
        stage = Path(tmp)
        assets_dir = stage / 'assets'
        assets_dir.mkdir(parents=True)

        # 1. Backdrop image
        make_backdrop(wallpaper, stage / 'background.jpg', width, height, args.blur, args.brightness)

        # 2. Compile GDM stylesheets
        gdm_css = stage / 'gdm.css'
        gdm_light_css = stage / 'gnome-shell-light.css'
        run_sassc(theme_src / 'gdm.scss', gdm_css, theme_src, args.highlight)
        shutil.copy2(gdm_css, stage / 'gdm3.css')
        shutil.copy2(gdm_css, stage / 'gnome-shell.css')
        shutil.copy2(gdm_css, stage / 'gnome-shell-dark.css')
        run_sassc(theme_src / 'gdm-light.scss', gdm_light_css, theme_src, args.highlight)

        # 3. Copy Meniscus shell assets referenced by url("assets/...")
        gs_assets = theme_src / 'assets' / 'gnome-shell'
        for sub in ('common-assets', 'assets-Dark', 'theme'):
            src_sub = gs_assets / sub
            if src_sub.is_dir():
                for item in src_sub.iterdir():
                    if item.is_file():
                        shutil.copy2(item, assets_dir / item.name)

        # Copy top-level SVGs / CSS expected in /org/gnome/shell/theme/
        for name in ('no-events.svg', 'no-notifications.svg', 'process-working.svg'):
            src_file = assets_dir / name
            if src_file.is_file():
                shutil.copy2(src_file, stage / name)
        pad_osd = gs_assets / 'pad-osd.css'
        if pad_osd.is_file():
            shutil.copy2(pad_osd, stage / 'pad-osd.css')

        # 4. System fallback resources (high-contrast CSS & stock SVGs)
        for sys_name in (
            'gnome-shell-high-contrast.css',
            'gnome-shell-start.svg',
            'calendar-today.svg',
            'calendar-today-light.svg',
            'workspace-placeholder.svg',
        ):
            dst = stage / sys_name
            if not extract_system_resource(f'/org/gnome/shell/theme/{sys_name}', dst):
                if sys_name == 'gnome-shell-high-contrast.css':
                    shutil.copy2(gdm_css, dst)
                elif sys_name == 'calendar-today.svg' and (assets_dir / 'calendar-today.svg').is_file():
                    shutil.copy2(assets_dir / 'calendar-today.svg', dst)

        # 5. Build gresource XML manifest
        gresources = ET.Element('gresources')
        gresource = ET.SubElement(gresources, 'gresource', prefix='/org/gnome/shell/theme')

        rel_files = sorted(
            p.relative_to(stage).as_posix()
            for p in stage.rglob('*')
            if p.is_file()
        )
        for rel in rel_files:
            el = ET.SubElement(gresource, 'file')
            el.text = rel

        xml_path = stage / 'gdm-theme.gresource.xml'
        ET.ElementTree(gresources).write(xml_path, encoding='utf-8', xml_declaration=True)

        # 6. Compile gresource
        subprocess.run(
            ['glib-compile-resources', f'--sourcedir={stage}', f'--target={out_resource}', str(xml_path)],
            check=True,
        )

    # 7. Verify bundled contents
    listed = subprocess.run(
        ['gresource', 'list', str(out_resource)],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.splitlines()

    required = [
        '/org/gnome/shell/theme/gdm.css',
        '/org/gnome/shell/theme/background.jpg',
        '/org/gnome/shell/theme/gnome-shell-high-contrast.css',
        '/org/gnome/shell/theme/assets/calendar-today.svg',
    ]
    missing = [r for r in required if r not in listed]
    if missing:
        print(f'ERROR: Missing required resources in {out_resource}: {missing}', file=sys.stderr)
        return 1

    print(f'Built GDM theme: {out_resource} ({len(listed)} resources, backdrop={wallpaper.name}, highlight={args.highlight})')
    return 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
