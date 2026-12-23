# Top bar, part 1: implementation plan

**Goal:** a capsule in the top bar that melts into a card, window animation Pop with a bouncing dock icon, the logo menu and *Keep awake*.

**Architecture:** every module is a class with `constructor(settings, path)` and `destroy()`, loaded by `modules.js` only when its switch is on. Cards are ordinary `PopupMenu`s, so keyboard, focus and clicks outside stay the Shell's; only their opening is replaced by a spring that shapes the existing `GlassPane`.

**Tech stack:** GJS, Clutter, St, GNOME Shell 51.

**Spec:** [2026-12-23-top-bar-design.md](../specs/2026-12-23-top-bar-design.md), steps 2 to 4.

## Global constraints

- GNOME 51 only. Own code, nothing copied: the repo is MIT.
- A module that is off is not loaded: no timers, no D-Bus. New modules are off by default.
- An error in one module is logged and only turns off that module.
- Reduced Motion only fades. High Contrast has no glass, and menus open the way GNOME opens them.

## Moved to part 2

The shrink rules. A logo cannot shrink, so the first thing to use them is the media capsule.

## Review focus

- Closing a card, or a window, while it is still opening: no jump, nothing left behind.
- A settings change or lock while a card is open: the extension rebuilds itself without errors.
- An app that never opens a window: its icon stops bouncing.
- A computer without some apps, or without a session manager: those rows are gone, *Keep awake* switches itself back.
- Force quit asks first, because unsaved work is lost.

## Tasks

1. **Capsule and modules** (`capsule.js`, `modules.js`, `extension.js`). `Capsule extends PanelMenu.Button`, content goes in `capsule.card`, a `PopupMenuSection`. `extension.js` gives the glass of a card room to change shape through `boxPointer.glassMargin`. Test: `GLASS_TEST_BAR=1 tests/shell.sh`, the card starts at the capsule, ends on its full size, and turns back halfway.
2. **Pop** (`pop.js`, `dock.js`, `liquid.js`). Key `window-pop`, on by default: it replaces a bounce that is there now. Open from 92% on a spring, close to 95% in 150 ms, dialogs from 96%. `hop(time, period)` for the dock, tested in `tests/liquid.test.mjs`. Steps aside for Burn My Windows.
3. **Logo** (`logo.js`). Keys `show-logo`, `logo-icon` (`theme`, `distro`, `file`), `logo-file`.
4. **Keep awake** (`awake.js`, `icons/cup-symbolic.svg`). Key `show-awake`. Inhibits idle at the session manager. Stays on across a settings change, ends with the lock screen and comes back after it.
5. **Settings** (`prefs.js`, the schema) and the full existing test suite.
