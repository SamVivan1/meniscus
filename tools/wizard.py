#!/usr/bin/env python3
"""Installs, updates and removes Meniscus in the terminal. Fast, minimal, zero external dependencies."""
import json
import math
import os
import re
import select
import shutil
import signal
import subprocess
import sys
import termios
import time
import tty

# The installer leaves nothing in the folder it came from.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
import settings  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
DATA = os.environ.get('XDG_DATA_HOME') or os.path.expanduser('~/.local/share')
CACHE = os.environ.get('XDG_CACHE_HOME') or os.path.expanduser('~/.cache')
LOG = f'{CACHE}/meniscus-wizard.log'
EXTENSION = f'{DATA}/gnome-shell/extensions/glass-surfaces@samvivan'
SNAP = 'samvivan-glass-themes'
GDM_RESOURCE = '/usr/share/gnome-shell/theme/Meniscus/gdm-theme.gresource'
PLYMOUTH_THEME = '/usr/share/plymouth/themes/meniscus'

MIN_WIDTH, MIN_HEIGHT = 64, 24
CARD_WIDTH, CARD_HEIGHT = 78, 24
FOCUS_KEYS = {'up': -1, 'k': -1, 'backtab': -1, 'left': -1, 'down': 1, 'j': 1, 'tab': 1, 'right': 1}
SPINNER = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'

# Clean obsidian dark & frost light palettes — switches instantaneously on Style selection.
PALETTE = {
    'dark': {
        'bg': (11, 13, 19),
        'card': (18, 22, 32),
        'row': (28, 35, 50),
        'border': (44, 52, 70),
        'divider': (32, 38, 52),
        'ink': (241, 245, 251),
        'muted': (138, 150, 172),
        'dim': (84, 94, 114),
        'accent': (125, 211, 252),     # Meniscus ice-blue
        'accent_bg': (28, 92, 138),
        'accent_fg': (255, 255, 255),
        'btn_bg': (32, 40, 56),
        'green': (74, 222, 128),
        'amber': (251, 191, 36),
        'red': (248, 113, 113),
        'danger_bg': (153, 42, 48),
    },
    'light': {
        'bg': (236, 241, 249),
        'card': (255, 255, 255),
        'row': (236, 243, 253),
        'border': (204, 214, 230),
        'divider': (224, 231, 241),
        'ink': (19, 24, 36),
        'muted': (92, 104, 126),
        'dim': (146, 158, 178),
        'accent': (37, 99, 235),       # Crisp optical blue
        'accent_bg': (37, 99, 235),
        'accent_fg': (255, 255, 255),
        'btn_bg': (232, 238, 248),
        'green': (22, 163, 74),
        'amber': (217, 119, 6),
        'red': (220, 38, 38),
        'danger_bg': (210, 48, 56),
    },
}


class Canvas:
    """Lightweight character-cell buffer. Renders a full 80x24 screen in < 1 ms."""

    def __init__(self, width, height, bg=(11, 13, 19)):
        self.width = width
        self.height = height
        default = (' ', (241, 245, 251), bg, False)
        self.grid = [default] * (width * height)

    def fill(self, x, y, width, height, bg):
        w, h = self.width, self.height
        x0, y0 = max(0, x), max(0, y)
        x1, y1 = min(w, x + width), min(h, y + height)
        if x0 >= x1 or y0 >= y1:
            return
        grid = self.grid
        cell = (' ', bg, bg, False)
        row_cells = [cell] * (x1 - x0)
        for ry in range(y0, y1):
            base = ry * w
            grid[base + x0:base + x1] = row_cells

    def write(self, x, y, text, fg, bg=None, bold=False):
        if not (0 <= y < self.height) or not text:
            return
        w = self.width
        grid = self.grid
        base = y * w
        for i, ch in enumerate(text):
            cx = x + i
            if 0 <= cx < w:
                prev_bg = grid[base + cx][2] if bg is None else bg
                grid[base + cx] = (ch, fg, prev_bg, bold)

    def box(self, x, y, width, height, border_fg, fill_bg):
        self.fill(x, y, width, height, fill_bg)
        if width < 2 or height < 2:
            return
        horiz = '─' * (width - 2)
        self.write(x, y, '╭' + horiz + '╮', border_fg, fill_bg)
        for ry in range(y + 1, y + height - 1):
            self.write(x, ry, '│', border_fg, fill_bg)
            self.write(x + width - 1, ry, '│', border_fg, fill_bg)
        self.write(x, y + height - 1, '╰' + horiz + '╯', border_fg, fill_bg)

    def cells(self):
        return self.grid


class Terminal:
    def __init__(self):
        self.input = sys.stdin.fileno()
        self.rich = os.environ.get('COLORTERM') in ('truecolor', '24bit')
        self.before = None
        self.last = []
        self.last_size = (0, 0)

    def enter(self):
        self.before = termios.tcgetattr(self.input)
        tty.setraw(self.input)
        self.send('\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h\x1b[2J')
        self.last = []
        self.last_size = (0, 0)

    def leave(self):
        if self.before:
            self.send('\x1b[?1006l\x1b[?1000l\x1b[0m\x1b[?25h\x1b[?1049l')
            termios.tcsetattr(self.input, termios.TCSAFLUSH, self.before)
            self.before = None

    @staticmethod
    def send(text):
        sys.stdout.write(text)
        sys.stdout.flush()

    def code(self, color, layer):
        if self.rich:
            return f'{layer};2;{color[0]};{color[1]};{color[2]}'
        red, green, blue = (round(part / 51) for part in color)
        return f'{layer};5;{16 + 36 * red + 6 * green + blue}'

    def show(self, canvas):
        """Diffs cell buffer against previous frame and flushes in one synchronized write."""
        now = canvas.grid
        size = (canvas.width, canvas.height)
        fresh = (size != self.last_size) or (len(self.last) != len(now))
        out = ['\x1b[?2026h']
        if fresh:
            out.append('\x1b[2J')
        w = canvas.width
        last = self.last
        spot = -1
        style = None
        for i, cell in enumerate(now):
            if not fresh and last[i] == cell:
                continue
            y, x = divmod(i, w)
            if spot != i or x == 0:
                out.append(f'\x1b[{y + 1};{x + 1}H')
            char, front, back, bold = cell
            st = (front, back, bold)
            if style != st:
                out.append(f'\x1b[{1 if bold else 22};{self.code(front, 38)};{self.code(back, 48)}m')
                style = st
            out.append(char)
            spot = i + 1
        self.last = now
        self.last_size = size
        if len(out) > 1:
            self.send(''.join(out) + '\x1b[0m\x1b[?2026l')

    def events(self):
        try:
            data = os.read(self.input, 4096)
        except OSError:
            data = b''
        if not data:
            return ['hangup']
        text, found = data.decode(errors='ignore'), []
        names = {'A': 'up', 'B': 'down', 'C': 'right', 'D': 'left', 'Z': 'backtab'}
        for match in re.finditer(r'\x1b\[<(\d+);(\d+);(\d+)([Mm])|\x1b[\[O]([\d;]*)([A-Za-z~])|.', text, re.S):
            button, x, y, down, _, final = match.groups()
            if button:
                if down == 'M' and button == '0':
                    found.append((int(x) - 1, int(y) - 1))
                elif button in ('64', '65'):
                    found.append('up' if button == '64' else 'down')
            elif final:
                found.append(names.get(final, ''))
            else:
                key = match.group()
                found.append({'\r': 'enter', '\n': 'enter', '\t': 'tab', ' ': 'space', '\x1b': 'escape',
                              '\x7f': 'escape', '\x03': 'quit'}.get(key, key))
        return [event for event in found if event]


class Job:
    """Runs installer steps sequentially and streams stdout/stderr to ~/.cache/meniscus-wizard.log."""

    def __init__(self, steps):
        # Each step: [title, command, optional, state]
        self.steps = [[*step, 'waiting'] for step in steps]
        self.lines = []
        self.process = None
        self.current = -1
        self.started = 0.0
        self.failed = False
        self.done = False
        os.makedirs(CACHE, exist_ok=True)
        self.log = open(LOG, 'w')
        self._next()

    def _next(self):
        self.current += 1
        if self.current == len(self.steps):
            self.done = True
            self.log.close()
            return
        step = self.steps[self.current]
        step[3] = 'running'
        self.started = time.monotonic()
        self.log.write(f'== {step[0]}\n')
        self.process = subprocess.Popen(
            step[1], cwd=ROOT, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        )
        os.set_blocking(self.process.stdout.fileno(), False)

    def poll(self):
        if self.done:
            return
        ended = self.process.poll() is not None
        data = self.process.stdout.read()
        if data:
            text = re.sub(r'\x1b\[[\d;?]*[A-Za-z]', '', data.decode(errors='replace')).replace('\r', '\n')
            self.log.write(text)
            self.lines = (self.lines + [line.strip() for line in text.split('\n') if line.strip()])[-40:]
        if ended:
            step = self.steps[self.current]
            code = self.process.returncode
            self.process.stdout.close()
            step[3] = 'done' if code == 0 else 'failed'
            if code and not step[2]:
                self.log.write(f'Exit code {code}\n')
                self.failed = self.done = True
                self.log.close()
            else:
                self._next()

    @property
    def part(self):
        if self.done and not self.failed:
            return 1.0
        into = 1 - math.exp((self.started - time.monotonic()) / 3)
        return (self.current + 0.9 * into * (not self.failed)) / max(1, len(self.steps))


def output(*command):
    try:
        return subprocess.run(command, capture_output=True, text=True, timeout=5).stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return ''


class System:
    """Probes installed components, extensions, and available optional system integrations."""

    def __init__(self):
        self.installed = os.path.isdir(EXTENSION)
        self.version = self._version(EXTENSION) if self.installed else ''
        self.newest = self._version(f'{ROOT}/src/extension')
        self.dark = 'dark' in output('gsettings', 'get', 'org.gnome.desktop.interface', 'color-scheme')
        self.still = output('gsettings', 'get', 'org.gnome.desktop.interface', 'enable-animations') == 'false'
        self.snaps = shutil.which('snap') is not None
        self.snap = self.snaps and os.path.isdir(f'/snap/{SNAP}')
        self.gdm_available = (
            os.path.isdir('/usr/share/gnome-shell')
            and os.path.isfile(f'{ROOT}/gdm.sh')
            and shutil.which('glib-compile-resources') is not None
        )
        self.gdm = os.path.isfile(GDM_RESOURCE)
        self.plymouth_available = (
            os.path.isdir('/usr/share/plymouth/themes')
            and os.path.isfile(f'{ROOT}/plymouth.sh')
            and os.path.isdir(f'{ROOT}/src/plymouth')
        )
        self.plymouth = os.path.isdir(PLYMOUTH_THEME)
        self.saved = os.path.exists(f'{DATA}/samvivan-glass-trial')
        self.enabled = settings.parse(output('gsettings', 'get', 'org.gnome.shell', 'enabled-extensions'))
        self.parts = settings.chosen() if shutil.which('dconf') else settings.PRESETS['essentials']

    @staticmethod
    def _version(folder):
        try:
            with open(f'{folder}/metadata.json') as file:
                return json.load(file).get('version-name', '')
        except (OSError, ValueError):
            return ''

    @staticmethod
    def checks():
        """(title, detail, state) with state True, False or None for advisory items."""
        shell = re.search(r'\d+', output('gnome-shell', '--version'))
        shell = shell.group() if shell else ''
        packages = {'sassc': 'sassc', 'zip': 'zip', 'glib-compile-schemas': 'libglib2.0-dev-bin',
                    'dconf': 'dconf-cli', 'gsettings': 'libglib2.0-bin'}
        missing = [package for tool, package in packages.items() if not shutil.which(tool)]
        themes = 'user-theme@gnome-shell-extensions.gcampax.github.com'
        found = any(os.path.isdir(f'{data}/gnome-shell/extensions/{themes}') for data in (DATA, '/usr/share'))
        font = any('SF Pro Display' in line.split(',') for line in output('fc-list', ':', 'family').splitlines())
        free = shutil.disk_usage(os.path.expanduser('~')).free // 2 ** 20
        return [
            ('GNOME Shell 51', f'Version {shell} is here' if shell == '51'
                else f'{f"Found {shell}" if shell else "Not found"}. The glass only works on 51', shell == '51'),
            ('Build tools', f'sudo apt install {" ".join(missing)}' if missing else 'Everything is here', not missing),
            ('User Themes extension', 'Gives the Shell its new look' if found
                else 'Missing: extensions.gnome.org has it', found or None),
            ('SF Pro Display', 'Becomes the font of the system' if font
                else 'Not installed, so your font stays as it is', font or None),
            ('Disk space', f'{free / 1024:.0f} GB free' if free > 1024 else f'{free} MB free, 200 MB needed', free > 200),
        ]


class Wizard:
    def __init__(self, system, terminal=None):
        self.system = system
        self.terminal = terminal
        self.page = 'home'
        self.focus = 0
        self.dark = system.dark
        self.use = {
            'activate': True,
            'others': True,
            'gdm': system.gdm,
            'plymouth': system.plymouth,
            'snap': system.snap,
            'restore': True,
            'ungdm': system.gdm,
            'unplymouth': system.plymouth,
            'unsnap': system.snap,
        }
        self.amount = 'keep' if system.installed else 'essentials'
        self.use.update({
            part: part in system.parts if system.installed else part in settings.PRESETS['essentials']
            for part in settings.PARTS
        })
        self.checks = []
        self.job = None
        self.removing = False
        self.note = ''
        self.over = False
        self.logout = False
        self.targets = []

    def describe(self):
        return getattr(self, f'_{self.page}')()

    def _home(self):
        system = self.system
        state = f'Version {system.version} is installed.' if system.installed else 'Not installed yet.'
        rows = [(
            'go', '',
            f'Update to {system.newest}' if system.installed and system.version != system.newest
            else 'Install again' if system.installed else 'Install',
            'Theme, extension, plus optional GDM, Plymouth & Snap',
            lambda: self.open('check'),
        )]
        if system.installed:
            rows.append(('go', '', 'Remove', 'Take it off and restore your previous setup', lambda: self.open('remove')))
        rows.append(('go', '', 'Quit', 'Change nothing', self.quit))
        return 'Welcome', state, rows, []

    def _check(self):
        blocked = any(state is False for *_, state in self.checks)
        rows = [('state', state, title, detail, None) for title, detail, state in self.checks]
        buttons = [('Back', self.back), ('Check again', self.look)] if blocked else [
            ('Back', self.back), ('Continue', lambda: self.open('style'))
        ]
        summary = (
            'This computer can run it.' if not blocked
            else 'Something is missing.' if self.checks[0][2]
            else 'This theme needs GNOME 51.'
        )
        return 'Is everything ready?', summary, rows, buttons

    def _style(self):
        rows = [
            ('pick', self.dark, 'Dark', 'Obsidian glass with light text', lambda: self.pick(True)),
            ('pick', not self.dark, 'Light', 'Clear frost glass with dark text', lambda: self.pick(False)),
        ]
        return 'Pick a style', 'Switches immediately.', rows, [
            ('Back', self.back), ('Continue', lambda: self.open('amount'))
        ]

    def _amount(self):
        choices = [
            ('glass', 'Just glass', 'Glass, blur and motion, next to your current dock'),
            ('essentials', 'Essentials', 'Also the dock, now playing, and app tray'),
            ('everything', 'Everything', 'All 14 modules including Island, Spotlight & Link'),
            ('pick', 'Let me pick', 'Choose each module individually'),
        ]
        if self.system.installed:
            choices.insert(0, ('keep', 'Keep what I have', 'Preserve current module selection'))
        rows = [
            ('pick', self.amount == name, title, detail, lambda name=name: self.choose(name))
            for name, title, detail in choices
        ]
        return 'How much do you want?', 'Disabled modules are not loaded and cost nothing.', rows, [
            ('Back', self.back), ('Continue', lambda: self.open('parts' if self.amount == 'pick' else 'options'))
        ]

    def _parts(self):
        rows = [
            ('switch', 'dock', 'Dock', 'Liquid, with your files', None),
            ('switch', 'media', 'Now playing', 'Top bar & lock screen', None),
            ('switch', 'island', 'Dynamic Island', 'Alerts, OSD & Drop Shelf', None),
            ('switch', 'tray', 'Tray', 'Background app icons', None),
            ('switch', 'bartender', 'Bartender', 'Collapse top bar icons', None),
            ('switch', 'vitals', 'Vitals', 'CPU, RAM, heat & net', None),
            ('switch', 'logo', 'Logo menu', 'Settings & power', None),
            ('switch', 'awake', 'Keep Awake', 'Keep screen awake', None),
            ('switch', 'mixer', 'Audio mixer', 'Per-app volume', None),
            ('switch', 'focus', 'Focus mode', 'Work & Deep Focus', None),
            ('switch', 'spotlight', 'Spotlight', 'Launcher, calc & clip', None),
            ('switch', 'screenshot', 'Screenshot HUD', 'Floating capture HUD', None),
            ('switch', 'tiling', 'Tiling Assistant', 'Snap layouts & gaps', None),
            ('switch', 'link', 'Meniscus Link', 'Phone sync & Nautilus', None),
        ]
        return 'Pick your parts', 'Space or Enter flips a switch.', rows, [
            ('Back', self.back), ('Continue', lambda: self.open('options'))
        ]

    def parts(self):
        if self.amount == 'keep':
            return self.system.parts
        if self.amount == 'pick':
            return [part for part in settings.PARTS if self.use[part]]
        return settings.PRESETS[self.amount]

    def parts_argument(self):
        if self.amount == 'keep':
            return []
        if self.amount == 'pick':
            return ['--parts', ','.join(self.parts()) or 'glass']
        return ['--parts', self.amount]

    def _options(self):
        rows = [('switch', 'activate', 'Turn it on right away', 'Saves your current settings first so Remove restores them', None)]
        if self.use['activate']:
            found = self.found()
            if found:
                rows.append(('switch', 'others', 'Turn off what does the same', ', '.join(found), None))
        if self.system.gdm_available:
            rows.append(('switch', 'gdm', 'GDM login screen', 'Frosted liquid glass login screen (needs password)', None))
        if self.system.plymouth_available:
            rows.append(('switch', 'plymouth', 'Plymouth boot animation', 'Fluid boot splash; backs up old theme (needs password)', None))
        if self.system.snaps:
            rows.append(('switch', 'snap', 'Snap apps too', 'System-wide Snap theme (needs password)', None))
        return 'What should it do?', 'Toggle any optional system extras you want included.', rows, [
            ('Back', self.back), ('Continue', lambda: self.open('review'))
        ]

    def found(self):
        return [title for name, title in settings.replaced(self.parts()).items() if name in self.system.enabled]

    def _review(self):
        names = {
            'dock': 'dock', 'media': 'media', 'island': 'Island', 'tray': 'tray',
            'bartender': 'Bartender', 'vitals': 'vitals', 'logo': 'logo', 'awake': 'awake',
            'mixer': 'mixer', 'focus': 'focus', 'spotlight': 'Spotlight',
            'screenshot': 'Screenshot HUD', 'tiling': 'Tiling', 'link': 'Meniscus Link',
        }
        chosen = self.parts()
        parts_summary = (
            f'All {len(settings.PARTS)} modules (Glass + top bar & Quick Settings)'
            if len(chosen) == len(settings.PARTS)
            else ', '.join(['Glass', *(names.get(part, part) for part in chosen)])
        )
        style = 'Dark' if self.dark else 'Light'
        active = self.use['activate']
        font = any(title == 'SF Pro Display' and state for title, _, state in self.checks)
        rows = [
            ('state', True, f'{style} theme for Shell & GTK', 'Keeps your GTK 4 files', None),
            ('state', True, 'Glass Surfaces extension', parts_summary, None),
            (
                'state', active or None,
                'Flatpak access & activation' if active else 'Installed, not turned on',
                (f'Turns off {", ".join(self.found())}' if self.use['others'] and self.found() else 'Next to other extensions')
                + (', and sets the font' if font else '') if active
                else ' '.join(['Later:', './settings.py', 'on', style.lower(), *self.parts_argument()]),
                None,
            ),
        ]
        if self.system.gdm_available and self.use['gdm']:
            rows.append(('state', True, 'GDM login screen', 'Asks for password once', None))
        if self.system.plymouth_available and self.use['plymouth']:
            rows.append(('state', True, 'Plymouth boot animation', 'Backs up previous theme first', None))
        if self.system.snaps and self.use['snap']:
            rows.append(('state', True, 'Theme for Snap apps', 'System-wide Snap package', None))
        return 'Ready to install', 'Nothing has changed yet.', rows, [
            ('Back', self.back), ('Install', self.install)
        ]

    def _remove(self):
        rows = [(
            'switch', 'restore', 'Bring back my old settings',
            'Theme, extensions and dock from before' if self.system.saved else 'None were saved; resets to GNOME defaults',
            None,
        )]
        if self.system.gdm:
            rows.append(('switch', 'ungdm', 'GDM login screen', 'Restore default GDM login theme (needs password)', None))
        if self.system.plymouth:
            rows.append(('switch', 'unplymouth', 'Plymouth boot animation', 'Restore backed-up boot animation (needs password)', None))
        if self.system.snap:
            rows.append(('switch', 'unsnap', 'Snap theme too', 'Remove system-wide Snap theme (needs password)', None))
        return 'Remove Meniscus?', 'Deletes the theme and extension. Your GTK 4 files come back.', rows, [
            ('Keep it', self.back), ('Remove', self.remove)
        ]

    def _run(self):
        job = self.job
        rows = [('step', state, title, '', None) for title, _, _, state in job.steps]
        if not job.done:
            return 'Removing' if self.removing else 'Installing', 'Running steps sequentially…', rows, []
        if job.failed:
            return 'That did not work', f'Details: {tilde(LOG)}', rows, [('Close', self.quit)]
        skipped = [title for title, _, _, state in job.steps if state == 'failed']
        title = 'Removed' if self.removing else 'Installed'
        subtitle = (
            f'Optional step failed — see {tilde(LOG)}' if skipped
            else 'Log out and back in to finish.'
        )
        return title, subtitle, rows, [('Later', self.quit), ('Log out…', self.leave)]

    def open(self, page, back=False):
        if page == 'check':
            self.look()
        self.page = page
        self.focus = 0
        _, _, rows, buttons = self.describe()
        if all(row[0] == 'state' for row in rows):
            self.focus = len(rows) + len(buttons) - 1
        if page == 'style':
            self.focus = 0 if self.dark else 1
        if page == 'amount':
            self.focus = next(i for i, row in enumerate(rows) if row[1])
        if page == 'remove':
            # Enter alone must never remove anything.
            self.focus = len(rows)

    def back(self):
        before = {
            'check': 'home', 'remove': 'home', 'style': 'check', 'amount': 'style',
            'parts': 'amount', 'options': 'parts' if self.amount == 'pick' else 'amount',
            'review': 'options',
        }
        if self.page in before:
            self.open(before[self.page], back=True)

    def look(self):
        self.checks = self.system.checks()

    def pick(self, dark):
        if self.dark == dark:
            self.focus = len(self.describe()[2]) + 1
        self.dark = dark

    def choose(self, amount):
        if self.amount == amount:
            self.focus = len(self.describe()[2]) + 1
        self.amount = amount

    def flip(self, name):
        self.use[name] = not self.use[name]

    def install_steps(self):
        style = 'dark' if self.dark else 'light'
        steps = [('Build and copy the theme', ['./install.sh', style], False)]
        if self.use['activate']:
            steps.append((
                'Save your settings and turn it on',
                ['./settings.py', 'on', style, '--font', *self.parts_argument()]
                + ([] if self.use['others'] else ['--keep-others']),
                False,
            ))
        root_steps = []
        if self.system.gdm_available and self.use['gdm']:
            root_steps.append(('Install GDM login screen', ['./gdm.sh', 'install'], True))
        if self.system.plymouth_available and self.use['plymouth']:
            root_steps.append(('Install Plymouth boot animation', ['./plymouth.sh', 'install'], True))
        if self.system.snaps and self.use['snap']:
            root_steps.append(('Share it with Snap apps', ['./snap.sh', 'install'], True))
        return steps, root_steps

    def remove_steps(self):
        steps = [('Remove the theme and the extension', ['./uninstall.sh'], False)]
        if self.use['restore']:
            steps.append(('Bring back your settings', ['./settings.py', 'off'], False))
        root_steps = []
        if self.system.gdm and self.use['ungdm']:
            root_steps.append(('Restore default GDM login screen', ['./gdm.sh', 'remove'], True))
        if self.system.plymouth and self.use['unplymouth']:
            root_steps.append(('Restore previous Plymouth theme', ['./plymouth.sh', 'remove'], True))
        if self.system.snap and self.use['unsnap']:
            root_steps.append(('Remove it from Snap apps', ['./snap.sh', 'remove'], True))
        return steps, root_steps

    def install(self):
        steps, root_steps = self.install_steps()
        self.begin(steps, root_steps)

    def remove(self):
        steps, root_steps = self.remove_steps()
        self.removing = True
        self.begin(steps, root_steps)

    def begin(self, steps, root_steps):
        if root_steps:
            if self.terminal:
                self.terminal.leave()
                print('These optional system steps need administrator privileges (sudo):\n')
                for title, _, _ in root_steps:
                    print(f'  • {title}')
                print()
                allowed = subprocess.run(['sudo', '-v']).returncode == 0
                self.terminal.enter()
                if not allowed:
                    self.note = 'No password provided — nothing was changed.'
                    self.removing = False
                    return
            steps.extend(root_steps)
        self.job = Job(steps)
        self.open('run')

    def quit(self):
        self.over = True

    def leave(self):
        self.over = self.logout = True

    @staticmethod
    def stops(rows, buttons):
        return (
            [i for i, row in enumerate(rows) if row[0] in ('go', 'pick', 'switch')]
            + [len(rows) + i for i in range(len(buttons))]
        )

    def handle(self, event):
        _, _, rows, buttons = self.describe()
        busy = self.page == 'run' and not self.job.done
        stops = self.stops(rows, buttons)

        if busy or event == 'hangup':
            self.over = self.over or (event == 'hangup' and not busy)
            return
        self.note = ''
        if isinstance(event, tuple):
            for x, y, width, height, index in self.targets:
                if x <= event[0] < x + width and y <= event[1] < y + height:
                    self.focus = index
                    self.press(rows, buttons)
                    break
        elif event in ('quit', 'q'):
            self.quit()
        elif event == 'escape':
            self.quit() if self.page in ('home', 'run') else self.back()
        elif event in FOCUS_KEYS and stops:
            at = stops.index(self.focus) if self.focus in stops else 0
            self.focus = stops[(at + FOCUS_KEYS[event]) % len(stops)]
        elif event in ('enter', 'space'):
            self.press(rows, buttons)

    def press(self, rows, buttons):
        if self.focus < len(rows):
            kind, name, _, _, action = rows[self.focus]
            if kind == 'switch':
                self.flip(name)
            elif action:
                action()
        elif self.focus - len(rows) < len(buttons):
            buttons[self.focus - len(rows)][1]()

    def advance(self, _seconds=0.0):
        if self.job:
            self.job.poll()
            if self.job.done and self.focus == 0:
                self.focus = len(self.job.steps)

    def palette(self):
        return PALETTE['dark' if self.dark else 'light']

    def draw(self, canvas):
        p = self.palette()
        canvas.fill(0, 0, canvas.width, canvas.height, p['bg'])
        self.targets = []
        if canvas.width < MIN_WIDTH or canvas.height < MIN_HEIGHT:
            text = f'Resize terminal to at least {MIN_WIDTH}×{MIN_HEIGHT}'
            canvas.write((canvas.width - len(text)) // 2, canvas.height // 2, text, p['ink'], p['bg'], True)
            return

        width = min(CARD_WIDTH, canvas.width - 4)
        height = min(CARD_HEIGHT, canvas.height - 2)
        left = (canvas.width - width) // 2
        top = (canvas.height - height) // 2

        canvas.box(left, top, width, height, p['border'], p['card'])
        inner = left + 4
        room = width - 8

        # Header + step dots
        self.draw_header(canvas, inner, top + 1, room, p)
        canvas.write(left + 1, top + 3, '─' * (width - 2), p['divider'], p['card'])

        title, subtitle, rows, buttons = self.describe()
        canvas.write(inner, top + 4, short(title, room), p['ink'], p['card'], True)
        canvas.write(inner, top + 5, short(subtitle, room), p['muted'], p['card'])

        first = top + 7
        bottom = top + height - 5
        avail = max(1, bottom - first + 1)

        if self.page == 'parts':
            cols = 2
            per_col = (len(rows) + cols - 1) // cols
            col_w = (room - 2) // cols
            places = [
                (inner + (i // per_col) * (col_w + 2), first + (i % per_col), col_w, 1)
                for i in range(len(rows))
            ]
        elif self.page == 'run' or len(rows) > 5:
            places = [(inner - 1, first + i, room + 2, 1) for i in range(len(rows))]
        else:
            tall = 2
            gap = 1 if len(rows) * 3 - 1 <= avail else 0
            places = [(inner - 1, first + i * (tall + gap), room + 2, tall) for i in range(len(rows))]

        # Row rendering
        for i, (row, place) in enumerate(zip(rows, places)):
            self.draw_row(canvas, row, place, i, p)

        # Progress bar on run page
        if self.page == 'run':
            py = min(bottom - 1, first + len(rows) + 1)
            self.draw_progress(canvas, inner, py, room, bottom, p)

        # Action buttons
        bx = left + width - 4
        btn_y = top + height - 4
        for idx in range(len(buttons) - 1, -1, -1):
            label, _ = buttons[idx]
            bw = len(label) + 4
            bx -= bw
            is_primary = idx == len(buttons) - 1
            focused = self.focus == len(rows) + idx
            if is_primary:
                bg = p['danger_bg'] if label == 'Remove' else p['accent_bg']
                fg = p['accent_fg']
                if focused:
                    canvas.fill(bx, btn_y, bw, 1, bg)
                    canvas.write(bx, btn_y, f'▸ {label} ', fg, bg, True)
                else:
                    canvas.fill(bx, btn_y, bw, 1, bg)
                    canvas.write(bx + 2, btn_y, label, fg, bg, False)
            else:
                bg = p['row'] if focused else p['btn_bg']
                fg = p['accent'] if focused else p['ink']
                canvas.fill(bx, btn_y, bw, 1, bg)
                canvas.write(bx + 2, btn_y, label, fg, bg, focused)
            self.targets.append((bx, btn_y, bw, 1, len(rows) + idx))
            bx -= 2

        # Footer hint
        hint = self.note or (
            'Please wait — do not close while applying changes'
            if self.page == 'run' and not self.job.done
            else '↑↓ move   Enter select   Space toggle   Esc back   q quit'
        )
        hint_fg = p['amber'] if self.note else p['dim']
        canvas.write(left + (width - len(hint)) // 2, top + height - 2, short(hint, width - 4), hint_fg, p['card'], bool(self.note))

    def draw_header(self, canvas, x, y, room, p):
        canvas.write(x, y, '◐', p['accent'], p['card'], True)
        canvas.write(x + 2, y, 'Meniscus', p['ink'], p['card'], True)
        canvas.write(x + 2, y + 1, 'for GNOME 51', p['muted'], p['card'])
        if self.page == 'home':
            return
        way = ['remove', 'run'] if self.page == 'remove' or self.removing else ['check', 'style', 'amount', 'options', 'review', 'run']
        now = 'amount' if self.page == 'parts' else self.page
        now_i = way.index(now)
        dots = []
        for i in range(len(way)):
            if i == now_i:
                dots.append(('●', p['accent']))
            elif i < now_i:
                dots.append(('●', p['muted']))
            else:
                dots.append(('○', p['dim']))
        at = x + room - (len(dots) * 2 - 1)
        for i, (ch, fg) in enumerate(dots):
            canvas.write(at + i * 2, y, ch, fg, p['card'], i == now_i)

    def draw_row(self, canvas, row, place, index, p):
        kind, name, title, detail, _ = row
        x, y, width, height = place
        focused = self.focus == index and kind in ('go', 'pick', 'switch')
        bg = p['row'] if focused else p['card']
        if kind in ('go', 'pick', 'switch'):
            self.targets.append((x, y, width, height, index))
        if focused:
            canvas.fill(x, y, width, height, bg)
            canvas.write(x, y, '▎', p['accent'], bg, True)
            if height == 2:
                canvas.write(x, y + 1, '▎', p['accent'], bg, True)

        tx = x + 2
        right_reserve = 0
        if kind in ('state', 'step'):
            if name == 'running':
                mark, color = SPINNER[int(time.monotonic() * 10) % len(SPINNER)], p['accent']
            else:
                mark, color = {
                    True: ('✓', p['green']),
                    'done': ('✓', p['green']),
                    None: ('!', p['amber']),
                    False: ('✗', p['red']),
                    'failed': ('✗', p['red']),
                    'waiting': ('·', p['dim']),
                }[name]
            canvas.write(tx, y, mark, color, bg, True)
            tx += 2
        elif kind == 'pick':
            canvas.write(tx, y, '◉' if name else '○', p['accent'] if name else p['dim'], bg, bool(name))
            tx += 2
        elif kind == 'switch':
            on = bool(self.use[name])
            if width < 40:
                pill = '● ON ' if on else '○ OFF'
                right_reserve = len(pill) + 1
                canvas.write(x + width - right_reserve, y, pill, p['accent'] if on else p['dim'], bg, on)
            else:
                pill = '[● ON ]' if on else '[○ OFF]'
                right_reserve = len(pill) + 1
                canvas.write(x + width - right_reserve, y, pill, p['accent'] if on else p['dim'], bg, on)

        max_title = max(1, width - (tx - x) - right_reserve - 1)
        title_fg = p['dim'] if name == 'waiting' else (p['ink'] if not focused else p['ink'])
        canvas.write(tx, y, short(title, max_title), title_fg, bg, focused or kind in ('go', 'pick', 'switch'))

        if detail:
            if height >= 2:
                max_detail = max(1, width - (tx - x) - right_reserve - 1)
                canvas.write(tx, y + 1, short(detail, max_detail), p['muted'], bg)
            elif width >= 44:
                dx = tx + len(title) + 2
                avail = width - (dx - x) - right_reserve - 1
                if avail >= 6:
                    canvas.write(dx, y, short(detail, avail), p['muted'], bg)

    def draw_progress(self, canvas, x, y, room, bottom, p):
        part = max(0.0, min(1.0, self.job.part))
        filled = int(round(part * room))
        bar_fg = p['red'] if self.job.failed else (p['green'] if self.job.done else p['accent'])
        if filled > 0:
            canvas.write(x, y, '━' * filled, bar_fg, p['card'], True)
        if filled < room:
            canvas.write(x + filled, y, '─' * (room - filled), p['divider'], p['card'])
        if self.job.failed:
            lines = max(0, min(4, bottom - y - 1))
            for i, line in enumerate(self.job.lines[-lines:] if lines else []):
                canvas.write(x, y + 1 + i, short(line, room), p['muted'], p['card'])


def short(text, room):
    return text if len(text) <= room else text[:max(0, room - 1)] + '…'


def tilde(path):
    return path.replace(os.path.expanduser('~'), '~', 1)


def main():
    if len(sys.argv) > 1:
        sys.exit(__doc__ + '\nUsage: ./install.sh\nWithout questions: ./install.sh dark|light and ./uninstall.sh')
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        sys.exit('The wizard needs a terminal. Without one: ./install.sh dark|light or ./uninstall.sh')
    if os.geteuid() == 0:
        sys.exit('Run this as yourself, not as root: the theme goes into your own account.')

    terminal = Terminal()
    wizard = Wizard(System(), terminal)
    for name in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(name, lambda *_: sys.exit(1))
    terminal.enter()
    dirty = True
    last_size = shutil.get_terminal_size()
    try:
        while not wizard.over:
            size = shutil.get_terminal_size()
            if size != last_size:
                last_size = size
                dirty = True
            running = wizard.page == 'run' and not wizard.job.done
            if dirty or running:
                canvas = Canvas(size.columns, size.lines, wizard.palette()['bg'])
                wizard.draw(canvas)
                terminal.show(canvas)
                dirty = False
            # Event-driven: 0% CPU when idle, crisp 10Hz spinner only while executing jobs.
            wait = 0.10 if running else 0.50
            if select.select([sys.stdin], [], [], wait)[0]:
                for event in terminal.events():
                    wizard.handle(event)
                dirty = True
            if wizard.job:
                was_done = wizard.job.done
                wizard.advance()
                if not was_done and wizard.job.done:
                    dirty = True
    finally:
        terminal.leave()

    if wizard.logout:
        subprocess.run(['gnome-session-quit', '--logout'])
    elif wizard.job and wizard.job.done and not wizard.job.failed:
        print('Done. Log out and back in to finish.')
    sys.exit(1 if wizard.job and wizard.job.failed else 0)


if __name__ == '__main__':
    main()
