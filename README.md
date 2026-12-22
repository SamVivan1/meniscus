# Samvivan Glass

A liquid glass theme for GNOME 51, based on [MacTahoe](https://github.com/vinceliuice/MacTahoe-gtk-theme) and matching [samvivan-gnome-widget](https://github.com/SamVivan1/samvivan-gnome-widget).

![The calendar in dark and light style](docs/preview.png)

- **Theme**: GNOME Shell, GTK 2, GTK 3 and GTK 4/libadwaita, light and dark, in Flatpaks and Snaps too. Uses the system accent color.
- **Glass Surfaces extension**: blur, light-bending edges and a lit rim behind quick settings, the calendar, menus, notifications, OSDs and the dash. CSS alone cannot do this. Without the extension, and under High Contrast, these surfaces are solid.

![Files, Settings, a GTK 3 app and Text Editor on glass, dark and light](docs/windows.png)

- **Glass app windows**: the same glass behind GTK 3, GTK 4 and libadwaita windows and their menus, with the wallpaper and the windows below showing through. The part you read stays denser than the sidebar and the title bar. High Contrast makes them solid and outlines the controls.
- **Glass Quick Settings**: every toggle, round button, slider and submenu is a pane of its own; what is on is accent-colored glass.
- **Glass inside the windows**: title bars, path bars, sidebars, cards, lists, buttons and entries have a sheen and a lit rim. Dialogs inside a window blur what is below them, with GTK 4.22 or later.
- **Liquid motion** everywhere: menus, notifications, OSDs and dialogs swell open and their glass bulges, windows stretch while dragged and bounce when they arrive. Every control of the Shell is on springs: what is pressed gives, leans after the pointer and shoves its neighbours, sliders stretch, and menus, submenus, dialogs, search results and the app grid pour their contents out. Inside apps, buttons, switches, sliders, checks, cards, tabs, rows and menus do the same; GTK 3 can only move the icons in them. Lists come in one by one, like a waterfall. Minimized windows are poured into their icon in the dock like out of a magic lamp. Off with Reduced Motion or without animations.

![The overview over a blurred wallpaper, dark and light](docs/overview.png)

- **Blurred backgrounds**, in place of Blur my Shell: the overview, the app grid, search and the gap between sliding workspaces show the blurred wallpaper of each monitor instead of grey, and the top bar blurs what is behind it. Strength, brightness and both switches are in the settings of the extension.
- **Glass** also behind open app folders, the Alt+Tab switcher, dialogs and the screenshot panel.


![The dock below the pointer, and rising from the screen edge](docs/dock.png)

- **Liquid dock**: the Shell's own dash (favorites, running apps, app menus, drag and drop) floating on the desktop, plus Downloads, mounted drives, Trash and the app grid.
  - It rises from the screen edge as one drop, then spreads out while the icons well up.
  - A drop of glass follows the pointer, stretches with its speed and melts into the dock. Icons grow around it on springs.
  - It leaves when a window needs the space. Rest the pointer on the bottom edge to bring it back.
  - Icons show the number of notifications. Downloads lists the latest files, and a right click ejects a drive.
  - Icon size, magnification and each of these can be changed in the extension's settings.
  - With Reduced Motion or animations off, it simply appears and stays still.

## Install

Needs `sassc`, `zip`, `python3`, `glib-compile-schemas` and the User Themes extension.

```bash
./wizard.py
```

The wizard checks what is missing, shows the style you pick, saves your settings, installs and turns everything on. Run it again to update or remove the theme; removing brings your old settings back. Afterwards, log out and back in. It works with the keyboard and the mouse, and stays still when animations are off.

Without questions:

```bash
./install.sh
```

It follows the system color scheme; pass `dark` or `light` to choose. Then log out and back in, and run the commands it prints. `./uninstall.sh` removes everything and restores the GTK 4 files that were there before.

To try it in another account first, run `./trial.sh USER` while that account is logged out. `./trial.sh USER off` puts its settings back.

### What reaches which app

| Apps | How they get the theme |
| --- | --- |
| GTK 2, GTK 3, plain GTK 4 | By name from `~/.themes` |
| libadwaita | `~/.config/gtk-4.0/gtk.css`, which follows light and dark by itself (GTK before 4.20 keeps the variant you installed) |
| Flatpak | The same two folders. The installer adds read access for all your Flatpaks, and the uninstaller takes back only that |
| Snap, libadwaita | The same `gtk.css`, which has its images inside because Snaps may not read other files there |
| Snap, GTK 3 | A theme Snap packed on your computer: `./snap.sh install`. It asks for your password |
| Qt | Only the colors, fonts and dialogs that Qt's own GTK platform plugin passes on |

Run `./snap.sh install` again after installing a new Snap or changing the theme. `./snap.sh remove` takes it away.

## Limits

- The dock sits at the bottom of the primary monitor, and always makes way for windows.
- Other dock extensions do not get the glass. Turn them off, or there will be two docks.
- Apps that draw their own interface (Electron, Flutter, most games) only follow light and dark, if at all.
- GTK 2 buttons and menus look best with `gtk2-engines-murrine` and `gtk2-engines-pixbuf` installed. This variant has not been seen on a real GTK 2 app yet.
- The theme leaves app windows see-through and counts on the extension to blur what is behind them. With only the theme, they are hard to read.
- Apps that paint a solid background (browsers, Electron, games) stay solid and cost nothing. Toasts, the status bar of Files and GTK 3 popovers are nearly solid, because blur does not reach them.
- Moving a window over three others at 1600x1000 takes about 20% of a Radeon 760M, against 8% without glass. A still desktop takes none.
- Do not run Blur my Shell next to this: the effects stack. The lock screen keeps the blur that GNOME itself puts there.
- The glass is not shown on the lock screen, because it would reveal the windows behind it.

## Development

```bash
node --test tests/liquid.test.mjs   # motion of the dock
./build.sh              # compile into build/
tests/install.sh        # install, reinstall and uninstall in a throwaway home
tests/trial.sh          # the same for a trial in another account
tests/shell.sh Dark     # open every surface in a headless Shell, screenshots in build/test-Dark
tests/shell.sh Light
GLASS_TEST_APP=gnome-calculator tests/shell.sh Dark   # also click, drag, dodge and fullscreen
GLASS_TEST_BLUR=1 GLASS_TEST_APP=gnome-calculator tests/shell.sh Dark   # blurred backgrounds, folders, switcher, dialogs
GLASS_TEST_WINDOWS=1 tests/shell.sh Dark              # glass behind real app windows, and its GPU time
```

## Credits

Theme sources and assets come from MacTahoe by vinceliuice, MIT licensed, see [COPYING](COPYING). Some Sass files carry their own LGPL notice from upstream. The lens shader comes from samvivan-gnome-widget. The dock is inspired by [Dash2Dock Lite](https://github.com/icedman/dash2dock-lite) but shares no code with it, and neither does the magic lamp with [Compiz alike magic lamp effect](https://github.com/hermes83/compiz-alike-magic-lamp-effect). The preview uses the wallpaper "Derwentwater" by mendhak, shipped with Ubuntu.
