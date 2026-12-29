#!/usr/bin/env python3
"""Turns the installed theme on, and puts the settings from before back.

Usage: settings.py on dark|light [--parts LIST] [--keep-others] [--font]
       settings.py off

--parts takes glass, essentials, everything, or a list of dock, media, island, tray, vitals, logo, awake, mixer, focus, bartender and spotlight, such as dock,media.
Without it everything stays as it is in the settings of the extension.
--keep-others leaves extensions on that do the same as the chosen parts, such as another dock.
--font makes SF Pro Display the font of the system, if it is installed. The wizard always asks for it.
"""
import ast
import os
import re
import shutil
import subprocess
import sys

DATA = os.environ.get('XDG_DATA_HOME') or os.path.expanduser('~/.local/share')
# The project was called samvivan-glass up to 0.14. What people cannot see keeps that name, so that updates find it.
SAVED = f'{DATA}/samvivan-glass-trial'
OURS = 'glass-surfaces@samvivan'
THEMES = 'user-theme@gnome-shell-extensions.gcampax.github.com'
GLASS = '/org/gnome/shell/extensions/glass-surfaces/'

# What people can pick, and whether it is on when they never did.
PARTS = {
    'dock': True, 'media': False, 'island': False, 'tray': False, 'vitals': False, 'logo': False,
    'awake': False, 'mixer': False, 'focus': False, 'bartender': False, 'spotlight': False,
    'screenshot': False, 'tiling': False,
}
PRESETS = {'glass': [], 'essentials': ['dock', 'media', 'tray'], 'everything': [*PARTS]}
# Whatever does the same would show up twice. The glass itself replaces the blur.
REPLACES = {
    'glass': {'blur-my-shell@aunetx': 'Blur my Shell'},
    'dock': {'ubuntu-dock@ubuntu.com': 'Ubuntu Dock', 'dash-to-dock@micxgx.gmail.com': 'Dash to Dock',
             'dash2dock-lite@icedman.github.com': 'Dash2Dock'},
    'media': {'media-controller@naimur': 'Media Controller', 'mediacontrols@cliffniff.github.com': 'Media Controls'},
    # Only one of them can hold the icons.
    'tray': {'status-tray@keithvassallo.com': 'Status Tray', 'appindicatorsupport@rgcjonas.gmail.com': 'AppIndicator',
             'ubuntu-appindicators@ubuntu.com': 'Ubuntu AppIndicators'},
    'vitals': {'Vitals@CoreCoding.com': 'Vitals'},
    'logo': {'logomenu@aryan_k': 'Logo Menu'},
    'tiling': {'tiling-assistant@ubuntu.com': 'Ubuntu Tiling Assistant',
               'tilingshell@ferrarodomenico.com': 'Tiling Shell'},
}
# What Vitals calls the sensors that every computer has. Those of its chips have other names here.
SENSORS = {
    '_processor_usage_': 'processor/usage', '_processor_frequency_': 'processor/frequency', '_gpu#1_usage_': 'graphics/usage',
    '_memory_usage_': 'memory/usage', '_memory_allocated_': 'memory/used', '_memory_available_': 'memory/available',
    '__network-rx_max__': 'network/download', '__network-tx_max__': 'network/upload', '_storage_free_': 'storage/free',
    '_battery_percentage_': 'battery/level', '_battery_power_rate_': 'battery/power', '_system_load_1m_': 'system/load-1',
    '_system_uptime_': 'system/uptime',
}
OTHERS = [name for names in REPLACES.values() for name in names]

GTK = '/org/gnome/desktop/interface/gtk-theme'
ICONS = '/org/gnome/desktop/interface/icon-theme'
ICON_THEME = 'Meniscus-Icons'
SCHEME = '/org/gnome/desktop/interface/color-scheme'
SHELL = '/org/gnome/shell/extensions/user-theme/name'
ENABLED = '/org/gnome/shell/enabled-extensions'
DISABLED = '/org/gnome/shell/disabled-extensions'
OFF = '/org/gnome/shell/disable-user-extensions'
REPLACED = 'replaced'

FONT = 'SF Pro Display'
FONTS = ['/org/gnome/desktop/interface/font-name', '/org/gnome/desktop/interface/document-font-name',
         '/org/gnome/desktop/wm/preferences/titlebar-font']


def run(*command):
    return subprocess.run(command, check=True, capture_output=True, text=True).stdout.strip()


def restore(key, value):
    run('dconf', 'write', key, value) if value else run('dconf', 'reset', key)


def extensions(key):
    """The list in use, which may be the default that dconf does not know."""
    return parse(run('gsettings', 'get', 'org.gnome.shell', key.rsplit('/', 1)[1]))


def parse(value):
    return ast.literal_eval(value.removeprefix('@as ') or '[]')


def is_ours(theme):
    """Also by the name that the themes had up to 0.14."""
    return 'Meniscus-' in theme or 'SamvivanGlass-' in theme


def has_themes():
    return any(os.path.isdir(f'{data}/gnome-shell/extensions/{THEMES}') for data in (DATA, '/usr/share'))


def has_font():
    families = subprocess.run(['fc-list', ':', 'family'], capture_output=True, text=True).stdout
    return any(FONT in line.split(',') for line in families.splitlines())


def key_of(part):
    return f'{GLASS}show-{part}'


def chosen():
    """The parts that are on now."""
    return [part for part, default in PARTS.items() if (run('dconf', 'read', key_of(part)) or str(default).lower()) == 'true']


def replaced(parts):
    """The extensions that do the same as these parts, with the names that people know."""
    return {name: title for part in ('glass', *parts) for name, title in REPLACES.get(part, {}).items()}


def remember(key, value):
    """Adds what was there before to what comes back later, unless something is saved for it already."""
    with open(SAVED) as file:
        if any(line.partition('\t')[0] == key for line in file):
            return
    with open(SAVED, 'a') as file:
        file.write(f'{key}\t{value}\n')


def change(key, value):
    before = run('dconf', 'read', key)

    if before != value:
        remember(key, before)
        run('dconf', 'write', key, value)


def take_over(parts):
    """Copies what was picked in the extensions that the new parts replace."""
    old = '/org/gnome/shell/extensions/'

    if 'logo' in parts and run('dconf', 'read', f'{old}Logo-menu/use-custom-icon') == 'true':
        path = run('dconf', 'read', f'{old}Logo-menu/custom-icon-path')

        if path and os.path.isfile(ast.literal_eval(path)):
            change(f'{GLASS}logo-icon', "'file'")
            change(f'{GLASS}logo-file', path)
    if 'vitals' in parts:
        pinned = [SENSORS[name] for name in parse(run('dconf', 'read', f'{old}vitals/hot-sensors')) if name in SENSORS]

        if pinned:
            change(f'{GLASS}vitals-pinned', str(pinned))
        if run('dconf', 'read', f'{old}vitals/unit') == '1':
            change(f'{GLASS}vitals-temperature', "'fahrenheit'")
    if 'tray' in parts:
        order = parse(run('dconf', 'read', f'{old}status-tray/app-order'))
        # It showed this many next to its arrow.
        shown = int(run('dconf', 'read', f'{old}status-tray/overflow-inline-count') or 0)

        if order:
            change(f'{GLASS}tray-order', str(order))
        if order[:shown]:
            change(f'{GLASS}tray-pinned', str(order[:shown]))
    # Only for who said yes to it there: it is off here by default.
    if 'media' in parts and run('dconf', 'read', f'{old}media-controller/lyrics-online-lookup') == 'true':
        change(f'{GLASS}lyrics-online', 'true')


def set_font():
    with open(SAVED) as file:
        saved = [line.partition('\t')[0] for line in file]

    for key in FONTS:
        folder, _, name = key[1:].rpartition('/')
        font = run('gsettings', 'get', folder.replace('/', '.'), name)
        # Set last time, and whatever was picked since stays. Or picked by hand before, and then it stays when the theme goes.
        if key in saved or FONT in font:
            continue
        with open(SAVED, 'a') as file:
            file.write(f'{key}\t{run("dconf", "read", key)}\n')
        size = re.search(r"([\d.]+)'$", font)
        restore(key, f"'{FONT}{' Bold' if ' Bold' in font else ''} {size[1] if size else 11}'")


def is_our_icons(theme):
    return ICON_THEME in (theme or '')


def sync_icon_theme():
    """Points Meniscus-Icons at the user's saved app icon theme so app icons stay untouched."""
    index = f'{DATA}/icons/{ICON_THEME}/index.theme'

    if not os.path.isfile(index):
        return False

    saved_icons = ''
    if os.path.exists(SAVED):
        with open(SAVED) as file:
            saved_icons = dict(line.rstrip('\n').partition('\t')[::2] for line in file).get(ICONS, '')

    current = saved_icons or run('dconf', 'read', ICONS)
    base = current.strip("'") if current and not is_our_icons(current) else ''
    inherits = []
    for name in (base, 'Adwaita', 'hicolor'):
        if name and name != ICON_THEME and name not in inherits:
            inherits.append(name)

    with open(index) as file:
        text = file.read()
    updated = re.sub(r'^Inherits=.*$', f'Inherits={",".join(inherits)}', text, count=1, flags=re.MULTILINE)
    if updated != text:
        with open(index, 'w') as file:
            file.write(updated)
    cache = f'{DATA}/icons/{ICON_THEME}/icon-theme.cache'
    if os.path.exists(cache):
        os.remove(cache)
    return True


def turn_on(variant, parts, keep_others, font):
    if not os.path.exists(f'{DATA}/samvivan-glass/apps.sh'):
        sys.exit('The theme is not installed yet. Run ./install.sh first.')

    # Only the first time, so that installing twice does not save our own settings.
    if not os.path.exists(SAVED):
        before = {key: run('dconf', 'read', key) for key in (GTK, ICONS, SCHEME, SHELL, ENABLED, DISABLED, OFF)}
        # Turned on by hand, as version 0.11 said to: ours is nothing to come back to.
        lines = [
            f'{key}\t{"" if (key in (GTK, SHELL) and is_ours(value)) or (key == ICONS and is_our_icons(value)) else value}'
            for key, value in before.items()
        ]
        bundled = os.path.join(os.path.dirname(os.path.realpath(__file__)), THEMES)

        if not has_themes() and os.path.isdir(bundled):
            shutil.copytree(bundled, f'{DATA}/gnome-shell/extensions/{THEMES}')
            lines.append(THEMES)

        os.makedirs(DATA, exist_ok=True)
        with open(f'{SAVED}.new', 'w') as file:
            file.write('\n'.join(lines) + '\n')
        os.rename(f'{SAVED}.new', SAVED)

    run(f'{DATA}/samvivan-glass/apps.sh', 'on')

    if not has_themes():
        print('The User Themes extension is missing, so the Shell itself keeps its look.', file=sys.stderr)

    before = chosen()
    parts = before if parts is None else parts
    was_on = extensions(ENABLED)
    others = [] if keep_others else list(replaced(parts))

    # Installed after the settings were saved, so nothing would bring them back.
    late = [name for name in others if name in was_on]
    if late:
        with open(SAVED) as file:
            lines = [line for line in file if not line.startswith(REPLACED + '\t')]
            file.seek(0)
            late = sorted({*late, *parse(dict(line.rstrip('\n').partition('\t')[::2] for line in file).get(REPLACED, ''))})
        with open(f'{SAVED}.new', 'w') as file:
            file.write(''.join(lines) + f'{REPLACED}\t{late}\n')
        os.rename(f'{SAVED}.new', SAVED)

    # Before they are on, and only the first time.
    take_over([part for part in parts if part not in before and any(name in was_on for name in REPLACES.get(part, {}))])
    for part, default in PARTS.items():
        if (part in parts) != (part in before):
            change(key_of(part), str(part in parts).lower())

    enabled = [name for name in extensions(ENABLED) if name not in [OURS, THEMES, *others]] + [THEMES, OURS]
    disabled = [name for name in extensions(DISABLED) if name not in [OURS, THEMES, *others]] + others

    restore(ENABLED, str(enabled))
    restore(DISABLED, str(disabled) if disabled else '@as []')
    restore(OFF, 'false')
    restore(SCHEME, "'prefer-dark'" if variant == 'dark' else "'default'")
    restore(GTK, f"'Meniscus-{variant.title()}'")
    restore(SHELL, f"'Meniscus-{variant.title()}'")
    if sync_icon_theme():
        restore(ICONS, f"'{ICON_THEME}'")

    if font and has_font():
        set_font()
    elif font:
        print(f'{FONT} is not installed, so the font stays as it is.', file=sys.stderr)


def turn_off():
    saved = {}

    if os.path.exists(SAVED):
        with open(SAVED) as file:
            saved = dict(line.rstrip('\n').partition('\t')[::2] for line in file)

    # Whatever was changed since is not ours to undo.
    themed = is_ours(run('dconf', 'read', GTK))

    if themed:
        restore(GTK, saved.get(GTK))
    if is_ours(run('dconf', 'read', SHELL)):
        restore(SHELL, saved.get(SHELL))
    if is_our_icons(run('dconf', 'read', ICONS)):
        restore(ICONS, saved.get(ICONS))
    for key in FONTS:
        if key in saved and FONT in run('dconf', 'read', key):
            restore(key, saved[key])
    # Last, because the extension answers by switching those of our themes that are still on.
    if themed and SCHEME in saved:
        restore(SCHEME, saved[SCHEME])

    for key in saved:
        if key.startswith(GLASS):
            restore(key, saved[key])

    was_enabled, was_disabled = (parse(saved.get(key, '')) for key in (ENABLED, DISABLED))
    back = was_enabled + [name for name in parse(saved.get(REPLACED, '')) if name not in was_enabled]
    gone = [OURS] + ([THEMES] if saved and THEMES not in was_enabled else [])
    enabled = [name for name in extensions(ENABLED) if name not in gone]
    # uninstall.sh leaves an entry there.
    disabled = [name for name in extensions(DISABLED) if name != OURS]

    if saved:
        # Those that are still off because of us.
        ours = [name for name in OTHERS if name in disabled and name not in was_disabled]
        disabled = [name for name in disabled if name not in ours]
        enabled += [name for name in OTHERS if name in back and name not in enabled and name not in disabled]
        disabled += [name for name in was_disabled if name in (OURS, THEMES) and name not in disabled]
        restore(OFF, saved.get(OFF))

    for key, now, before in ((ENABLED, enabled, was_enabled), (DISABLED, disabled, was_disabled)):
        if saved and sorted(now) == sorted(before):
            restore(key, saved[key])
        elif now != extensions(key):
            # Nothing disabled is the default. No enabled extensions is not, on Ubuntu.
            restore(key, str(now) if now else None if key == DISABLED else '@as []')

    if THEMES in saved:
        shutil.rmtree(f'{DATA}/gnome-shell/extensions/{THEMES}', ignore_errors=True)
    if saved:
        os.remove(SAVED)


if __name__ == '__main__':
    args = sys.argv[1:]

    try:
        if args == ['off']:
            turn_off()
        elif args[:1] == ['on'] and args[1:2] in (['dark'], ['light']):
            parts, rest = None, args[2:]
            if '--parts' in rest:
                at = rest.index('--parts')
                named = rest[at + 1] if at + 1 < len(rest) else ''
                parts = PRESETS.get(named, named.split(','))
                del rest[at:at + 2]
            if not {*rest} <= {'--keep-others', '--font'} or not {*(parts or [])} <= {*PARTS}:
                sys.exit(__doc__.strip())
            turn_on(args[1], parts, '--keep-others' in rest, '--font' in rest)
        else:
            sys.exit(__doc__.strip())
    except subprocess.CalledProcessError as error:
        sys.exit(f'{" ".join(error.cmd)}: {error.stderr.strip()}')
