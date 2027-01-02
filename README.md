# Meniscus

A liquid glass theme for GNOME 51: see-through windows, menus and controls that bend the light behind them, a dock that flows, a top bar that opens like a drop, and motion on springs.

![The top bar in pills of glass, with the cards of the music and the vitals, dark and light](docs/topbar.png)

```bash
git clone https://github.com/SamVivan1/meniscus.git
cd meniscus
./install.sh
```

Then log out and back in. That is all; the rest of this page is for when you want to know more.

[Highlights](#highlights) · [Install](#install) · [Using it](#using-it) · [Settings](#settings) · [Update and remove](#update-and-remove) · [Troubleshooting](#troubleshooting) · [Limits](#limits) · [Development](#development)

## Highlights

| | |
| --- | --- |
| **Glass everywhere** | Quick Settings, the panel of the clock, notifications, menus, dialogs, app folders, the Alt+Tab switcher and app windows blur and refract what is behind them |
| **Lock screen, GDM & Plymouth** | Privacy-safe live liquid glass on the lock screen, optional standalone GDM 51 login screen theme, and optional minimal fluid Plymouth boot animation (`hi` → Meniscus Lens, Fold-to-Dot shutdown, 360° Orbit reboot, and progress bar updates) — all selectable directly inside `./install.sh` |
| **Liquid dock** | Rises from the bottom, left or right edge as a drop, on one monitor or on all, and a drop of glass follows your pointer |
| **Top bar, if you want it** | What is playing with its lyrics, the icons of background apps, the vitals of your computer and a logo menu, in one glass style. When it gets crowded they shrink, so your battery stays readable |
| **Magic lamp** | Minimized windows are poured into their icon in the dock, and come out of it again |
| **Motion on springs** | Windows open and close on a spring. What you press gives and swings back. Lists come in one by one, like a waterfall, and one highlight glides over them, also in the sidebars and menus of GTK 4 apps |
| **Depth** | Open an app folder and everything behind it draws back and out of focus |
| **Blurred backgrounds** | The overview, the app grid and, if you like, a strip behind the top bar, in place of Blur my Shell |
| **Every kind of app** | GTK 2, 3, 4 and libadwaita, also as Flatpak and Snap, in dark and light, with your accent color |
| **Considerate** | Solid under High Contrast, still with Reduced Motion or without animations, and can spare the graphics card when you choose to save power |

![The panel of the clock with an open stack of notifications, dark and light](docs/preview.png)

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
3. **How much do you want?** What you leave out is not loaded and costs nothing, and you can change it later in the settings.
   - *Just glass*: glass, blur and motion, next to the dock you have.
   - *Essentials*: also the dock, what is playing, a tray for apps in the background, and Meniscus Link.
   - *Everything*: all 14 modules (including Dynamic Island, Spotlight, Tiling Assistant, Screenshot Tools, App Mixer, Focus Mode, Bartender, Panel Gestures, vitals, the logo menu, and *Keep Awake*).
   - *Let me pick*: a switch for each of them.
   - *Keep what I have*, when you update: nothing new appears.
4. **What should it do?**
   - *Turn it on right away* saves your current settings first, so that removing the theme brings them back. Without it the files are only copied, and your apps look the same as before.
     It also makes SF Pro Display the font of the system, in the size you had, if that font is installed. The theme does not include it: it belongs to Apple, whose license does not allow passing it on. Without it your font stays.
   - *Turn off what does the same* turns off the extensions that your choice replaces, and names them. Leave it on, or you get two docks and blur on top of blur. Some of what you chose in Vitals, Media Controller, Status Tray and Logo Menu is copied once. The extensions themselves stay installed, and come back when you remove the theme.
   - *GDM login screen* (optional) installs the frosted liquid glass GDM 51 theme.
   - *Plymouth boot animation* (optional) installs the minimal fluid boot splash and automatically backs up your previous Plymouth theme.
   - *Snap apps too* (optional) installs the system-wide Snap theme.
   If you pick any of the optional system-wide extras, the wizard asks for your password once before running them.
5. **Ready to install** lists what will happen. Nothing has changed until you choose *Install*.
6. **Log out and back in.** The Shell only finds new extensions when it starts. Until then app windows are solid, and turn to glass with the next login.

Move with the arrow keys or the mouse, choose with Enter, go back with Esc and leave with `q`.

### Without questions

```bash
./install.sh dark
```

Or `light`. This only copies the files; your apps look the same as before. To save your settings and turn everything on:

```bash
./settings.py on dark
```

Add `--parts essentials` to choose how much you want (`glass`, `everything`, or a list such as `dock,media,vitals,spotlight,tiling,link`), `--glass-style mac` (or `clear`), `--keep-others` to leave extensions on that do the same, and `--font` for SF Pro Display. Then log out and back in.

### In another account first

```bash
./trial.sh USER
```

Add `on everything` for every part of the top bar as well. Log that account out before. Yours stays as it is, and `./trial.sh USER off` takes everything back.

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

### Top bar and desktop modules

Everything in the top bar sits in a pill of glass. The 14 modules below are off by default (except the dock) and lazy-loaded only when enabled, so turning a module off costs nothing. A click on any top bar pill opens its card.

Once you use one of the bar modules, the button with the workspaces makes way. The Super key still opens the overview, and *Hide the workspace button* in the settings brings it back.

| Part | What it does |
| --- | --- |
| **Now playing** | The bars follow what the computer plays, with `pw-record` of PipeWire: never the microphone, and only while they are on screen. Previous, play and next appear below the pointer, and scrolling changes the volume. The card has the position, shuffle, repeat, the output and lyrics. It is on the lock screen too, and takes the place of the players in the panel of the clock |
| **Dynamic Island** | Live pill around the clock for Bluetooth, power, drive, and audio events, OSDs, privacy dots, timers, notifications, a quick-share shelf, and IR Face ID (`ir-hello`) animations for `sudo`, Polkit, and the lock screen |
| **Bartender** | Collapses extra third-party top bar icons behind an expanding glass pill with optional auto-hide |
| **Background apps** | Click an icon to open its app, right-click for its menu. In the card, drag icons to sort them, or to the top to keep them in the top bar |
| **Vitals** | Processor, graphics, memory, temperature, fans, network, storage, battery, voltage and system. Click a tile for all of its sensors, and a sensor to pin it to the top bar |
| **Logo menu** | Settings, recent files, force quit and power. Your logo stays on the lock screen |
| **Keep Awake** | A button in Quick Settings that keeps the screen on. A cup in the top bar reminds you |
| **App Mixer** | Per-application volume controls inside the Quick Settings Sound Output drill-down page |
| **Focus Mode** | Quick Settings focus profiles to mute notifications, hide badges, or enable frugal glass |
| **Meniscus Link** | Built-in KDE Connect v7/v8 companion over your local network with pinned TLS, clipboard sync, file/URL sharing, notifications, remote input, media/volume control, SFTP mounting, and Nautilus menu integration |
| **Spotlight** | Command palette launcher for apps, windows, math, units, colors, dates, emoji, clipboard history, files, snippets, web bangs, and shell commands |
| **Screenshot Tools** | Floating glass HUD for recent captures with quick copy, edit, open, and pinned overlays |
| **Tiling Assistant** | Edge snapping and keyboard tiling (halves, quarters, portrait top/bottom splits, synced neighbor resize, gaps, and layout picker) |
| **Panel Gestures** | Scroll and gesture shortcuts on the top bar |

Two things ask the internet, and both are off until you turn them on: *Lyrics from the internet* sends the title, artist, album and length to lrclib.net, and *Public address* asks api.ipify.org. Lyrics that come with the player or lie next to the file as `.lrc` need neither. When **Meniscus Link** is enabled, it communicates strictly over your local network using pinned TLS certificates.

### Notifications

Click the clock. Notifications of one app lie in a stack: click it to deal them out, and use the button next to the name of the app to fold them again.

### Dark and light

Switch with *Dark Style* in Quick Settings. Everything follows at once: the Shell, libadwaita apps and older ones. A theme that you picked elsewhere stays as it is.

### Saving power and glass style

*Glass style* picks between `clear` (fully transparent glass windows) and `mac` (clear floating chrome and sidebars with solid app content).

*Save power* in the settings can show only the blurred wallpaper through window glass, without the windows behind them. That asks less of the graphics card. It is off by default; choose *On battery* to do it whenever the charger is out, or *Always*. You can also let Meniscus follow GNOME Power Saver automatically (`auto-power-saver`) with `power-saver-mode` set to `full`, `saver`, or `ultra`.

### Less motion

*Settings → Accessibility → Seeing → Reduced Motion* stops the springs, the waterfall, the magic lamp and the drawing back behind folders. High Contrast, in the same place, makes everything solid.

## Settings

```bash
gnome-extensions prefs glass-surfaces@samvivan
```

| Page | What you can change |
| --- | --- |
| **Glass: General** | Follow Dark Style, and whether and when to save power |
| **Glass: Blur** | Blur behind the overview, its strength and brightness, and a blurred strip behind all of the top bar |
| **Dock: Dock** | The dock itself, its edge of the screen, one on every monitor, icon size, growth below the pointer, notification badges |
| **Dock: Items** | Downloads, mounted drives and Trash |
| **Glass: Motion** | How far the springs swing, and whether there is a waterfall, a window pop, a magic lamp and depth behind folders |
| **Top bar** | Glass pills, the workspace button, and a switch for each part. Click its row for the rest: the picture of the logo, lyrics, and the units, sensors and colors of vitals |

Changes show at once.

![The dock at the left edge, and a window going into the dock at the right edge](docs/sides.png)

### GDM login screen

Extensions cannot run on the GDM login screen, so Meniscus ships a standalone `gdm-theme.gresource` bundle styled with frosted liquid glass, luminous rims, and a blurred radial-vignette backdrop. By default it also hides the distro watermark logo at the bottom of the login screen (pass `--keep-logo` to keep it). You can enable it right inside `./install.sh`, or run `./gdm.sh` directly (asks for your password):

```bash
./gdm.sh install                        # default Meniscus backdrop, hides distro logo, neutral glass highlight
./gdm.sh install --wallpaper current    # use your current wallpaper
./gdm.sh install --highlight subtle     # user card highlight: glass (default), subtle, or accent
./gdm.sh install --keep-logo            # keep the distro watermark logo
./gdm.sh remove                         # restore the default GDM theme and logo
```

### Plymouth boot animation

Meniscus includes an optional, ultra-lightweight (`1.26 MB` lossless RGB) minimal fluid Plymouth boot theme: cursive **`hi`** morphing into the **Meniscus Lens** emblem with subtle living motion during boot, **Fold to Dot** on shutdown, **Fluid 360° Orbit** on reboot, and a crisp `160×4` progress bar during offline updates. You can toggle it directly inside `./install.sh`, or manage it via `./plymouth.sh`. Installing automatically backs up your previous Plymouth theme and `/etc/plymouth/plymouthd.conf` into `~/.local/share/meniscus-plymouth-backup/` (preserved across Meniscus updates):

```bash
./plymouth.sh install   # backs up previous theme, installs Meniscus, updates initramfs
./plymouth.sh remove    # restores backed-up theme and updates initramfs
./plymouth.sh status    # shows active theme and backup location
```

## Update and remove

To update, get the latest version and install it over the old one. Your settings stay. If something else changed `~/.config/gtk-4.0/gtk.css` in the meantime, it is kept as `gtk.css.changed`.

```bash
git pull
./install.sh
```

Up to 0.14 this was called Samvivan Glass. An update takes your settings and the theme you picked along; app windows are solid until you log in again. For Snaps, run `./snap.sh install` once more.

To remove, run `./install.sh` and choose *Remove*. It brings back the theme, extensions and dock you had before. `./uninstall.sh` removes the files without asking, but leaves your settings alone.

## Troubleshooting

| What you see | What helps |
| --- | --- |
| Windows are solid, without glass | The extension is not running. Log out and back in, then `gnome-extensions enable glass-surfaces@samvivan` and restart the app |
| Windows are see-through but not blurred, and hard to read | The extension stopped while these apps were open. Restart them |
| Nothing changed after an update | Log out and back in. The Shell keeps the old extension until then |
| Two docks, or too much blur | Turn off the other extension, or run `./install.sh` with *Turn off what does the same* on |
| The tray stays empty | Only one extension can hold the icons of apps. Turn off AppIndicator, Ubuntu AppIndicators or Status Tray. Some apps only show up again after a restart |
| The Shell kept its old look | The User Themes extension is missing or off |
| A Snap kept its old look | Run `./snap.sh install`, then restart the app. Needed again after every new Snap and every update of the theme |
| One app stays solid | It draws its own interface. See [what reaches which app](#what-reaches-which-app) |
| The installer stopped | Its log is in `~/.cache/meniscus-wizard.log` |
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
- Moving a window over three others at 1600x1000 takes about 32% of a Radeon 760M, 27% when only the wallpaper shows behind windows, and 17% without glass. A still desktop takes none, also with every part of the top bar on. Music that plays takes 0.3%, and the open card of vitals 1 to 2%.
- Only GNOME 51 is supported and tested.
- The lock screen keeps the blur that GNOME itself puts there.
- Vitals has been tried on AMD graphics and one battery. Intel and NVIDIA graphics, fans and several batteries are written after their documentation.
- Icons of other extensions cannot shrink. When they alone fill a side of the top bar, they still run into the clock.
- The glass of windows is not shown on the lock screen, because it would reveal what is behind it. The card of what is playing only sees the blurred wallpaper there.

## Development

```bash
node --test tests/*.test.mjs   # motion, lyrics, tray and sensors, without a Shell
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
GLASS_TEST_BAR=1 GLASS_TEST_APP=gnome-calculator tests/shell.sh Dark   # the top bar and how windows open
GLASS_TEST_MEDIA=1 tests/shell.sh Dark                # what is playing, also on the lock screen
GLASS_TEST_TRAY=1 tests/shell.sh Dark                 # icons of background apps
GLASS_TEST_VITALS=1 GLASS_TEST_SIZE=1920x1200 GLASS_TEST_SCALE=1.25 tests/shell.sh Dark   # sensors, and a crowded top bar
GLASS_TEST_TOGETHER=1 GLASS_TEST_APP=gnome-calculator tests/shell.sh Dark   # every part of the top bar at once, also below a fullscreen window, and the settings
GLASS_TEST_SIDES=1 GLASS_TEST_MONITORS=2 tests/shell.sh Dark   # the dock at the other edges and on every monitor
GLASS_TEST_AMBIENT=1 tests/shell.sh Dark   # the ambient wallpaper, its pauses and its battery and load states
tests/lock-gdm.sh all   # lock screen (Dark & Light), real --mode=gdm smoke test, and GDM visual captures
```

GitHub builds, installs and removes every push to `main` and every pull request too, but does not open the Shell. To release, set `version-name` in `src/extension/metadata.json` and push a tag with the same number, such as `v0.14.0`: the downloads are made from it.

## Credits

Theme sources and assets come from MacTahoe by vinceliuice, MIT licensed, see [COPYING](COPYING). The bundled `Meniscus-Icons-Light` and `Meniscus-Icons-Dark` icon and cursor themes are based on [MacTahoe-icon-theme](https://github.com/vinceliuice/MacTahoe-icon-theme) by vinceliuice (GPL-3.0, see `src/icons/Meniscus-Icons/COPYING` and `AUTHORS`), layered with MIT-licensed symbolic overlays from Framework7, Phosphor, and Bootstrap Icons (`src/icons/Meniscus-Icons/LICENSE.md`). The Sass of the Shell theme started out as that of GNOME Shell, copyright 2009, 2015 Red Hat, Inc. and 2009 Intel Corporation, under the GNU Lesser General Public License, version 2.1: see the notice in [_common.scss](src/theme/sass/gnome-shell/_common.scss) and the license in [COPYING.LGPL-2.1](COPYING.LGPL-2.1). The lens shader comes from samvivan-gnome-widget. The dock is inspired by [Dash2Dock Lite](https://github.com/icedman/dash2dock-lite) but shares no code with it, and neither does the magic lamp with [Compiz alike magic lamp effect](https://github.com/hermes83/compiz-alike-magic-lamp-effect), nor the top bar with Vitals, Media Controls, Status Tray and Logo Menu, which it can take the place of. The preview uses the wallpaper "Derwentwater" by mendhak, shipped with Ubuntu.
