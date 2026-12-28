#!/usr/bin/env python3
"""Fetches MIT-licensed Apple/SF-style pure-fill SVGs from Iconify (f7, ph, bi),
refines them for GNOME Shell symbolic rendering (zero strokes, matched optical weight,
exact multi-level Apple battery & Wi-Fi states), and writes them offline into:
  - src/extension/icons/        (30 icons: Vitals, Keep Awake, Dynamic Island)
  - src/icons/Meniscus-Icons/   (128 icons: panel & Quick Settings overlay theme)
"""
import json
import re
import shutil
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

FG = "#2e3436"
UA = {"User-Agent": "Mozilla/5.0 MeniscusIconBuilder"}

F7_ICONS = [
    # Connectivity & Status
    "wifi", "wifi-slash", "wifi-exclamationmark",
    "battery-0", "battery-25", "battery-100", "bolt-fill",
    "speaker-3-fill", "speaker-2-fill", "speaker-1-fill", "speaker-slash-fill",
    "hifispeaker-fill", "headphones",
    "mic-fill", "mic-slash-fill",
    "sun-max-fill", "moon-fill", "airplane",
    "bell-fill", "bell-slash-fill",
    "checkmark-shield-fill", "speedometer", "flame-fill",
    "thermometer", "waveform-path-ecg", "arrow-up-arrow-down",
    # Actions & Media
    "circle-lefthalf-fill", "power", "lock-fill",
    "square-arrow-right", "arrow-clockwise",
    "gear-alt-fill", "camera-fill", "camera-viewfinder",
    "play-fill", "pause-fill", "stop-fill",
    "backward-end-fill", "forward-end-fill", "eject-fill",
    "repeat", "repeat-1", "shuffle",
    "chevron-down", "chevron-up", "chevron-left", "chevron-right",
    "pin-fill", "xmark", "folder-fill", "music-note-2",
    # Devices
    "keyboard", "gamecontroller-fill", "device-phone-portrait",
    "device-tablet-landscape", "desktopcomputer",
]

PH_ICONS = [
    "bluetooth-bold", "bluetooth-slash-bold", "bluetooth-connected-bold",
    "cpu-bold", "memory-bold", "graphics-card-bold", "fan-fill",
    "mouse-simple-fill", "hard-drive-fill", "coffee-fill", "leaf-fill",
]

BI_ICONS = [
    "earbuds", "ethernet", "usb-drive-fill", "display-fill",
]


def fetch_collection(prefix: str, names: list[str]) -> tuple[int, int, dict[str, str]]:
    url = f"https://api.iconify.design/{prefix}.json?icons={','.join(names)}"
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    default_w = data.get("width") or 16
    default_h = data.get("height") or 16
    out = {}
    for name in names:
        info = data.get("icons", {}).get(name)
        if not info:
            raise KeyError(f"Missing icon {prefix}:{name}")
        body = info["body"].replace("currentColor", FG)
        # Ensure pure-fill icons never contain stroke attributes
        if "stroke=" in body or "stroke-width=" in body:
            raise ValueError(f"Icon {prefix}:{name} contains stroke attributes: {body[:120]}")
        out[name] = body
    return default_w, default_h, out


def wrap_svg(w: int, h: int, body: str, transform: str = "") -> str:
    inner = f'<g transform="{transform}">{body}</g>' if transform else body
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 {w} {h}">{inner}</svg>\n'


def extract_d(body: str) -> str:
    match = re.search(r'd="([^"]+)"', body)
    if not match:
        raise ValueError(f"No path d= found in: {body[:120]}")
    return match.group(1)


def split_f7_wifi(body: str) -> tuple[str, str, str]:
    """Splits f7:wifi's 3 subpaths (outer arc, middle arc, bottom dot) with exact absolute M starts."""
    d = extract_d(body)
    parts = re.split(r"Z(?=[mM])", d)
    if len(parts) != 3:
        raise ValueError(f"Expected 3 subpaths in f7:wifi, got {len(parts)}")
    s1, s2, s3 = parts
    # Verify expected start offsets of f7:wifi and convert relative m -> absolute M
    s1 = s1 + "Z"
    s2 = re.sub(r"^m9\.375 9\.399", "M14.84 34.434", s2) + "Z"
    s3 = re.sub(r"^m13\.172 12\.304", "M28.012 46.738", s3)
    if not (s1.startswith("M") and s2.startswith("M") and s3.startswith("M")):
        raise ValueError(f"Failed converting f7:wifi relative starts: {s2[:30]} | {s3[:30]}")
    return s1, s2, s3


def make_wifi(arcs: tuple[str, str, str], bars: int = 3, weak: bool = False) -> str:
    s1, s2, s3 = arcs
    o1 = "" if bars >= 3 else ' fill-opacity="0.3"'
    o2 = "" if bars >= 2 else ' fill-opacity="0.3"'
    o3 = ' fill-opacity="0.68"' if weak else ("" if bars >= 1 else ' fill-opacity="0.3"')
    return wrap_svg(
        56, 56,
        f'<path fill="{FG}"{o1} d="{s1}"/>'
        f'<path fill="{FG}"{o2} d="{s2}"/>'
        f'<path fill="{FG}"{o3} d="{s3}"/>',
    )


def make_wifi_encrypted(wifi_body: str, lock_body: str) -> str:
    return wrap_svg(
        56, 56,
        f'<g fill-opacity="0.92">{wifi_body}</g>'
        f'<g transform="translate(33 32) scale(0.42)">{lock_body}</g>',
    )


def make_battery(shell_body: str, bolt_body: str, xmark_body: str, level: int = 80,
                 charging: bool = False, missing: bool = False, caution: bool = False) -> str:
    """Refined Apple horizontal battery built from f7:battery-0 + f7:bolt-fill."""
    max_w = 39.75
    if missing:
        return wrap_svg(
            56, 56,
            f'<g fill-opacity="0.36">{shell_body}</g>'
            f'<g transform="translate(13.5 16.5) scale(0.41)">{xmark_body}</g>',
        )
    if charging:
        bar = ""
        if level > 0:
            w = max(4.2, round(max_w * min(100, level) / 100, 2))
            bar = f'<rect x="5.28" y="19.28" width="{w}" height="17.46" rx="3.2" fill="{FG}" fill-opacity="0.28"/>'
        return wrap_svg(
            56, 56,
            f'<g fill-opacity="0.45">{shell_body}</g>'
            f'{bar}'
            f'<g transform="translate(7.79 10.64) scale(0.62)">{bolt_body}</g>',
        )
    if caution:
        return wrap_svg(
            56, 56,
            f'{shell_body}'
            f'<rect x="5.28" y="19.28" width="6.2" height="17.46" rx="3.0" fill="{FG}"/>'
            f'<rect x="22.8" y="21.0" width="4.8" height="9.2" rx="2.4" fill="{FG}"/>'
            f'<circle cx="25.2" cy="33.8" r="2.4" fill="{FG}"/>',
        )
    bar = ""
    if level > 0:
        w = max(4.2, round(max_w * min(100, level) / 100, 2))
        bar = f'<rect x="5.28" y="19.28" width="{w}" height="17.46" rx="3.2" fill="{FG}"/>'
    return wrap_svg(56, 56, f'{shell_body}{bar}')


def write_svg(path: Path, content: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def validate_svgs(*dirs: Path) -> int:
    total = 0
    for directory in dirs:
        for svg_path in sorted(directory.rglob("*.svg")):
            text = svg_path.read_text(encoding="utf-8")
            if "stroke=" in text or "stroke-width=" in text:
                raise ValueError(f"Unexpected stroke attribute in {svg_path}")
            ET.parse(svg_path)
            total += 1
    return total


def main():
    root = Path(__file__).resolve().parent.parent
    ext_dir = root / "src" / "extension" / "icons"
    theme_dir = root / "src" / "icons" / "Meniscus-Icons"

    print("Fetching Iconify collections (f7, ph, bi)...")
    f7_w, f7_h, f7 = fetch_collection("f7", F7_ICONS)
    ph_w, ph_h, ph = fetch_collection("ph", PH_ICONS)
    bi_w, bi_h, bi = fetch_collection("bi", BI_ICONS)

    # Helpers with matched optical padding across the 3 collections
    s_f7 = lambda name: wrap_svg(f7_w, f7_h, f7[name])
    s_ph = lambda name: wrap_svg(ph_w, ph_h, ph[name])
    s_bi = lambda name: wrap_svg(bi_w, bi_h, bi[name], transform="translate(0.5 0.5) scale(0.9375)")

    wifi_arcs = split_f7_wifi(f7["wifi"])
    bat_shell = f7["battery-0"]
    bolt = f7["bolt-fill"]
    xmark = f7["xmark"]

    # Clean extension icons directory
    ext_dir.mkdir(parents=True, exist_ok=True)
    ext_icons = {
        # Vitals & Keep Awake (11 existing names preserved)
        "processor-symbolic.svg": s_ph("cpu-bold"),
        "memory-symbolic.svg": s_ph("memory-bold"),
        "graphics-symbolic.svg": s_ph("graphics-card-bold"),
        "network-symbolic.svg": s_f7("arrow-up-arrow-down"),
        "storage-symbolic.svg": s_ph("hard-drive-fill"),
        "temperature-symbolic.svg": s_f7("thermometer"),
        "fan-symbolic.svg": s_ph("fan-fill"),
        "voltage-symbolic.svg": s_f7("bolt-fill"),
        "battery-symbolic.svg": make_battery(bat_shell, bolt, xmark, level=80),
        "system-symbolic.svg": s_f7("waveform-path-ecg"),
        "cup-symbolic.svg": s_ph("coffee-fill"),
        # Dynamic Island dedicated Apple-grade icons
        "island-tws-symbolic.svg": s_bi("earbuds"),
        "island-headphones-symbolic.svg": s_f7("headphones"),
        "island-speakers-symbolic.svg": s_f7("hifispeaker-fill"),
        "island-mouse-symbolic.svg": s_ph("mouse-simple-fill"),
        "island-keyboard-symbolic.svg": s_f7("keyboard"),
        "island-gaming-symbolic.svg": s_f7("gamecontroller-fill"),
        "island-phone-symbolic.svg": s_f7("device-phone-portrait"),
        "island-tablet-symbolic.svg": s_f7("device-tablet-landscape"),
        "island-bluetooth-symbolic.svg": s_ph("bluetooth-bold"),
        "island-bluetooth-off-symbolic.svg": s_ph("bluetooth-slash-bold"),
        "island-charger-symbolic.svg": s_f7("bolt-fill"),
        "island-battery-symbolic.svg": make_battery(bat_shell, bolt, xmark, level=85),
        "island-drive-symbolic.svg": s_bi("usb-drive-fill"),
        "island-display-symbolic.svg": s_bi("display-fill"),
        "island-dac-symbolic.svg": s_ph("hard-drive-fill"),
        "island-eject-symbolic.svg": s_f7("eject-fill"),
        "island-open-symbolic.svg": s_f7("folder-fill"),
        "island-mute-symbolic.svg": s_f7("speaker-slash-fill"),
        "island-unmute-symbolic.svg": s_f7("speaker-3-fill"),
    }
    for name, content in ext_icons.items():
        write_svg(ext_dir / name, content)

    # Rebuild Meniscus-Icons overlay theme cleanly
    if theme_dir.exists():
        shutil.rmtree(theme_dir)
    theme_dir.mkdir(parents=True, exist_ok=True)

    (theme_dir / "index.theme").write_text("""[Icon Theme]
Name=Meniscus-Icons
Comment=Apple/SF-style symbolic panel and Quick Settings icons for Meniscus
Inherits=Adwaita,hicolor
Directories=symbolic/status,symbolic/actions,symbolic/devices,symbolic/mimetypes

[symbolic/status]
Context=Status
Size=16
MinSize=8
MaxSize=512
Type=Scalable

[symbolic/actions]
Context=Actions
Size=16
MinSize=8
MaxSize=512
Type=Scalable

[symbolic/devices]
Context=Devices
Size=16
MinSize=8
MaxSize=512
Type=Scalable

[symbolic/mimetypes]
Context=MimeTypes
Size=16
MinSize=8
MaxSize=512
Type=Scalable
""", encoding="utf-8")

    (theme_dir / "LICENSE.md").write_text("""# Meniscus-Icons Third-Party Credits

These symbolic panel icons are derived and refined for GNOME Shell symbolic rendering from open-source MIT-licensed icon families:

- **Framework7 Icons** (MIT License) — https://github.com/framework7io/framework7-icons
- **Phosphor Icons** (MIT License) — https://github.com/phosphor-icons/core
- **Bootstrap Icons** (MIT License) — https://github.com/twbs/icons

Refined locally by `tools/fetch-icons.py` (pure-fill normalization, multi-level Apple battery/Wi-Fi states, and optical weight alignment).
""", encoding="utf-8")

    status = {}
    for lvl in range(0, 101, 10):
        status[f"battery-level-{lvl}-symbolic.svg"] = make_battery(bat_shell, bolt, xmark, level=lvl)
        status[f"battery-level-{lvl}-plugged-in-symbolic.svg"] = make_battery(bat_shell, bolt, xmark, level=lvl, charging=True)
        if lvl < 100:
            status[f"battery-level-{lvl}-charging-symbolic.svg"] = make_battery(bat_shell, bolt, xmark, level=lvl, charging=True)
    status.update({
        "battery-level-100-charged-symbolic.svg": make_battery(bat_shell, bolt, xmark, level=100, charging=True),
        "battery-caution-symbolic.svg": make_battery(bat_shell, bolt, xmark, caution=True),
        "battery-low-symbolic.svg": make_battery(bat_shell, bolt, xmark, level=20),
        "battery-good-symbolic.svg": make_battery(bat_shell, bolt, xmark, level=80),
        "battery-full-charged-symbolic.svg": make_battery(bat_shell, bolt, xmark, level=100, charging=True),
        "battery-missing-symbolic.svg": make_battery(bat_shell, bolt, xmark, missing=True),
        "battery-action-symbolic.svg": make_battery(bat_shell, bolt, xmark, caution=True),
        "ac-adapter-symbolic.svg": s_f7("bolt-fill"),
        # Wi-Fi (refined exact f7 concentric Bezier arcs)
        "network-wireless-signal-excellent-symbolic.svg": make_wifi(wifi_arcs, bars=3),
        "network-wireless-signal-good-symbolic.svg": make_wifi(wifi_arcs, bars=2),
        "network-wireless-signal-ok-symbolic.svg": make_wifi(wifi_arcs, bars=1),
        "network-wireless-signal-weak-symbolic.svg": make_wifi(wifi_arcs, bars=0, weak=True),
        "network-wireless-signal-none-symbolic.svg": make_wifi(wifi_arcs, bars=0),
        "network-wireless-connected-symbolic.svg": make_wifi(wifi_arcs, bars=3),
        "network-wireless-offline-symbolic.svg": s_f7("wifi-slash"),
        "network-wireless-disabled-symbolic.svg": s_f7("wifi-slash"),
        "network-wireless-hardware-disabled-symbolic.svg": s_f7("wifi-slash"),
        "network-wireless-acquiring-symbolic.svg": make_wifi(wifi_arcs, bars=1),
        "network-wireless-no-route-symbolic.svg": s_f7("wifi-exclamationmark"),
        "network-wireless-hotspot-symbolic.svg": make_wifi(wifi_arcs, bars=3),
        "network-wireless-encrypted-symbolic.svg": make_wifi_encrypted(f7["wifi"], f7["lock-fill"]),
        # Wired & VPN
        "network-wired-symbolic.svg": s_bi("ethernet"),
        "network-wired-disconnected-symbolic.svg": wrap_svg(16, 16, f'<g fill-opacity="0.38">{bi["ethernet"]}</g>', transform="translate(0.5 0.5) scale(0.9375)"),
        "network-wired-acquiring-symbolic.svg": s_bi("ethernet"),
        "network-wired-no-route-symbolic.svg": s_bi("ethernet"),
        "network-vpn-symbolic.svg": s_f7("checkmark-shield-fill"),
        "network-vpn-acquiring-symbolic.svg": wrap_svg(f7_w, f7_h, f'<g fill-opacity="0.45">{f7["checkmark-shield-fill"]}</g>'),
        # Bluetooth
        "bluetooth-active-symbolic.svg": s_ph("bluetooth-bold"),
        "bluetooth-disabled-symbolic.svg": s_ph("bluetooth-slash-bold"),
        "bluetooth-disconnected-symbolic.svg": wrap_svg(ph_w, ph_h, f'<g fill-opacity="0.42">{ph["bluetooth-bold"]}</g>'),
        "bluetooth-hardware-disabled-symbolic.svg": s_ph("bluetooth-slash-bold"),
        "bluetooth-acquiring-symbolic.svg": s_ph("bluetooth-connected-bold"),
        # Audio Volume
        "audio-volume-high-symbolic.svg": s_f7("speaker-3-fill"),
        "audio-volume-medium-symbolic.svg": s_f7("speaker-2-fill"),
        "audio-volume-low-symbolic.svg": s_f7("speaker-1-fill"),
        "audio-volume-muted-symbolic.svg": s_f7("speaker-slash-fill"),
        "audio-volume-overamplified-symbolic.svg": s_f7("speaker-3-fill"),
        # Microphone
        "microphone-sensitivity-high-symbolic.svg": s_f7("mic-fill"),
        "microphone-sensitivity-medium-symbolic.svg": s_f7("mic-fill"),
        "microphone-sensitivity-low-symbolic.svg": s_f7("mic-fill"),
        "microphone-sensitivity-muted-symbolic.svg": s_f7("mic-slash-fill"),
        "microphone-disabled-symbolic.svg": s_f7("mic-slash-fill"),
        # Quick Settings toggles
        "display-brightness-symbolic.svg": s_f7("sun-max-fill"),
        "night-light-symbolic.svg": s_f7("moon-fill"),
        "night-light-disabled-symbolic.svg": wrap_svg(f7_w, f7_h, f'<g fill-opacity="0.38">{f7["moon-fill"]}</g>'),
        "airplane-mode-symbolic.svg": s_f7("airplane"),
        "airplane-mode-disabled-symbolic.svg": wrap_svg(f7_w, f7_h, f'<g fill-opacity="0.38">{f7["airplane"]}</g>'),
        "power-profile-balanced-symbolic.svg": s_f7("speedometer"),
        "power-profile-performance-symbolic.svg": s_f7("flame-fill"),
        "power-profile-power-saver-symbolic.svg": s_ph("leaf-fill"),
        "notifications-disabled-symbolic.svg": s_f7("bell-slash-fill"),
        "preferences-system-notifications-symbolic.svg": s_f7("bell-fill"),
    })

    actions = {
        "dark-mode-symbolic.svg": s_f7("circle-lefthalf-fill"),
        "system-shutdown-symbolic.svg": s_f7("power"),
        "system-lock-screen-symbolic.svg": s_f7("lock-fill"),
        "system-log-out-symbolic.svg": s_f7("square-arrow-right"),
        "system-reboot-symbolic.svg": s_f7("arrow-clockwise"),
        "system-suspend-symbolic.svg": s_f7("moon-fill"),
        "preferences-system-symbolic.svg": s_f7("gear-alt-fill"),
        "org.gnome.Settings-symbolic.svg": s_f7("gear-alt-fill"),
        "camera-photo-symbolic.svg": s_f7("camera-fill"),
        "applets-screenshooter-symbolic.svg": s_f7("camera-viewfinder"),
        "screenshot-ui-area-symbolic.svg": s_f7("camera-viewfinder"),
        "media-playback-start-symbolic.svg": s_f7("play-fill"),
        "media-playback-pause-symbolic.svg": s_f7("pause-fill"),
        "media-playback-stop-symbolic.svg": s_f7("stop-fill"),
        "media-skip-backward-symbolic.svg": s_f7("backward-end-fill"),
        "media-skip-forward-symbolic.svg": s_f7("forward-end-fill"),
        "media-eject-symbolic.svg": s_f7("eject-fill"),
        "media-playlist-repeat-symbolic.svg": s_f7("repeat"),
        "media-playlist-repeat-song-symbolic.svg": s_f7("repeat-1"),
        "media-playlist-shuffle-symbolic.svg": s_f7("shuffle"),
        "pan-down-symbolic.svg": s_f7("chevron-down"),
        "pan-up-symbolic.svg": s_f7("chevron-up"),
        "pan-start-symbolic.svg": s_f7("chevron-left"),
        "pan-end-symbolic.svg": s_f7("chevron-right"),
        "go-next-symbolic.svg": s_f7("chevron-right"),
        "go-previous-symbolic.svg": s_f7("chevron-left"),
        "view-pin-symbolic.svg": s_f7("pin-fill"),
        "window-close-symbolic.svg": s_f7("xmark"),
        "folder-open-symbolic.svg": s_f7("folder-fill"),
    }

    devices = {
        "audio-headset-symbolic.svg": s_bi("earbuds"),
        "audio-headphones-symbolic.svg": s_f7("headphones"),
        "audio-speakers-symbolic.svg": s_f7("hifispeaker-fill"),
        "audio-card-symbolic.svg": s_ph("hard-drive-fill"),
        "input-mouse-symbolic.svg": s_ph("mouse-simple-fill"),
        "input-keyboard-symbolic.svg": s_f7("keyboard"),
        "input-gaming-symbolic.svg": s_f7("gamecontroller-fill"),
        "input-tablet-symbolic.svg": s_f7("device-tablet-landscape"),
        "input-touchpad-symbolic.svg": s_f7("device-tablet-landscape"),
        "drive-removable-media-symbolic.svg": s_bi("usb-drive-fill"),
        "drive-harddisk-symbolic.svg": s_ph("hard-drive-fill"),
        "phone-symbolic.svg": s_f7("device-phone-portrait"),
        "computer-symbolic.svg": s_f7("desktopcomputer"),
        "video-display-symbolic.svg": s_bi("display-fill"),
    }

    mimetypes = {
        "audio-x-generic-symbolic.svg": s_f7("music-note-2"),
    }

    theme_count = 0
    for folder, mapping in (
        ("symbolic/status", status),
        ("symbolic/actions", actions),
        ("symbolic/devices", devices),
        ("symbolic/mimetypes", mimetypes),
    ):
        for name, content in mapping.items():
            write_svg(theme_dir / folder / name, content)
            theme_count += 1

    valid = validate_svgs(ext_dir, theme_dir)
    print(f"Done: {len(ext_icons)} extension icons + {theme_count} Meniscus-Icons SVGs ({valid} validated, zero strokes).")


if __name__ == "__main__":
    main()
