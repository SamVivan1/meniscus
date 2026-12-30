#!/usr/bin/env python3
"""Builds Meniscus-Icons-Light and Meniscus-Icons-Dark from src/icons/.

Usage: tools/build-icons.py <src_icons_dir> <out_icons_dir>
"""
from concurrent.futures import ThreadPoolExecutor
import os
import pathlib
import re
import shutil
import sys

# Light ink -> Dark ink replacements for standard monochrome directories.
DARK_HEX_MAP = (
    ("#363636", "#dedede"),
    ("#2e3436", "#dedede"),
    ("#333333", "#dedede"),
    ("#444444", "#dedede"),
    ("#555555", "#dedede"),
    ("#232629", "#dedede"),
    ("#666666", "#dedede"),
)
DARK_HEX_RE = re.compile(
    "|".join(re.escape(k) for k, _ in DARK_HEX_MAP),
    re.IGNORECASE,
)
DARK_HEX_LOOKUP = {k.lower(): v for k, v in DARK_HEX_MAP}

# Panel status icons (16/22/24/32) use crisp near-white #f2f2f2 in Dark mode.
PANEL_DARK_RE = re.compile(r"#363636|#2e3436", re.IGNORECASE)

# Directories recolored from Meniscus-Icons-Light into Meniscus-Icons-Dark.
RECOLOR_DIRS = (
    "actions/16", "actions/22", "actions/24", "actions/32", "actions/symbolic",
    "apps/16", "apps/22", "apps/32", "apps/symbolic",
    "categories/22", "categories/symbolic",
    "devices/16", "devices/22", "devices/24", "devices/32", "devices/symbolic",
    "emblems/symbolic",
    "emotes/symbolic",
    "mimes/symbolic",
    "places/16", "places/22", "places/24", "places/symbolic",
    "status/symbolic",
)
PANEL_RECOLOR_DIRS = (
    "status/16", "status/22", "status/24", "status/32",
)

# Shared full-color top-level directories symlinked from Dark -> ../Meniscus-Icons-Light/<dir>.
SHARED_TOP_DIRS = ("animations", "preferences")
# Shared full-color subdirectories symlinked from Dark -> ../../Meniscus-Icons-Light/<cat>/<sub>.
SHARED_SUBDIRS = (
    ("apps", "scalable"),
    ("categories", "32"),
    ("devices", "scalable"),
    ("emblems", "16"),
    ("emblems", "22"),
    ("emblems", "24"),
    ("emotes", "22"),
    ("mimes", "16"),
    ("mimes", "22"),
    ("mimes", "scalable"),
)
# Top-level categories that have @2x -> <cat> symlinks.
AT2X_CATS = (
    "actions", "animations", "apps", "categories", "devices",
    "emblems", "emotes", "mimes", "places", "preferences", "status",
)
# Dark places/scalable overrides that cannot be derived by simple hex recolor.
DARK_PLACES_OVERRIDES = ("user-trash.svg", "user-trash-full.svg")


def build_index_theme(base_index_text: str, name: str, comment: str, inherits: str) -> str:
    text = base_index_text
    text = re.sub(r"^Name=.*$", f"Name={name}", text, count=1, flags=re.MULTILINE)
    text = re.sub(r"^Comment=.*$", f"Comment={comment}", text, count=1, flags=re.MULTILINE)
    text = re.sub(r"^Inherits=.*$", f"Inherits={inherits}", text, count=1, flags=re.MULTILINE)

    # Ensure emotes/symbolic and emotes@2x/symbolic are registered
    if "emotes/symbolic" not in text:
        text = re.sub(
            r"(^Directories=.*)(emotes/22)",
            r"\1emotes/22,emotes/symbolic",
            text,
            count=1,
            flags=re.MULTILINE,
        )
    if "emotes@2x/symbolic" not in text:
        text = re.sub(
            r"(^ScaledDirectories=.*)(emotes@2x/22)",
            r"\1emotes@2x/22,emotes@2x/symbolic",
            text,
            count=1,
            flags=re.MULTILINE,
        )
    if "[emotes/symbolic]" not in text:
        text = text.rstrip() + "\n\n[emotes/symbolic]\nSize=16\nContext=Emotes\nMinSize=16\nMaxSize=512\nType=Scalable\n"
    if "[emotes@2x/symbolic]" not in text:
        text = text.rstrip() + "\n\n[emotes@2x/symbolic]\nSize=16\nScale=2\nContext=Emotes\nMinSize=16\nMaxSize=512\nType=Scalable\n"
    return text + "\n"


def copy_tree_fast(src: pathlib.Path, dst: pathlib.Path):
    if dst.exists() or dst.is_symlink():
        shutil.rmtree(dst) if dst.is_dir() and not dst.is_symlink() else dst.unlink()
    shutil.copytree(src, dst, symlinks=True)


def recolor_dir(args: tuple[pathlib.Path, pathlib.Path, bool]):
    src_dir, dst_dir, is_panel = args
    dst_dir.mkdir(parents=True, exist_ok=True)
    with os.scandir(src_dir) as it:
        for entry in it:
            dst = dst_dir / entry.name
            if entry.is_symlink():
                os.symlink(os.readlink(entry.path), dst)
            elif entry.is_file(follow_symlinks=False):
                if entry.name.endswith(".svg"):
                    raw = pathlib.Path(entry.path).read_text(encoding="utf-8", errors="ignore")
                    if is_panel:
                        out = PANEL_DARK_RE.sub("#f2f2f2", raw)
                    else:
                        out = DARK_HEX_RE.sub(lambda m: DARK_HEX_LOOKUP[m.group(0).lower()], raw)
                    dst.write_text(out, encoding="utf-8")
                else:
                    shutil.copy2(entry.path, dst)


def main():
    if len(sys.argv) != 3:
        sys.exit("Usage: build-icons.py <src_icons_dir> <out_icons_dir>")

    src_root = pathlib.Path(sys.argv[1]).resolve()
    out_root = pathlib.Path(sys.argv[2]).resolve()
    light_src = src_root / "Meniscus-Icons"
    dark_assets = src_root / "Meniscus-Icons-Dark-Assets"
    light_out = out_root / "Meniscus-Icons-Light"
    dark_out = out_root / "Meniscus-Icons-Dark"

    if not light_src.is_dir():
        sys.exit(f"Missing source icon theme: {light_src}")

    out_root.mkdir(parents=True, exist_ok=True)
    base_index = (light_src / "index.theme").read_text(encoding="utf-8")

    # 1. Build Meniscus-Icons-Light
    copy_tree_fast(light_src, light_out)
    # Remove any stray cache file if present
    cache = light_out / "icon-theme.cache"
    if cache.exists() or cache.is_symlink():
        cache.unlink()
    (light_out / "index.theme").write_text(
        build_index_theme(
            base_index,
            name="Meniscus-Icons-Light",
            comment="Liquid glass icon and cursor theme for Meniscus (Light), based on MacTahoe",
            inherits="Adwaita,hicolor",
        ),
        encoding="utf-8",
    )
    (light_out / "cursor.theme").write_text(
        "[Icon Theme]\nInherits=Meniscus-Icons-Light\n",
        encoding="utf-8",
    )

    # 2. Build Meniscus-Icons-Dark
    if dark_out.exists() or dark_out.is_symlink():
        shutil.rmtree(dark_out) if dark_out.is_dir() and not dark_out.is_symlink() else dark_out.unlink()
    dark_out.mkdir(parents=True, exist_ok=True)

    # Shared full-color top-level directories
    for d in SHARED_TOP_DIRS:
        os.symlink(f"../Meniscus-Icons-Light/{d}", dark_out / d)

    # Shared full-color subdirectories
    for cat, sub in SHARED_SUBDIRS:
        (dark_out / cat).mkdir(parents=True, exist_ok=True)
        os.symlink(f"../../Meniscus-Icons-Light/{cat}/{sub}", dark_out / cat / sub)

    # @2x symlinks
    for cat in AT2X_CATS:
        os.symlink(cat, dark_out / f"{cat}@2x")

    # places/scalable: dark overrides + relative symlinks for everything else
    dp_out = dark_out / "places" / "scalable"
    dp_out.mkdir(parents=True, exist_ok=True)
    lp_src = light_out / "places" / "scalable"
    override_set = set(DARK_PLACES_OVERRIDES)
    for name in DARK_PLACES_OVERRIDES:
        shutil.copy2(dark_assets / "places" / "scalable" / name, dp_out / name)
    with os.scandir(lp_src) as it:
        for entry in it:
            if entry.name in override_set:
                continue
            os.symlink(f"../../../Meniscus-Icons-Light/places/scalable/{entry.name}", dp_out / entry.name)

    # Dark cursors (static + scalable)
    copy_tree_fast(dark_assets / "cursors", dark_out / "cursors")
    copy_tree_fast(dark_assets / "cursors_scalable", dark_out / "cursors_scalable")

    # Recolor monochrome SVG directories in parallel
    jobs = [(light_out / d, dark_out / d, False) for d in RECOLOR_DIRS if (light_out / d).is_dir()]
    jobs += [(light_out / d, dark_out / d, True) for d in PANEL_RECOLOR_DIRS if (light_out / d).is_dir()]
    with ThreadPoolExecutor(max_workers=os.cpu_count() or 4) as pool:
        list(pool.map(recolor_dir, jobs))

    # Metadata & licensing
    for fname in ("COPYING", "AUTHORS", "LICENSE.md"):
        src_f = light_out / fname
        if src_f.exists():
            shutil.copy2(src_f, dark_out / fname)
    (dark_out / "index.theme").write_text(
        build_index_theme(
            base_index,
            name="Meniscus-Icons-Dark",
            comment="Liquid glass icon and cursor theme for Meniscus (Dark), based on MacTahoe",
            inherits="Meniscus-Icons-Light,Adwaita,hicolor",
        ),
        encoding="utf-8",
    )
    (dark_out / "cursor.theme").write_text(
        "[Icon Theme]\nInherits=Meniscus-Icons-Dark\n",
        encoding="utf-8",
    )
    print(f"Built Meniscus-Icons-Light and Meniscus-Icons-Dark in {out_root}")


if __name__ == "__main__":
    main()
