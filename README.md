# Samvivan Glass

A liquid glass theme for GNOME 51, based on [MacTahoe](https://github.com/vinceliuice/MacTahoe-gtk-theme) and matching [samvivan-gnome-widget](https://github.com/SamVivan1/samvivan-gnome-widget).

![The calendar in dark and light style](docs/preview.png)

- **Theme**: GNOME Shell, GTK 3 and GTK 4/libadwaita, light and dark. Uses the system accent color.
- **Glass Surfaces extension**: blur, light-bending edges and a lit rim behind quick settings, the calendar, menus, notifications, OSDs and the dash. CSS alone cannot do this. Without the extension, and under High Contrast, these surfaces are solid.

![The dock below the pointer, and rising from the screen edge](docs/dock.png)

- **Liquid dock**: the Shell's own dash (favorites, running apps, app menus, drag and drop) floating on the desktop, plus Downloads, mounted drives, Trash and the app grid.
  - It rises from the screen edge as one drop, then spreads out while the icons well up.
  - A drop of glass follows the pointer, stretches with its speed and melts into the dock. Icons grow around it on springs.
  - It leaves when a window needs the space. Rest the pointer on the bottom edge to bring it back.
  - Icons show the number of notifications. Downloads lists the latest files, and a right click ejects a drive.
  - Icon size, magnification and each of these can be changed in the extension's settings.
  - With Reduced Motion or animations off, it simply appears and stays still.

## Install

Needs `sassc`, `zip`, `glib-compile-schemas` and the User Themes extension.

```bash
./install.sh
```

It follows the system color scheme; pass `dark` or `light` to choose. Then log out and back in, and run the commands it prints. `./uninstall.sh` removes everything and restores the GTK 4 files that were there before.

libadwaita apps read one fixed stylesheet, so run the installer again after switching between light and dark.

## Limits

- The dock sits at the bottom of the primary monitor, and always makes way for windows.
- Other dock extensions do not get the glass. Turn them off, or there will be two docks.
- App windows get the colors and the lit outline, but no refraction.
- Popup blur from Blur my Shell stacks with this one: turn one of them off.
- The glass is not shown on the lock screen, because it would reveal the windows behind it.

## Development

```bash
node --test tests/liquid.test.mjs   # motion of the dock
./build.sh              # compile into build/
tests/install.sh        # install, reinstall and uninstall in a throwaway home
tests/shell.sh Dark     # open every surface in a headless Shell, screenshots in build/test-Dark
tests/shell.sh Light
GLASS_TEST_APP=gnome-calculator tests/shell.sh Dark   # also click, drag, dodge and fullscreen
```

## Credits

Theme sources and assets come from MacTahoe by vinceliuice, MIT licensed, see [COPYING](COPYING). Some Sass files carry their own LGPL notice from upstream. The lens shader comes from samvivan-gnome-widget. The dock is inspired by [Dash2Dock Lite](https://github.com/icedman/dash2dock-lite) but shares no code with it. The preview uses the wallpaper "Derwentwater" by mendhak, shipped with Ubuntu.
