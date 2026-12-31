#!/usr/bin/env python3
"""Installs, updates and removes Meniscus in the terminal. Needs nothing but Python."""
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

MIN_WIDTH, MIN_HEIGHT = 64, 24
CARD_WIDTH, CARD_HEIGHT = 78, 24
FOCUS_KEYS = {'up': -1, 'k': -1, 'backtab': -1, 'left': -1, 'down': 1, 'j': 1, 'tab': 1, 'right': 1}

ACCENT = (233, 88, 24)
GREEN = (52, 176, 98)
RED = (222, 62, 62)
# (dark, light) of everything that follows the chosen style.
INK = ((246, 247, 250), (24, 27, 36))
FAINT = ((176, 183, 199), (74, 82, 100))
TINT = ((17, 20, 31), (250, 251, 255))
SKY = (((13, 17, 38), (24, 16, 44)), ((196, 216, 246), (240, 214, 224)))
BLOBS = (  # where, how big, how fast, dark and light color
    (0.20, 0.30, 0.62, 0.31, (28, 104, 214), (120, 180, 255)),
    (0.80, 0.22, 0.56, 0.23, (196, 44, 128), (255, 168, 206)),
    (0.68, 0.86, 0.66, 0.19, (232, 92, 28), (255, 196, 140)),
    (0.14, 0.88, 0.48, 0.27, (18, 146, 148), (142, 226, 218)),
)


def mix(a, b, part):
    return (a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part, a[2] + (b[2] - a[2]) * part)


def clamp(value, low, high):
    return max(low, min(high, value))


class Spring:
    """The one from src/extension/liquid.js."""

    def __init__(self, value=0.0, stiffness=260, damping=0.68):
        self.value = self.target = value
        self.velocity = 0.0
        self.stiffness = stiffness
        self.friction = 2 * damping * math.sqrt(stiffness)

    def step(self, seconds):
        left = min(seconds, 0.1)
        while left > 0:
            part = min(left, 1 / 120)
            self.velocity += ((self.target - self.value) * self.stiffness - self.velocity * self.friction) * part
            self.value += self.velocity * part
            left -= part
        if abs(self.target - self.value) < 0.01 and abs(self.velocity) < 0.1:
            self.jump(self.target)

    def jump(self, value):
        self.value = self.target = value
        self.velocity = 0.0

    @property
    def moving(self):
        return self.value != self.target or self.velocity != 0


class Canvas:
    """Pixels of half a character, which are about square, with text on top."""

    masks = {}

    def __init__(self, width, height):
        self.width, self.height = width, height
        self.pixels = []
        self.text = {}

    def sky(self, seconds, light):
        """Drops of color that drift behind the glass. Worked out coarsely, because colors change slowly."""
        width, height, cell = self.width, self.height * 2, 4
        top, bottom = (mix(SKY[0][i], SKY[1][i], light) for i in (0, 1))
        size = math.hypot(width, height) * 0.62
        blobs = [(
            (x + 0.13 * math.sin(seconds * speed + i * 2.1)) * width,
            (y + 0.13 * math.cos(seconds * speed * 0.8 + i * 1.3)) * height,
            (size * reach) ** 2, mix(dark, bright, light),
        ) for i, (x, y, reach, speed, dark, bright) in enumerate(BLOBS)]

        def node(x, y):
            color = mix(top, bottom, y / height)
            for center_x, center_y, reach, tone in blobs:
                near = 1 - ((x - center_x) ** 2 + (y - center_y) ** 2) / reach
                if near > 0:
                    color = mix(color, tone, near * near * 0.85)
            return color

        columns = width // cell + 2
        grid = [[node(x * cell, y * cell) for x in range(columns)] for y in range(height // cell + 2)]
        self.pixels = []
        self.text = {}
        for y in range(height):
            above, below, part = grid[y // cell], grid[y // cell + 1], y % cell / cell
            line = [mix(above[x], below[x], part) for x in range(columns)]
            row = []
            for x in range(columns - 1):
                (r, g, b), (r2, g2, b2) = line[x], line[x + 1]
                r2, g2, b2 = (r2 - r) / cell, (g2 - g) / cell, (b2 - b) / cell
                row += [(r + r2 * i, g + g2 * i, b + b2 * i) for i in range(cell)]
            self.pixels.append(row[:width])

    @classmethod
    def mask(cls, width, height, radius):
        """Every pixel of a rounded box: how much of it is covered, and how close it is to the rim."""
        key = (width, height, radius)
        if key not in cls.masks:
            if len(cls.masks) > 300:
                cls.masks.clear()
            found = []
            for y in range(height):
                for x in range(width):
                    right = abs(x + 0.5 - width / 2) - width / 2 + radius
                    down = abs(y + 0.5 - height / 2) - height / 2 + radius
                    inside = radius - math.hypot(max(right, 0), max(down, 0)) - min(max(right, down), 0)
                    if inside > 0:
                        found.append((x, y, min(1, inside + 0.35), max(0, 1 - (inside - 0.5) / 1.1)))
            cls.masks[key] = found
        return cls.masks[key]

    def glass(self, x, y, width, height, radius, tint, density, rim=0.0, lens=0):
        """A pane: tinted, lit along its rim from above, and with `lens` bending what is behind the edge."""
        x, y, width, height = round(x), round(y), max(1, round(width)), max(1, round(height))
        radius = min(radius, width / 2, height / 2)
        behind = [row[:] for row in self.pixels] if lens else self.pixels
        for column, line, cover, edge in self.mask(width, height, radius):
            at_x, at_y = x + column, y + line
            if not (0 <= at_x < self.width and 0 <= at_y < self.height * 2):
                continue
            color = behind[at_y][at_x]
            if lens and edge:
                bent_x = clamp(at_x + int((width / 2 - column) / width * 2 * lens), 0, self.width - 1)
                bent_y = clamp(at_y + int((height / 2 - line) / height * 2 * lens), 0, self.height * 2 - 1)
                color = behind[bent_y][bent_x]
            color = mix(color, tint, density * cover)
            if rim and edge:
                color = mix(color, (255, 255, 255), rim * edge * cover * (1 - 0.7 * line / height))
            self.pixels[at_y][at_x] = color

    def write(self, x, y, text, color, bold=False, fade=1.0):
        if not 0 <= y < self.height:
            return
        for i, char in enumerate(text):
            if 0 <= x + i < self.width and char != ' ':
                self.text[x + i, y] = (char, color, bold, fade)

    def cells(self):
        """(character, foreground, background, bold) for every place on the screen."""
        for y in range(self.height):
            upper, lower = self.pixels[2 * y], self.pixels[2 * y + 1]
            for x in range(self.width):
                entry = self.text.get((x, y))
                if entry:
                    char, color, bold, fade = entry
                    back = mix(upper[x], lower[x], 0.5)
                    yield char, snap(mix(back, color, fade)), snap(back), bold
                else:
                    yield '▀', snap(upper[x]), snap(lower[x]), False


def snap(color):
    # Steps of 3 cannot be seen, and leave most of the screen as it was.
    return tuple(int(clamp(part, 0, 255)) // 3 * 3 for part in color)


class Terminal:
    def __init__(self):
        self.input = sys.stdin.fileno()
        self.rich = os.environ.get('COLORTERM') in ('truecolor', '24bit')
        self.before = None
        self.last = []
        self.pending = b''

    def enter(self):
        self.before = termios.tcgetattr(self.input)
        tty.setraw(self.input)
        self.send('\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h\x1b[2J')
        self.last = []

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
        """Sends only what changed, as one frame."""
        now = list(canvas.cells())
        fresh = len(self.last) != len(now)
        out, spot, style = ['\x1b[?2026h'], None, None
        for i, cell in enumerate(now):
            if not fresh and self.last[i] == cell:
                continue
            y, x = divmod(i, canvas.width)
            if spot != i or x == 0:
                out.append(f'\x1b[{y + 1};{x + 1}H')
            char, front, back, bold = cell
            if style != (front, back, bold):
                out.append(f'\x1b[{1 if bold else 22};{self.code(front, 38)};{self.code(back, 48)}m')
                style = (front, back, bold)
            out.append(char)
            spot = i + 1
        self.last = now
        if len(out) > 1:
            self.send(''.join(out) + '\x1b[0m\x1b[?2026l')

    def events(self):
        """Keys by name, and clicks as (column, line)."""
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
    """One script after the other, with their output in the log."""

    def __init__(self, steps):
        # Each is [title, command, whether the rest works without it, state].
        self.steps = [[*step, 'waiting'] for step in steps]
        self.lines = []
        self.process = None
        self.current = -1
        self.started = 0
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
        self.process = subprocess.Popen(step[1], cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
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
        """How far it is. Nobody knows how long a step takes, so within one it slows down."""
        if self.done and not self.failed:
            return 1
        into = 1 - math.exp((self.started - time.monotonic()) / 3)
        return (self.current + 0.9 * into * (not self.failed)) / len(self.steps)


def output(*command):
    try:
        return subprocess.run(command, capture_output=True, text=True, timeout=5).stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return ''


class System:
    """What is here already, and what is missing."""

    def __init__(self):
        self.installed = os.path.isdir(EXTENSION)
        self.version = self._version(EXTENSION) if self.installed else ''
        self.newest = self._version(f'{ROOT}/src/extension')
        self.dark = 'dark' in output('gsettings', 'get', 'org.gnome.desktop.interface', 'color-scheme')
        self.still = output('gsettings', 'get', 'org.gnome.desktop.interface', 'enable-animations') == 'false'
        self.snaps = shutil.which('snap') is not None
        self.snap = self.snaps and os.path.isdir(f'/snap/{SNAP}')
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
        """(title, detail, state) with state True, False or None for what is only a pity."""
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
        self.use = {'activate': True, 'others': True, 'snap': system.snap, 'restore': True, 'unsnap': system.snap}
        # How much of it: 'keep' for what is on already, or a preset, or 'pick' for the switches of the next page.
        self.amount = 'keep' if system.installed else 'essentials'
        self.use.update({part: part in system.parts if system.installed else part in settings.PRESETS['essentials']
                         for part in settings.PARTS})
        self.checks = []
        self.job = None
        self.removing = False
        self.note = ''
        self.over = False
        self.logout = False
        self.targets = []
        self.time = 0.0
        self.awake = 0.0
        # The highlight, the page that slides in, the light, the progress and one knob for every switch.
        self.highlight = [Spring() for _ in range(4)]
        self.slide = Spring(0, 220, 0.8)
        self.light = Spring(0 if system.dark else 1, 60, 1)
        self.progress = Spring(0, 40, 0.9)
        self.knobs = {name: Spring(float(on), 380, 0.6) for name, on in self.use.items()}
        self.placed = False

    # What the pages say. Rows are (kind, name, title, detail, action); buttons (title, action).

    def describe(self):
        return getattr(self, f'_{self.page}')()

    def _home(self):
        system = self.system
        state = f'Version {system.version} is installed.' if system.installed else 'Not installed yet.'
        rows = [('go', '', f'Update to {system.newest}' if system.installed and system.version != system.newest
                 else 'Install again' if system.installed else 'Install',
                 'Glass, blur, dock and liquid motion for GNOME 51', lambda: self.open('check'))]
        if system.installed:
            rows.append(('go', '', 'Remove', 'Take it off and get your old look back', lambda: self.open('remove')))
        rows.append(('go', '', 'Quit', 'Change nothing', self.quit))
        return 'Welcome', state, rows, []

    def _check(self):
        blocked = any(state is False for *_, state in self.checks)
        rows = [('state', state, title, detail, None) for title, detail, state in self.checks]
        buttons = [('Back', self.back), ('Check again', self.look)] if blocked else [('Back', self.back), ('Continue', lambda: self.open('style'))]
        summary = 'This computer can run it.' if not blocked else 'Something is missing.' if self.checks[0][2] else 'This theme needs GNOME 51.'
        return 'Is everything ready?', summary, rows, buttons

    def _style(self):
        rows = [('pick', self.dark, 'Dark', 'Smoky glass with light text', lambda: self.pick(True)),
                ('pick', not self.dark, 'Light', 'Clear glass with dark text', lambda: self.pick(False))]
        return 'Pick a style', 'The wizard shows it right away.', rows, [('Back', self.back), ('Continue', lambda: self.open('amount'))]

    def _amount(self):
        choices = [('glass', 'Just glass', 'Glass, blur and motion, next to the dock you have'),
                   ('essentials', 'Essentials', 'Also the dock, what is playing, and a tray for apps'),
                   ('everything', 'Everything', 'Also Dynamic Island, sensors, mixer, Focus, Bartender & more'),
                   ('pick', 'Let me pick', 'A switch for each of them')]
        if self.system.installed:
            choices.insert(0, ('keep', 'Keep what I have', 'Only updates it'))
        rows = [('pick', self.amount == name, title, detail, lambda name=name: self.choose(name)) for name, title, detail in choices]
        return 'How much do you want?', 'What is off costs nothing, and you can change it at any time.', rows, [
            ('Back', self.back), ('Continue', lambda: self.open('parts' if self.amount == 'pick' else 'options'))]

    def _parts(self):
        rows = [('switch', 'dock', 'Dock', 'Liquid, with your files', None),
                ('switch', 'media', 'Now playing', 'Top bar & lock screen', None),
                ('switch', 'island', 'Dynamic Island', 'Alerts, OSD, privacy & Drop Shelf', None),
                ('switch', 'tray', 'Tray', 'Background app icons', None),
                ('switch', 'bartender', 'Bartender', 'Collapse extra top bar icons', None),
                ('switch', 'vitals', 'Vitals', 'CPU, RAM, heat & network', None),
                ('switch', 'logo', 'Logo menu', 'Settings, recent files & power', None),
                ('switch', 'awake', 'Keep Awake', 'Keep screen awake toggle', None),
                ('switch', 'mixer', 'Audio mixer', 'Per-app volume in Sound Output', None),
                ('switch', 'focus', 'Focus mode', 'Work, Gaming & Deep Focus', None),
                ('switch', 'spotlight', 'Spotlight', 'Liquid glass launcher, calc & clipboard', None),
                ('switch', 'screenshot', 'Screenshot HUD', 'Floating drag-out preview & Pin to Screen', None),
                ('switch', 'tiling', 'Tiling Assistant', 'Liquid glass snap layouts, gaps & popup', None),
                ('switch', 'link', 'Meniscus Link', 'Phone sync, files, clipboard & Nautilus', None)]
        return 'Pick your parts', 'Space or Enter flips a switch.', rows, [
            ('Back', self.back), ('Continue', lambda: self.open('options'))]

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
        rows = [('switch', 'activate', 'Turn it on right away', 'Your settings are saved first, for when you remove it', None)]
        if self.use['activate']:
            found = self.found()
            if found:
                rows.append(('switch', 'others', 'Turn off what does the same', ', '.join(found), None))
        if self.system.snaps:
            rows.append(('switch', 'snap', 'Snap apps too', 'For the whole computer, so it asks for your password', None))
        return 'What should it do?', 'Space or Enter flips a switch.', rows, [('Back', self.back), ('Continue', lambda: self.open('review'))]

    def found(self):
        """Names of the extensions that the chosen parts would double."""
        return [title for name, title in settings.replaced(self.parts()).items() if name in self.system.enabled]

    def _review(self):
        names = {'dock': 'dock', 'media': 'media', 'island': 'Island', 'tray': 'tray',
                 'bartender': 'Bartender', 'vitals': 'vitals', 'logo': 'logo', 'awake': 'awake',
                 'mixer': 'mixer', 'focus': 'focus', 'spotlight': 'Spotlight',
                 'screenshot': 'Screenshot HUD', 'tiling': 'Tiling', 'link': 'Meniscus Link'}
        chosen = self.parts()
        parts_summary = (f'All {len(settings.PARTS)} modules (Glass + top bar & Quick Settings)'
                         if len(chosen) == len(settings.PARTS)
                         else ', '.join(['Glass', *(names.get(part, part) for part in chosen)]))
        style = 'Dark' if self.dark else 'Light'
        active = self.use['activate']
        font = any(title == 'SF Pro Display' and state for title, _, state in self.checks)
        rows = [('state', True, f'{style} theme for the Shell and GTK apps', 'Keeps your GTK 4 files', None),
                ('state', True, 'Glass Surfaces extension', parts_summary, None),
                ('state', active or None, 'Flatpak apps may read the theme' if active else 'Flatpak apps stay as they are',
                 'Read only' if active else 'Until you turn it on', None),
                ('state', active or None, 'Turned on' if active else 'Not turned on',
                 (f'Turns off {", ".join(self.found())}' if self.use['others'] and self.found() else 'Next to your other extensions')
                 + (', and sets the font' if font else '') if active
                 else ' '.join(['Later:', './settings.py', 'on', style.lower(), *self.parts_argument()]), None)]
        if self.use['snap']:
            rows.append(('state', True, 'Theme for Snap apps', 'Asks for your password before it starts', None))
        return 'Ready to install', 'Nothing has changed so far.', rows, [('Back', self.back), ('Install', self.install)]

    def _remove(self):
        rows = [('switch', 'restore', 'Bring back my old settings',
                 'Theme, extensions and dock from before' if self.system.saved else 'None were saved, so GNOME goes to its defaults', None)]
        if self.system.snap:
            rows.append(('switch', 'unsnap', 'Snap theme too', 'For the whole computer, so it asks for your password', None))
        return 'Remove Meniscus?', 'Deletes the theme and the extension. Your GTK 4 files come back.', rows, [('Keep it', self.back), ('Remove', self.remove)]

    def _run(self):
        job = self.job
        rows = [('step', state, title, '', None) for title, _, _, state in job.steps]
        if not job.done:
            return 'Removing' if self.removing else 'Installing', 'This takes less than a minute.', rows, []
        if job.failed:
            return 'That did not work', f'The whole story: {tilde(LOG)}', rows, [('Close', self.quit)]
        skipped = any(state == 'failed' for *_, state in job.steps)
        title = 'Removed' if self.removing else 'Installed'
        return title, 'Except for Snap apps, see ' + tilde(LOG) if skipped else 'Log out and back in to finish.', rows, [
            ('Later', self.quit), ('Log out…', self.leave)]

    # What happens.

    def open(self, page, back=False):
        if page == 'check':
            self.look()
        self.page = page
        self.placed = False
        self.slide.jump(-16 if back else 16)
        self.slide.target = 0
        self.focus = 0
        _, _, rows, buttons = self.describe()
        if all(row[0] == 'state' for row in rows):
            self.focus = len(rows) + len(buttons) - 1
        if page == 'style':
            self.focus = 0 if self.dark else 1
        if page == 'amount':
            self.focus = next(i for i, row in enumerate(rows) if row[1])
        if page == 'remove':
            # Enter alone must not delete anything.
            self.focus = len(rows)

    def back(self):
        before = {'check': 'home', 'remove': 'home', 'style': 'check', 'amount': 'style', 'parts': 'amount',
                  'options': 'parts' if self.amount == 'pick' else 'amount', 'review': 'options'}
        if self.page in before:
            self.open(before[self.page], back=True)

    def look(self):
        self.checks = self.system.checks()

    def pick(self, dark):
        if self.dark == dark:
            self.focus = len(self.describe()[2]) + 1
        self.dark = dark
        self.light.target = 0 if dark else 1

    def choose(self, amount):
        if self.amount == amount:
            self.focus = len(self.describe()[2]) + 1
        self.amount = amount

    def flip(self, name):
        self.use[name] = not self.use[name]
        self.knobs[name].target = float(self.use[name])

    def install(self):
        style = 'dark' if self.dark else 'light'
        steps = [('Build and copy the theme', ['./install.sh', style], False)]
        if self.use['activate']:
            steps.append(('Save your settings and turn it on',
                          ['./settings.py', 'on', style, '--font', *self.parts_argument()] + ([] if self.use['others'] else ['--keep-others']), False))
        self.begin(steps, ('Share it with Snap apps', ['./snap.sh', 'install'], True) if self.use['snap'] else None)

    def remove(self):
        steps = [('Remove the theme and the extension', ['./uninstall.sh'], False)]
        if self.use['restore']:
            steps.append(('Bring back your settings', ['./settings.py', 'off'], False))
        self.removing = True
        self.light.target = 0 if self.system.dark else 1
        self.begin(steps, ('Remove it from Snap apps', ['./snap.sh', 'remove'], True) if self.use['unsnap'] else None)

    def begin(self, steps, snap_step):
        if snap_step:
            # sudo asks on the plain terminal, so the password never passes through here.
            if self.terminal:
                self.terminal.leave()
                print('Snap themes are for the whole computer, so sudo needs your password.\n')
                allowed = subprocess.run(['sudo', '-v']).returncode == 0
                self.terminal.enter()
                if not allowed:
                    self.note = 'No password, so nothing was started.'
                    self.removing = False
                    return
            steps.append(snap_step)
        self.job = Job(steps)
        self.open('run')

    def quit(self):
        self.over = True

    def leave(self):
        self.over = self.logout = True

    # Input.

    @staticmethod
    def stops(rows, buttons):
        return [i for i, row in enumerate(rows) if row[0] in ('go', 'pick', 'switch')] + [len(rows) + i for i in range(len(buttons))]

    def handle(self, event):
        self.awake = 0.0
        _, _, rows, buttons = self.describe()
        busy = self.page == 'run' and not self.job.done
        stops = self.stops(rows, buttons)

        if busy or event == 'hangup':
            # Halfway through, the theme would be left in pieces.
            self.over = self.over or event == 'hangup' and not busy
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

    # Drawing.

    def advance(self, seconds):
        self.awake += seconds
        if not self.system.still and self.awake < 60:
            self.time += seconds
        if self.job:
            self.job.poll()
            self.progress.target = self.job.part
            if self.job.done and self.focus == 0:
                self.focus = len(self.job.steps)
        for spring in self.springs():
            spring.jump(spring.target) if self.system.still else spring.step(seconds)

    def springs(self):
        return [*self.highlight, self.slide, self.light, self.progress, *self.knobs.values()]

    def draw(self, canvas):
        light = clamp(self.light.value, 0, 1)
        ink, faint, tint = (mix(*pair, light) for pair in (INK, FAINT, TINT))
        canvas.sky(self.time + 40, light)
        self.targets = []
        if canvas.width < MIN_WIDTH or canvas.height < MIN_HEIGHT:
            text = f'Please make this window at least {MIN_WIDTH}×{MIN_HEIGHT}'
            canvas.write((canvas.width - len(text)) // 2, canvas.height // 2, text, ink, True)
            return

        width, height = min(CARD_WIDTH, canvas.width - 4), min(CARD_HEIGHT, canvas.height - 2)
        left, top = (canvas.width - width) // 2, (canvas.height - height) // 2
        # A shadow, then the card.
        canvas.glass(left - 1, top * 2 + 2, width + 2, height * 2, 7, (0, 0, 0), 0.28 - 0.18 * light)
        canvas.glass(left, top * 2, width, height * 2, 6, tint, 0.64, 0.5, lens=7)

        title, subtitle, rows, buttons = self.describe()
        # What is not chosen or not reached yet must stand out from white glass too.
        empty = mix((255, 255, 255), (70, 80, 104), light)
        inner, room = left + 5, width - 10
        self.draw_header(canvas, inner, top + 1, room, ink, faint, empty)
        shift = round(self.slide.value)
        fade = clamp(1 - abs(self.slide.value) / 16, 0, 1)
        canvas.write(inner + shift, top + 4, title, ink, True, fade)
        canvas.write(inner + shift, top + 5, short(subtitle, room), faint, False, fade)

        first, bottom = top + 8, top + height - 5
        avail = max(1, bottom - first)
        if self.page == 'parts' and len(rows) > avail:
            # Two-column switch grid keeps all 14+ toggles readable inside 78x24.
            cols = 2
            per_col = (len(rows) + cols - 1) // cols
            col_w = (room + 2) // cols
            tall = 1
            gap = 1 if per_col * 2 - 1 <= avail else 0
            places = [
                (inner - 2 + (i // per_col) * (col_w + 2), first + (i % per_col) * (tall + gap), col_w, tall)
                for i in range(len(rows))
            ]
        else:
            tall = 1 if self.page == 'run' or len(rows) * 2 > avail else 2
            gap = 1 if len(rows) * (tall + 1) - 1 <= avail else 0
            places = [(inner - 2, first + i * (tall + gap), room + 4, tall) for i in range(len(rows))]
        x = left + width - 5
        for title_, _ in reversed(buttons):
            x -= len(title_) + 6
            places.insert(len(rows), (x, bottom + 1, len(title_) + 6, 1))
            x -= 2

        self.draw_highlight(canvas, places, len(rows), shift, light)
        for i, (row, place) in enumerate(zip(rows, places)):
            self.draw_row(canvas, row, place, i, shift, fade, ink, faint, empty)
        for i, (title_, _) in enumerate(buttons):
            x, y, wide, _ = places[len(rows) + i]
            main = i == len(buttons) - 1
            focused = self.focus == len(rows) + i
            if main:
                canvas.glass(x, y * 2 - 1, wide, 4, 2, RED if title_ == 'Remove' else ACCENT, 0.95 if focused else 0.6 + 0.2 * light, 0.35)
            elif not focused:
                canvas.glass(x, y * 2 - 1, wide, 4, 2, (255, 255, 255), 0.08 + 0.2 * light, 0.2)
            canvas.write(x + 3, y, title_, (255, 255, 255) if main else ink, focused, fade)
            self.targets.append((x, y, wide, 1, len(rows) + i))

        if self.page == 'run':
            self.draw_progress(canvas, inner, first + len(rows) * (1 + gap) + 1, room, bottom, faint, light)
        hint = self.note or ('Please wait, stopping halfway would leave pieces behind' if self.page == 'run' and not self.job.done
                             else '↑↓ move   Enter choose   Esc back   q quit')
        canvas.write(left + (width - len(hint)) // 2, top + height - 2, hint, mix(ink, ACCENT, 0.5) if self.note else faint, bool(self.note))

    def draw_header(self, canvas, x, y, room, ink, faint, empty):
        # A drop of glass, and a dot for every step of the way.
        canvas.glass(x, y * 2, 4, 4, 2, ACCENT, 0.85, 0.7)
        canvas.write(x + 6, y, 'Meniscus', ink, True)
        canvas.write(x + 6, y + 1, 'for GNOME 51', faint)
        way = ['remove', 'run'] if self.page == 'remove' or self.removing else ['check', 'style', 'amount', 'options', 'review', 'run']
        if self.page == 'home':
            return
        at = x + room - len(way) * 3 - 3
        now = 'amount' if self.page == 'parts' else self.page
        for step in way:
            here, past = step == now, way.index(step) < way.index(now)
            wide = 5 if here else 2
            canvas.glass(at, y * 2 + 1, wide, 2, 1, ACCENT if here or past else empty, 0.95 if here else 0.5 if past else 0.25)
            at += wide + 1

    def draw_highlight(self, canvas, places, rows, shift, light):
        if self.focus >= len(places) or self.page == 'run' and self.focus < rows:
            self.placed = False
            return
        x, y, width, height = places[self.focus]
        target = (x, y * 2, width, 2) if height == 1 else (x, y * 2 - 1, width, height * 2 + 2)
        for spring, value in zip(self.highlight, target):
            spring.target = value
            if not self.placed:
                spring.jump(value)
        self.placed = True
        if self.focus < len(places) - 1:
            x, y, width, height = (spring.value for spring in self.highlight)
            radius = 1 if height <= 2 else 3
            canvas.glass(x + shift, y, width, height, radius, (255, 255, 255), 0.15 + 0.4 * light, 0.4)

    def draw_row(self, canvas, row, place, index, shift, fade, ink, faint, empty):
        kind, name, title, detail, _ = row
        x, y, width, height = place
        x += shift
        self.targets += [(place[0], y, width, height, index)] if kind in ('go', 'pick', 'switch') else []
        text = x + 2
        if kind in ('state', 'step'):
            mark, color = {True: ('✓', GREEN), 'done': ('✓', GREEN), None: ('!', ACCENT), False: ('✗', RED), 'failed': ('✗', RED),
                           'running': ('◐◓◑◒'[int(time.monotonic() * 8) % 4], ACCENT), 'waiting': ('·', faint)}[name]
            canvas.write(x + 2, y, mark, color if name == 'waiting' else mix(color, ink, 0.25), True, fade)
            text += 3
        elif kind == 'pick':
            canvas.glass(x + 2, y * 2, 3, 2, 1, ACCENT if name else empty, 0.95 if name else 0.3)
            text += 5
        elif kind == 'switch':
            knob = clamp(self.knobs[name].value, -0.15, 1.15)
            at = x + width - 9
            if height == 1:
                on = knob >= 0.5
                if width < 40:
                    canvas.write(x + width - 5, y, '●' if on else '○', ACCENT if on else faint, True, fade)
                    canvas.write(x + width - 4, y, 'ON' if on else 'OF', ink if on else faint, on, fade)
                    width -= 5
                else:
                    pill_text = '━━●' if on else '○━━'
                    canvas.write(at + 2, y, pill_text, ACCENT if on else faint, True, fade)
                    canvas.write(at + 6, y, 'ON' if on else 'OFF', ink if on else faint, on, fade)
                    width -= 10
            else:
                canvas.glass(at, y * 2 + 1, 7, 2, 1, mix((128, 134, 148), ACCENT, clamp(knob, 0, 1)), 0.9)
                canvas.glass(at + 4 * knob, y * 2 + 1, 3, 2, 1, (255, 255, 255), 0.97)
                width -= 10
        canvas.write(text, y, short(title, width - (text - x) - 2), faint if name == 'waiting' else ink, True, fade)
        if detail and not (kind == 'switch' and width < 36):
            if height == 1:
                # Too tight for a line of its own.
                y, text = y - 1, text + len(title) + 2
            canvas.write(text, y + 1, short(detail, width - (text - x) - 2), faint, False, fade)

    def draw_progress(self, canvas, x, y, room, bottom, faint, light):
        part = clamp(self.progress.value, 0, 1)
        canvas.glass(x, y * 2, room, 2, 1, (255, 255, 255), 0.12 + 0.3 * light)
        if part * room >= 1:
            canvas.glass(x, y * 2, part * room, 2, 1, RED if self.job.failed else ACCENT if part < 1 else GREEN, 0.95, 0.3)
        # What the scripts say is for people who run them by hand. Here it only helps after a failure.
        lines = max(0, min(6, bottom - y - 2)) if self.job.failed else 0
        for i, line in enumerate(self.job.lines[-lines:] if lines else []):
            canvas.write(x, y + 2 + i, short(line, room), faint)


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
    try:
        last = time.monotonic()
        while not wizard.over:
            canvas = Canvas(*shutil.get_terminal_size())
            wizard.draw(canvas)
            terminal.show(canvas)
            lively = any(spring.moving for spring in wizard.springs()) or wizard.page == 'run' and not wizard.job.done
            asleep = wizard.system.still or wizard.awake > 60
            wait = 1 / 40 if lively else 0.25 if asleep else 1 / 12
            if select.select([sys.stdin], [], [], wait)[0]:
                for event in terminal.events():
                    wizard.handle(event)
            now = time.monotonic()
            wizard.advance(now - last)
            last = now
    finally:
        terminal.leave()

    if wizard.logout:
        # GNOME asks once more, so open work is safe.
        subprocess.run(['gnome-session-quit', '--logout'])
    elif wizard.job and wizard.job.done and not wizard.job.failed:
        print('Done. Log out and back in to finish.')
    sys.exit(1 if wizard.job and wizard.job.failed else 0)


if __name__ == '__main__':
    main()
