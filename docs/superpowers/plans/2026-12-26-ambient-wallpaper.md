# Ambient wallpaper: implementation plan

**Goal:** a native, sharp, low-cost animated wallpaper in Meniscus, opt-in from settings, consistent in desktop, overview, workspace switch and save-power glass.

**Architecture:** `ambient.js` holds the Cogl shader, a surface actor, the `ambientView` attachment facade and one lifecycle/perf controller. `BlurredWallpaper` and the overview's `WorkspaceBackground` gain surfaces through the facade; the extension owns the controller.

**Tech stack:** GJS, Clutter, Cogl, St, GNOME Shell 51, Gio/GLib.

**Spec:** [2026-12-26-ambient-wallpaper-design.md](../specs/2026-12-26-ambient-wallpaper-design.md)

## Global constraints

- No timer or repaint when hidden. Every exit path (settings change, lock, High Contrast, disable, destroy) removes actors and handlers.
- No external process, assets, network or decode. One fragment pass per visible monitor.
- GNOME 51 only; private Shell members are guarded and covered by shell tests.
- Ambient is off by default; `GLASS_TEST_AMBIENT=1` exercises it in the existing headless harness.

## Tasks

1. **Schema, preferences and settings plumbing** (`schemas/...xml`, `prefs.js`).
   - Add `ambient-wallpaper` (bool, false) and `ambient-motion` (int 0..100, default 50).
   - Add a "Wallpaper" group on the Glass page with switch and motion number, description that it pauses on battery/fullscreen/overview.
   - Verify `glib-compile-schemas` via `./build.sh`.

2. **Shader and surfaces** (`ambient.js`, new).
   - Add `AmbientSurface` extending `Clutter.Actor` with `AmbientEffect extends Clutter.OffscreenEffect`.
   - Cache one `Cogl.Snippet`; uniforms `ambient_time`, `ambient_aspect`, `ambient_dark`, `ambient_quality`.
   - Implement dark and light folded glass bloom shader; low quality drops inner fold ridges and grain.
   - Expose `ambientView.attach(container, { monitorIndex, width, height, fill })`; returns null when off. Surface tracks allocation for aspect and unregisters itself on destroy.

3. **Controller and lifecycle** (`ambient.js`, `extension.js`).
   - `AmbientWallpaper(settings, { onBattery, glassOpen })`:
     - create surfaces per monitor in `Main.layoutManager._backgroundGroup`;
     - timer with target interval from perf state/battery; stop timer when no active monitor or overview/frozen state;
     - gate on overview, glassOpen, focused maximized/fullscreen window per monitor, `enable-animations`, `perf` state, battery;
     - `setPower(onBattery)`, `refresh()` for glass/window changes, `destroy()`.
   - Register perf listener, monitor/window/overview signals; no timers in destroy.
   - Extension creates controller before `_blurBackgrounds()` only when setting on and not High Contrast; destroys in `_clear()`; updates battery in `_syncPower()`; calls `refresh()` from pane mapped/destroy; exposes `_glassOpen()`.
   - Hook `WorkspaceBackground.prototype._init` through `_injections` to attach a frozen-overview surface into its background group. Guard errors per module style.

4. **Blurred wallpaper integration** (`blur.js`).
   - After each monitor's `BackgroundManager`, attach an ambient surface into the blurred container.
   - Verify overview backdrop, workspace switch, window glass and save-power all carry it.

5. **Focused shell test** (`tests/shell-test@samvivan/extension.js`).
   - Add `checkAmbient()` and env dispatch `GLASS_TEST_AMBIENT=1`.
   - Assertions: one live surface per monitor above native background; frame time/material changes; overview pauses and workspace snapshot uses frozen time and matching palette; motion 0 freezes; overview/glass/maximized focus pause/resume; perf pressured/heavy and battery intervals/quality; destroy/High Contrast leaves no surfaces/timers.
   - Capture screenshots and run both Dark and Light.
   - Add the hook to the default suite after `checkBlur` only if it stays fast and isolated; otherwise keep focused plus run full suite unmodified to prove no regression. (Decision: keep focused env path and add a lightweight ambient default check if runtime allows.)

6. **Verification and docs**.
   - `./build.sh`, focused ambient test, default full suite.
   - Inspect screenshots for sharpness and palette.
   - Compare controlled headless GPU usage (static vs ambient) and record only measured numbers.
   - Update README feature/settings/performance notes.
