# Samvivan Glass

A liquid glass theme for GNOME 51: see-through windows, menus and controls that bend the light behind them, a dock that flows, and motion on springs.

![The panel of the clock with an open stack of notifications, dark and light](docs/preview.png)

```bash
git clone https://github.com/SamVivan1/samvivan-glass-theme.git
cd samvivan-glass-theme
./install.sh
```

Then log out and back in. That is all; the rest of this page is for when you want to know more.

[Highlights](#highlights) · [Install](#install) · [Using it](#using-it) · [Settings](#settings) · [Update and remove](#update-and-remove) · [Troubleshooting](#troubleshooting) · [Limits](#limits) · [Development](#development)

## Highlights

| | |
| --- | --- |
| **Glass everywhere** | Quick Settings, the panel of the clock, notifications, menus, dialogs, app folders, the Alt+Tab switcher and app windows blur and refract what is behind them |
| **Liquid dock** | Rises from the bottom, left or right edge as a drop, on one monitor or on all, and a drop of glass follows your pointer |
| **Magic lamp** | Minimized windows are poured into their icon in the dock, and come out of it again |
| **Motion on springs** | What you press gives and swings back. Lists come in one by one, like a waterfall |
| **Depth** | Open an app folder and everything behind it draws back and out of focus |
| **Blurred backgrounds** | The overview, the app grid and the top bar, in place of Blur my Shell |
| **Every kind of app** | GTK 2, 3, 4 and libadwaita, also as Flatpak and Snap, in dark and light, with your accent color |
| **Considerate** | Solid under High Contrast, still with Reduced Motion or without animations, and easier on the graphics card when on battery |

![Files, Settings, a GTK 3 app and Text Editor on glass, dark and light](docs/windows.png)

![The overview over a blurred wallpaper, dark and light](docs/overview.png)

![The dock below the pointer, and rising from the screen edge](docs/dock.png)

![A window going into the dock, and coming out of it](docs/lamp.png)

## Install

You need GNOME 51, a few build tools and the User Themes extension. On any other GNOME version the installer stops before it changes anything. On Ubuntu:

```bash
sudo apt install sassc zip python3 dconf-cli libglib2.0-bin libglib2.0-dev-bin gnome-shell-extension-user-theme
```

Now start the installer in a terminal, as yourself and without `sudo`:

```bash
./install.sh
```

![The installer checks the computer and lets you pick a style](docs/wizard.png)

1. **Is everything ready?** It checks your computer, and names the command for whatever is missing.
2. **Pick a style**: dark or light. The installer shows it right away.
3. **What should it do?**
   - *Turn it on right away* saves your current settings first, so that removing the theme brings them back. Without it the files are only copied, and your apps look the same as before.
     It also makes SF Pro Display the font of the system, in the size you had, if that font is installed. The theme does not include it: it belongs to Apple, whose license does not allow passing it on. Without it your font stays.
   - *Replace other docks and blurs* turns off Ubuntu Dock, Dash to Dock, Dash2Dock Lite and Blur my Shell. Leave it on, or you get two docks and blur on top of blur.
   - *Snap apps too* asks for your password, because Snaps are shared by the whole computer.
4. **Ready to install** lists what will happen. Nothing has changed until you choose *Install*.
5. **Log out and back in.** The Shell only finds new extensions when it starts. Until then app windows are solid, and turn to glass with the next login.

Move with the arrow keys or the mouse, choose with Enter, go back with Esc and leave with `q`.

### Without questions

```bash
./install.sh dark
```

Or `light`. This only copies the files; your apps look the same as before. To save your settings and turn everything on:

```bash
./settings.py on dark
```

Add `--keep-others` to leave other docks and Blur my Shell on, and `--font` for SF Pro Display. Then log out and back in.

### In another account first

```bash
./trial.sh USER
```

Log that account out before. Yours stays as it is, and `./trial.sh USER off` takes everything back.

## Using it

### Dock

| To | Do this |
| --- | --- |
| Open an app, or bring its windows back | Click its icon |
| Open another window of it | Middle-click its icon |
| See its windows and actions | Right-click its icon |
| Rearrange the apps | Drag an icon along the dock |
| Pin an app | Drag it from the app grid to the dock |
| Bring the dock back when a window covers its place | Rest the pointer on that edge of the screen |
| Open one of your latest downloads | Click Downloads |
| Eject a drive | Right-click it |
| See all apps | Click the grid at the end |

A number on an icon counts the notifications of that app.

### Notifications

Click the clock. Notifications of one app lie in a stack: click it to deal them out, and use the button next to the name of the app to fold them again.

### Dark and light

Switch with *Dark Style* in Quick Settings. Everything follows at once: the Shell, libadwaita apps and older ones. A theme that you picked elsewhere stays as it is.

### On battery

Without a charger, windows show the blurred wallpaper through their glass and no longer the windows behind them. That halves what the glass costs, and you will hardly see it. *Save power* in the settings makes this permanent, or turns it off.

### Less motion

*Settings → Accessibility → Seeing → Reduced Motion* stops the springs, the waterfall, the magic lamp and the drawing back behind folders. High Contrast, in the same place, makes everything solid.

## Settings

```bash
gnome-extensions prefs glass-surfaces@samvivan
```

| Group | What you can change |
| --- | --- |
| **General** | Follow Dark Style, and when to save power |
| **Blur** | Blur behind the overview, its strength and brightness, and blur behind the top bar |
| **Dock** | The dock itself, its edge of the screen, one on every monitor, icon size, growth below the pointer, notification badges |
| **Items** | Downloads, mounted drives and Trash |
| **Motion** | How far the springs swing, and whether there is a waterfall, a magic lamp and depth behind folders |

Changes show at once.

![The dock at the left edge, and a window going into the dock at the right edge](docs/sides.png)

## Update and remove

To update, get the latest version and install it over the old one. Your settings stay. If something else changed `~/.config/gtk-4.0/gtk.css` in the meantime, it is kept as `gtk.css.changed`.

```bash
git pull
./install.sh
```

To remove, run `./install.sh` and choose *Remove*. It brings back the theme, extensions and dock you had before. `./uninstall.sh` removes the files without asking, but leaves your settings alone.

## Troubleshooting

| What you see | What helps |
| --- | --- |
| Windows are solid, without glass | The extension is not running. Log out and back in, then `gnome-extensions enable glass-surfaces@samvivan` and restart the app |
| Windows are see-through but not blurred, and hard to read | The extension stopped while these apps were open. Restart them |
| Nothing changed after an update | Log out and back in. The Shell keeps the old extension until then |
| Two docks, or too much blur | Turn off the other extension, or run `./install.sh` with *Replace other docks and blurs* on |
| The Shell kept its old look | The User Themes extension is missing or off |
| A Snap kept its old look | Run `./snap.sh install`, then restart the app. Needed again after every new Snap and every update of the theme |
| One app stays solid | It draws its own interface. See [what reaches which app](#what-reaches-which-app) |
| The installer stopped | Its log is in `~/.cache/samvivan-glass-wizard.log` |
| The installer says it needs GNOME 51 | The glass does not load on other versions. After an upgrade of GNOME you can still remove the theme, with `./install.sh` or `./uninstall.sh` |

### What reaches which app

| Apps | How they get the theme |
| --- | --- |
| GTK 2, GTK 3, plain GTK 4 | By name from `~/.themes`. The extension switches to the see-through one, whose name ends in `-Clear` |
| libadwaita | `~/.config/gtk-4.0/gtk.css`, which follows light and dark by itself (GTK before 4.20 keeps the variant you installed) |
| Flatpak | The same two folders. The installer adds read access for all your Flatpaks, and the uninstaller takes back only that |
| Snap, libadwaita | The same `gtk.css`, which has its images inside because Snaps may not read other files there |
| Snap, GTK 3 | A theme Snap packed on your computer: `./snap.sh install`. It asks for your password |
| Qt | Only the colors, fonts and dialogs that Qt's own GTK platform plugin passes on |

`./snap.sh remove` takes the theme for Snaps away.

## Limits

- The dock always makes way for windows; it cannot reserve room for itself.
- Apps that draw their own interface (Electron, Flutter, most games) only follow light and dark, if at all.
- GTK 2 buttons and menus look best with `gtk2-engines-murrine` and `gtk2-engines-pixbuf` installed. This variant has not been seen on a real GTK 2 app yet.
- App windows are see-through only while the extension runs, because it blurs what is behind them. After turning it off, or on a GNOME version it does not support, apps you open are solid. GTK 4 apps that were already open keep their see-through windows until you restart them.
- If the extension is turned off while the screen is locked, over SSH for example, apps stay see-through until the next login.
- Apps that paint a solid background (browsers, Electron, games) stay solid and cost nothing. Toasts, the status bar of Files and GTK 3 popovers are nearly solid, because blur does not reach them.
- Moving a window over three others at 1600x1000 takes about 40% of a Radeon 760M, 27% when saving power, and 17% without glass. A still desktop takes none.
- Only GNOME 51 is supported and tested.
- The lock screen keeps the blur that GNOME itself puts there.
- The glass is not shown on the lock screen, because it would reveal the windows behind it.

## Development

```bash
node --test tests/liquid.test.mjs   # motion of the dock
./build.sh              # compile into build/
tests/install.sh        # install, reinstall and uninstall in a throwaway home
tests/trial.sh          # the same for a trial in another account
tests/wizard.py         # the same by pressing the keys of the wizard
tests/readable.sh Dark  # apps with the extension off, missing or refused, screenshots in build-readable/Dark
tests/shell.sh Dark     # open every surface in a headless Shell, screenshots in build/test-Dark
tests/shell.sh Light
GLASS_TEST_APP=gnome-calculator tests/shell.sh Dark   # also click, drag, dodge and fullscreen
GLASS_TEST_BLUR=1 GLASS_TEST_APP=gnome-calculator tests/shell.sh Dark   # blurred backgrounds, folders, switcher, dialogs
GLASS_TEST_WINDOWS=1 tests/shell.sh Dark              # glass behind real app windows, and its GPU time
GLASS_TEST_SIDES=1 GLASS_TEST_MONITORS=2 tests/shell.sh Dark   # the dock at the other edges and on every monitor
```

GitHub builds, installs and removes every push to `main` and every pull request too, but does not open the Shell. To release, set `version-name` in `src/extension/metadata.json` and push a tag with the same number, such as `v0.12.0`: the downloads are made from it.

## Credits

Theme sources and assets come from MacTahoe by vinceliuice, MIT licensed, see [COPYING](COPYING). The Sass of the Shell theme started out as that of GNOME Shell, copyright 2009, 2015 Red Hat, Inc. and 2009 Intel Corporation, under the GNU Lesser General Public License, version 2.1: see the notice in [_common.scss](src/theme/sass/gnome-shell/_common.scss) and the license in [COPYING.LGPL-2.1](COPYING.LGPL-2.1). The lens shader comes from samvivan-gnome-widget. The dock is inspired by [Dash2Dock Lite](https://github.com/icedman/dash2dock-lite) but shares no code with it, and neither does the magic lamp with [Compiz alike magic lamp effect](https://github.com/hermes83/compiz-alike-magic-lamp-effect). The preview uses the wallpaper "Derwentwater" by mendhak, shipped with Ubuntu.
