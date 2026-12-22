# Liquid dock: design

**Why:** the dock in daily use was Dash2Dock Lite, which cannot show the glass of this theme.

**Goals**
- A dock in the Glass Surfaces extension with the everyday behavior of Dash2Dock Lite: magnification, dodging windows, reveal from the screen edge, Downloads and Trash.
- Motion that reads as liquid: a drop that follows the pointer and merges with the glass, springs that overshoot, a dock that rises as one drop.
- No work while nothing moves.

**Non-goals:** settings, vertical docks, several monitors, animated clock and calendar icons, notification badges, mounted drives, the Downloads fan.

**Approaches**
1. Subclass the Shell's `Dash` (chosen): favorites, running apps, menus, labels and drag and drop come for free. It relies on private members, so it needs a check at every GNOME release.
2. Port Dash2Dock Lite: 10,000 lines under the GPL, most of them for features out of scope, and its blur would still have to be replaced.
3. Restyle Dash2Dock Lite from outside: breaks with its updates, and cannot bend its background.

**Decisions**
- The lens shader draws everything liquid: a smooth union of the pane and the drop, so rim, refraction and shadow follow the merged shape. Layout never changes during motion.
- `liquid.js` holds the springs and the spacing of icons without Shell imports, tested with Node.
- One timeline drives all springs and stops once they rest.
- The overview keeps the built-in dash; the dock leaves while it is open.
- Without glass (High Contrast) the dock is solid and does not magnify.

**Measured** on a Radeon 760M at 1600x1000: 0% GPU at rest, about 7% while the pointer keeps moving over the dock (1% without glass).
