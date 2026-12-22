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
