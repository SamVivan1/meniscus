#!/usr/bin/env python3
"""Turns the installed theme on, and puts the settings from before back.

Usage: settings.py on dark|light [--keep-others]
       settings.py off
"""
import ast
import os
import shutil
import subprocess
import sys

DATA = os.environ.get('XDG_DATA_HOME') or os.path.expanduser('~/.local/share')
SAVED = f'{DATA}/samvivan-glass-trial'
OURS = 'glass-surfaces@samvivan'
THEMES = 'user-theme@gnome-shell-extensions.gcampax.github.com'
# Other docks and blurs would show up twice.
OTHERS = ['ubuntu-dock@ubuntu.com', 'dash-to-dock@micxgx.gmail.com', 'dash2dock-lite@icedman.github.com', 'blur-my-shell@aunetx']

GTK = '/org/gnome/desktop/interface/gtk-theme'
SCHEME = '/org/gnome/desktop/interface/color-scheme'
SHELL = '/org/gnome/shell/extensions/user-theme/name'
ENABLED = '/org/gnome/shell/enabled-extensions'
DISABLED = '/org/gnome/shell/disabled-extensions'
OFF = '/org/gnome/shell/disable-user-extensions'


def run(*command):
    return subprocess.run(command, check=True, capture_output=True, text=True).stdout.strip()


def restore(key, value):
    run('dconf', 'write', key, value) if value else run('dconf', 'reset', key)


def extensions(key):
    """The list in use, which may be the default that dconf does not know."""
    return parse(run('gsettings', 'get', 'org.gnome.shell', key.rsplit('/', 1)[1]))


def parse(value):
    return ast.literal_eval(value.removeprefix('@as ') or '[]')


def has_themes():
    return any(os.path.isdir(f'{data}/gnome-shell/extensions/{THEMES}') for data in (DATA, '/usr/share'))


def turn_on(variant, keep_others):
    # Only the first time, so that installing twice does not save our own settings.
    if not os.path.exists(SAVED):
        lines = [f'{key}\t{run("dconf", "read", key)}' for key in (GTK, SCHEME, SHELL, ENABLED, DISABLED, OFF)]
        bundled = os.path.join(os.path.dirname(os.path.realpath(__file__)), THEMES)

        if not has_themes() and os.path.isdir(bundled):
            shutil.copytree(bundled, f'{DATA}/gnome-shell/extensions/{THEMES}')
            lines.append(THEMES)

        os.makedirs(DATA, exist_ok=True)
        with open(f'{SAVED}.new', 'w') as file:
            file.write('\n'.join(lines) + '\n')
        os.rename(f'{SAVED}.new', SAVED)

    if not has_themes():
        print('The User Themes extension is missing, so the Shell itself keeps its look.', file=sys.stderr)

    others = [] if keep_others else OTHERS
    enabled = [name for name in extensions(ENABLED) if name not in [OURS, THEMES, *others]] + [THEMES, OURS]
    disabled = [name for name in extensions(DISABLED) if name not in [OURS, THEMES, *others]] + others

    restore(ENABLED, str(enabled))
    restore(DISABLED, str(disabled) if disabled else '@as []')
    restore(OFF, 'false')
    restore(SCHEME, "'prefer-dark'" if variant == 'dark' else "'default'")
    restore(GTK, f"'SamvivanGlass-{variant.title()}'")
    restore(SHELL, f"'SamvivanGlass-{variant.title()}'")


def turn_off():
    saved = {}

    if os.path.exists(SAVED):
        with open(SAVED) as file:
            saved = dict(line.rstrip('\n').partition('\t')[::2] for line in file)

    # Whatever was changed since is not ours to undo.
    themed = 'SamvivanGlass' in run('dconf', 'read', GTK)

    if themed:
        restore(GTK, saved.get(GTK))
    if 'SamvivanGlass' in run('dconf', 'read', SHELL):
        restore(SHELL, saved.get(SHELL))
    # Last, because the extension answers by switching those of our themes that are still on.
    if themed and SCHEME in saved:
        restore(SCHEME, saved[SCHEME])

    was_enabled, was_disabled = (parse(saved.get(key, '')) for key in (ENABLED, DISABLED))
    gone = [OURS] + ([THEMES] if saved and THEMES not in was_enabled else [])
    enabled = [name for name in extensions(ENABLED) if name not in gone]
    # uninstall.sh leaves an entry there.
    disabled = [name for name in extensions(DISABLED) if name != OURS]

    if saved:
        # Those that are still off because of us.
        ours = [name for name in OTHERS if name in disabled and name not in was_disabled]
        disabled = [name for name in disabled if name not in ours]
        enabled += [name for name in OTHERS if name in was_enabled and name not in enabled and name not in disabled]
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
        elif args[:1] == ['on'] and args[1:2] in (['dark'], ['light']) and args[2:] in ([], ['--keep-others']):
            turn_on(args[1], len(args) == 3)
        else:
            sys.exit(__doc__.strip())
    except subprocess.CalledProcessError as error:
        sys.exit(f'{" ".join(error.cmd)}: {error.stderr.strip()}')
