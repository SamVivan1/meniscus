# Samvivan Glass: design

**Why:** menus, the dash and samvivan-gnome-widget should read as one design on current GNOME.

**Goals**
- GNOME Shell 51, GTK 3 and GTK 4/libadwaita themes, light and dark, derived from MacTahoe.
- The widget's liquid glass behind quick settings, the calendar, menus, notifications, OSDs and the dash.
- Solid surfaces under High Contrast, and whenever the extension is off.
- An installer that keeps earlier GTK 4 files, and an uninstaller that restores them.

**Non-goals:** other desktops, older GNOME versions, MacTahoe's color and Nord variants, GDM, refraction inside app windows.

**Approaches**
1. Theme plus a small extension (chosen): real blur and refraction, at the cost of GPU work while a surface is open and a check at every GNOME release.
2. Theme only: lighter, but CSS cannot sample the backdrop, so the glass would be an imitation.

**Decisions**
- The theme draws opaque surfaces. The extension adds the class `glass-surface`, which clears them.
- The widget looks through to a copy of the wallpaper. Shell surfaces float above windows, so they look through a live clone of the window group, or of the overview while that is open.
- Pane radius comes from the theme (38px on the large panels, as in the widget). Dark or light glass follows the text color.
- The extension does not run on the lock screen: its backdrop would show the open windows there.
- Stock styles fill in any class the theme does not cover; `widgets/_gnome-51.scss` holds what clashed.

## App windows (2026-12-23)

- The GTK themes leave windows see-through (`sass/gtk/_glass-*.scss`, loaded last); `windows.js` puts the lens behind them, as the first child of the window actor.
- Only windows whose own pixels are see-through get glass, so solid apps cost nothing. The same pixels decide between dark and light glass, and show how much of a popover is its arrow.
- The backdrop holds clones of the wallpaper and of the surfaces of overlapped windows. Never of whole windows: those bring their own glass, and the cost would double with each window.
- Glass that a window above covers, and glass of fullscreen windows, is not drawn.
- Under High Contrast the glass becomes a plain backing, because GTK does not tell the theme about the extension.

## Solid without the extension (2026-12-23)

- CSS cannot tell whether the extension runs, so there are two builds: solid ones, which are the default, and see-through ones (`$clear`, theme names ending in `-Clear`).
- The extension picks the see-through ones as the last step of `enable()`: `gtk-theme` for GTK 3 and 4, and the contents of `gtk.css` for libadwaita. A file of its own, not an import or a link, because Snaps may read nothing else.
- `disable()` also runs for the lock screen and when the Shell restarts extensions in order. Only when the user turned the extension off or removes it does it go back to solid. A removed one still counts as turned on, but is the one being deactivated, without a lock.
- If `enable()` fails, it goes back to solid itself: locking left the glass on, and the Shell never calls `disable()` after an error.
- Left open: turning the extension off while the screen is locked, which takes SSH or a script. `disable()` has run by then, so apps stay see-through until the next login, or until the extension is turned on and off again. A signal kept past `disable()` breaks the review rules of extensions, running on the lock screen changes what is shown there, and solid at every lock would restyle all open apps twice.
- A systemd user unit goes back to solid before every Shell start. That covers a crash, a power cut, and a newer GNOME that never loads the extension. A crash always ends the session (`Restart=no`, and `OnFailure=gnome-session-shutdown.target` in the unit of the Shell), so no app outlives it.
- `gtk.css` and the Flatpak access belong to turning the theme on (`tools/apps.sh`), not to copying the files.

## Blurred backgrounds (2026-12-23)

- `blur.js` holds what Blur my Shell did: `BlurredWallpaper` (one blurred copy per monitor, first child of the overview, and between sliding workspaces) and `PanelBlur`.
- The defaults, blur 30 at 60% brightness, were matched against those of Blur my Shell in the same test session.
- Glass inside the overview looks through to that wallpaper. An open folder also sees the app grid, but never a clone of the whole overview, which contains the folder itself.
- The Shell's dark shade around an open folder is dropped.

## Glass inside windows (2026-12-23)

- `sass/gtk/_material.scss` defines the glass of parts inside a window once, for GTK 3 and 4: sheen, lit rim, soft shadow. It loads before the drawing mixins, which use it for buttons and entries.
- These parts lie on the window's own glass, so they need no blur. Only what covers other content does: dialogs use `backdrop-filter` (GTK 4.22). It does not work for toasts, which libadwaita draws in a layer of their own.
- GTK has no `@supports`, so dialogs keep a tint that stays readable without the blur.

## Liquid motion (2026-12-23)

- `kinetic.js` watches the pointer for the whole Shell and hooks whatever opens: one place for press, lean, ripple and flow. `quick.js` adds what only Quick Settings has. Both borrow the jelly of a glass pane instead of giving an actor a second one.
- `motion.js` puts one spring-driven `Jelly` on every glass pane, window and touched control. It scales the actor and lets the lens bulge, runs only while something moves, and gives way to any animation that already scales the actor.
- Presses are read with a Clutter event filter, because open menus grab the input.
- GTK has no springs, so `_motion-4.0.scss` uses a curve that overshoots. GTK 3 has no `transform`; only icons move there.
- The test Shell uses its session bus as system bus. Before that, pressing a Quick Settings toggle in it switched the real one.
