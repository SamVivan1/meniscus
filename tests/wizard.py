#!/usr/bin/env python3
"""Installs and removes with the wizard in a throwaway home, by pressing its keys in a terminal of its own."""
import fcntl
import os
import pty
import select
import shutil
import struct
import subprocess
import sys
import tempfile
import termios
import time

ROOT = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
THEMES = 'user-theme@gnome-shell-extensions.gcampax.github.com'
UP, DOWN, ENTER = '\x1b[A', '\x1b[B', '\r'


def drive(keys):
    """Presses the keys, then q until it lets go: it must not stop halfway."""
    pid, screen = pty.fork()
    if not pid:
        os.execv(f'{os.environ["HOME"]}/theme/install.sh', ['install.sh'])
    fcntl.ioctl(screen, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 100, 0, 0))
    shown, end, turn = b'', time.monotonic() + 90, 0
    keys = list(keys)
    try:
        while time.monotonic() < end:
            turn = time.monotonic() + 0.4
            while (left := turn - time.monotonic()) > 0:
                if select.select([screen], [], [], left)[0]:
                    shown += os.read(screen, 65536)
            os.write(screen, (keys.pop(0) if keys else 'q').encode())
    except OSError:
        pass  # It closed its terminal.
    else:
        os.kill(pid, 9)
        sys.exit('The wizard did not end')
    code = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1])
    assert code == 0, f'{code}: {shown[-600:]!r}'
    assert b'\x1b[?1049l' in shown[-300:], 'The terminal was not put back'
    assert b'Done.' in shown[-300:], shown[-300:]


def read(*command):
    return subprocess.run(command, check=True, capture_output=True, text=True).stdout.strip()


def shell(version):
    """Puts another GNOME Shell first in the PATH, or takes it away again."""
    path = f'{os.environ["HOME"]}/bin/gnome-shell'
    if version:
        with open(path, 'w') as file:
            file.write(f'#!/bin/sh\necho "{version}"\n')
        os.chmod(path, 0o755)
    else:
        os.remove(path)


def check_page():
    sys.path.insert(0, f'{os.environ["HOME"]}/theme/tools')
    import wizard

    page = wizard.Wizard(wizard.System())
    page.open('check')
    _, summary, rows, buttons = page.describe()
    return summary, rows[0][1], rows[0][3], [title for title, _ in buttons]


def says_font():
    """Whether the last page before installing promises the font."""
    sys.path.insert(0, f'{os.environ["HOME"]}/theme/tools')
    import wizard

    page = wizard.Wizard(wizard.System())
    page.open('check')
    page.open('review')
    return any('sets the font' in row[3] for row in page.describe()[2])


def check_wizard_parts():
    """Every key in settings.PARTS must appear cleanly in both _parts() and _review()."""
    sys.path.insert(0, f'{os.environ["HOME"]}/theme/tools')
    import settings
    import wizard

    page = wizard.Wizard(wizard.System())
    page.open('check')
    page.amount = 'everything'
    page.open('review')
    review_text = page.describe()[2][1][3]
    assert f'All {len(settings.PARTS)} modules' in review_text, f'Unexpected review summary: {review_text!r}'

    page.amount = 'pick'
    page.open('parts')
    switch_keys = {row[1] for row in page.describe()[2] if row[0] == 'switch'}
    assert switch_keys == set(settings.PARTS), f'Mismatch: {switch_keys} != {set(settings.PARTS)}'

    # Verify rendering all 14 switches inside both 80x26 and min card size 78x24 throws no errors.
    for size in ((80, 26), (78, 24)):
        canvas = wizard.Canvas(*size)
        page.draw(canvas)
        assert canvas.grid and any(ch.strip() for ch, *_ in canvas.grid)

    # Verify optional GDM and Plymouth toggles wire into install_steps() / remove_steps() cleanly.
    sys_obj = wizard.System()
    sys_obj.gdm_available = True
    sys_obj.plymouth_available = True
    sys_obj.gdm = False
    sys_obj.plymouth = False
    sys_obj.snaps = False
    sys_obj.snap = False
    p = wizard.Wizard(sys_obj)
    p.open('options')
    opt_keys = {row[1] for row in p.describe()[2] if row[0] == 'switch'}
    assert {'activate', 'gdm', 'plymouth'}.issubset(opt_keys), f'Missing optional toggles: {opt_keys}'
    _, root_steps = p.install_steps()
    assert not root_steps, 'Optional GDM/Plymouth must be opt-in on fresh install'
    p.flip('gdm')
    p.flip('plymouth')
    _, root_steps = p.install_steps()
    assert [s[1] for s in root_steps] == [['./gdm.sh', 'install'], ['./plymouth.sh', 'install']], root_steps
    sys_obj.gdm = True
    sys_obj.plymouth = True
    p_rm = wizard.Wizard(sys_obj)
    _, rm_root = p_rm.remove_steps()
    assert [s[1] for s in rm_root] == [['./gdm.sh', 'remove'], ['./plymouth.sh', 'remove']], rm_root


def fonts():
    return [read('gsettings', 'get', *key.split()) for key in (
        'org.gnome.desktop.interface font-name', 'org.gnome.desktop.interface document-font-name',
        'org.gnome.desktop.wm.preferences titlebar-font')]


def parts():
    """The ones that are off."""
    return sorted(part for part in ('awake', 'dock', 'logo', 'media', 'tray', 'vitals')
                  if read('dconf', 'read', f'/org/gnome/shell/extensions/glass-surfaces/show-{part}') != 'true'
                  and not (part == 'dock' and not read('dconf', 'read', '/org/gnome/shell/extensions/glass-surfaces/show-dock')))


def check_parts():
    """Other extensions make way for the parts that do the same, and come back with all that was set."""
    home = os.environ['HOME']
    shell_key, ours, old = '/org/gnome/shell/', '/org/gnome/shell/extensions/glass-surfaces/', '/org/gnome/shell/extensions/'
    write = lambda key, value: subprocess.run(['dconf', 'write', key, value], check=True)
    turn = lambda *args: subprocess.run([f'{home}/theme/settings.py', *args], check=True, capture_output=True)
    on = lambda name: name in read('gsettings', 'get', 'org.gnome.shell', 'enabled-extensions')

    with open(f'{home}/my logo.svg', 'w') as file:
        file.write('<svg/>')
    write(f'{shell_key}enabled-extensions', "['logomenu@aryan_k', 'ubuntu-dock@ubuntu.com', 'mine@me']")
    write(f'{old}Logo-menu/use-custom-icon', 'true')
    write(f'{old}Logo-menu/custom-icon-path', f"'{home}/my logo.svg'")
    write(f'{old}media-controller/lyrics-online-lookup', 'true')
    write(f'{old}vitals/hot-sensors', "['_processor_usage_', '__network-rx_max__', '_temperature_mine_']")
    write(f'{ours}icon-size', '40')
    before = read('dconf', 'dump', '/')

    turn('on', 'dark', '--parts', 'glass')
    assert on('ubuntu-dock') and on('logomenu'), 'Took away a dock without giving another'
    assert read('dconf', 'read', f'{ours}show-dock') == 'false'
    turn('on', 'dark', '--parts', 'dock,logo,media')
    assert not on('ubuntu-dock') and not on('logomenu') and on('mine@me')
    assert parts() == ['awake', 'tray', 'vitals'], parts()
    assert read('dconf', 'read', f'{ours}logo-file') == f"'{home}/my logo.svg'"
    # That extension was not on, so nobody chose it.
    assert not read('dconf', 'read', f'{ours}lyrics-online')

    # An update keeps what was picked, and one that came later comes back too.
    write(f'{ours}logo-icon', "'distro'")
    write(f'{shell_key}enabled-extensions', read('gsettings', 'get', 'org.gnome.shell', 'enabled-extensions').replace(
        ']', ", 'Vitals@CoreCoding.com']"))
    turn('on', 'dark')
    assert on('Vitals') and read('dconf', 'read', f'{ours}logo-icon') == "'distro'"
    turn('on', 'dark', '--parts', 'everything')
    assert not on('Vitals') and parts() == []
    assert read('dconf', 'read', f'{ours}vitals-pinned') == "['processor/usage', 'network/download']"
    turn('off')
    assert on('Vitals') and on('logomenu') and on('ubuntu-dock') and on('mine@me')
    write(f'{shell_key}enabled-extensions', "['logomenu@aryan_k', 'ubuntu-dock@ubuntu.com', 'mine@me']")
    assert read('dconf', 'dump', '/') == before, read('dconf', 'dump', '/')
    bad = subprocess.run([f'{home}/theme/settings.py', 'on', 'dark', '--parts', 'dock,nonsense'], capture_output=True)
    assert bad.returncode and read('dconf', 'dump', '/') == before


def font_list(families):
    """What the computer says its fonts are. The real one may not have SF Pro Display."""
    path = f'{os.environ["HOME"]}/bin/fc-list'
    with open(path, 'w') as file:
        file.write(f'#!/bin/sh\necho "{families}"\n')
    os.chmod(path, 0o755)


def inside():
    home = os.environ['HOME']
    ours = [f'{home}/.themes/Meniscus-Dark', f'{home}/.local/share/gnome-shell/extensions/glass-surfaces@samvivan']
    subprocess.run(['dconf', 'write', '/org/gnome/shell/enabled-extensions', "['blur-my-shell@aunetx']"], check=True)
    subprocess.run(['dconf', 'write', '/org/gnome/desktop/interface/color-scheme', "'default'"], check=True)
    before = read('dconf', 'dump', '/')

    # Install, continue, up to Dark and take it, continue, take the Essentials, continue, turn "Turn it on" off, up around to Continue, install.
    drive([ENTER, ENTER, UP, ENTER, ENTER, ENTER, ENTER, ENTER, ENTER, UP, ENTER, ENTER])
    assert all(map(os.path.isdir, ours))
    assert read('dconf', 'dump', '/') == before
    assert not os.path.exists(f'{home}/.config/gtk-4.0/gtk.css'), 'Apps changed without being asked'
    drive([DOWN, ENTER, DOWN, ENTER])

    # Turned on without the font: whatever is in use stays.
    subprocess.run(['dconf', 'write', '/org/gnome/desktop/interface/font-name', "'Mine 13'"], check=True)
    before, own = read('dconf', 'dump', '/'), fonts()
    font_list('Other Sans')
    assert not says_font()
    drive([ENTER, ENTER, UP, ENTER, ENTER, ENTER, ENTER, ENTER, UP, ENTER, ENTER])
    assert fonts() == own, fonts()
    assert parts() == ['awake', 'logo', 'vitals'], f'Off: {parts()}'

    # Updated after the font came: it is set, in the size from before.
    font_list('SF Pro Display,SF Pro Display Medium')
    assert says_font()
    drive([ENTER, ENTER, ENTER, ENTER, ENTER, ENTER, UP, ENTER, ENTER])
    assert fonts()[0] == "'SF Pro Display 13'", fonts()
    assert fonts()[2].startswith("'SF Pro Display Bold "), fonts()

    # One picked since is not replaced by an update.
    subprocess.run(['dconf', 'write', '/org/gnome/desktop/interface/font-name', "'Mine 13'"], check=True)
    drive([ENTER, ENTER, ENTER, ENTER, ENTER, ENTER, UP, ENTER, ENTER])
    assert fonts()[0] == "'Mine 13'", fonts()
    drive([DOWN, ENTER, DOWN, ENTER])
    assert read('dconf', 'dump', '/') == before

    # The same with everything here from the start.
    drive([ENTER, ENTER, UP, ENTER, ENTER, ENTER, ENTER, ENTER, UP, ENTER, ENTER])
    assert all(map(os.path.isdir, ours))
    assert os.path.exists(f'{home}/.config/gtk-4.0/gtk.css')
    assert all('SF Pro Display' in font for font in fonts()), fonts()
    assert read('gsettings', 'get', 'org.gnome.desktop.interface', 'gtk-theme') == "'Meniscus-Dark'"
    assert read('gsettings', 'get', 'org.gnome.shell', 'enabled-extensions') == f"['{THEMES}', 'glass-surfaces@samvivan']"

    # Another GNOME cannot install, and says why. Removing still works there.
    summary, _, _, buttons = check_page()
    assert summary == 'This computer can run it.' and 'Continue' in buttons, (summary, buttons)
    for version, reason in (('GNOME Shell 50.2', 'Found 50.'), ('GNOME Shell 52.0', 'Found 52.'), ('', 'Not found.')):
        shell(version or 'nothing')
        summary, state, detail, buttons = check_page()
        assert summary == 'This theme needs GNOME 51.' and state is False and 'Continue' not in buttons, (version, summary, state, buttons)
        assert detail.startswith(reason), detail
    shell('GNOME Shell 52.0')

    # Remove starts on Keep it.
    drive([DOWN, ENTER, DOWN, ENTER])
    shell(None)
    assert not any(map(os.path.exists, ours))
    assert read('dconf', 'dump', '/') == before

    subprocess.run([f'{home}/theme/install.sh', 'dark'], check=True, capture_output=True)
    check_parts()
    check_wizard_parts()


def main():
    with tempfile.TemporaryDirectory() as home:
        os.makedirs(f'{home}/run', 0o700)
        os.makedirs(f'{home}/bin')
        os.makedirs(f'{home}/.local/share/gnome-shell/extensions/{THEMES}')
        # Nothing here may reach the computer itself.
        for name in ('sudo', 'gnome-session-quit'):
            with open(f'{home}/bin/{name}', 'w') as file:
                file.write('#!/bin/sh\necho "$0 $*" >> "$HOME/asked"\n')
            os.chmod(f'{home}/bin/{name}', 0o755)
        shutil.copytree(ROOT, f'{home}/theme', ignore=shutil.ignore_patterns('.git', 'build', 'docs'))
        env = {'HOME': home, 'PATH': f'{home}/bin:/usr/bin:/bin', 'LANG': 'C.UTF-8', 'TERM': 'xterm-256color',
               'COLORTERM': 'truecolor', 'XDG_RUNTIME_DIR': f'{home}/run',
               # Its mount would be in the way of the cleanup.
               'GVFS_DISABLE_FUSE': '1', 'GIO_USE_VFS': 'local'}
        done = subprocess.run(['dbus-run-session', '--', sys.executable, os.path.realpath(__file__), 'inside'], env=env)
        if done.returncode:
            log = f'{home}/.cache/meniscus-wizard.log'
            print(open(log).read()[-3000:] if os.path.exists(log) else 'No log', file=sys.stderr)
            sys.exit(1)
        if os.path.exists(f'{home}/asked'):
            assert 'gnome-session-quit' not in open(f'{home}/asked').read()
    print('PASS')


if __name__ == '__main__':
    inside() if sys.argv[1:] == ['inside'] else main()
