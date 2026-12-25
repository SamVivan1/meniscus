# Ambient wallpaper: design

**Why:** Meniscus has liquid glass over a static background. A live wallpaper that is sharp and fits the glass, yet costs almost nothing and stops when it cannot be seen, belongs in the extension itself.

**Goals**
- A native procedural wallpaper, sharp at every monitor's real pixel size, with no image, video decode, extra process or asset.
- A folded, translucent glass bloom that fits both dark and light style.
- No animation when it would be hidden or wasteful: overview, full screen, focused maximized window, glass surface open, battery, heavy load, reduced motion, or motion set to 0.
- The same wallpaper in the overview (dimmed and blurred), during workspace switches, and behind the glass of *Save power* windows, frozen at the last desktop frame while the overview is open.
- Off by default; one switch and one motion slider in the existing preferences.

**Non-goals:** replacing the user's lock-screen background, video/GIF wallpapers, downloadable wallpaper packs, per-monitor images, or keeping a 60 fps desktop wallpaper.

## Approach

1. **One Cogl fragment shader per monitor (chosen).** An offscreen effect draws a full-resolution procedural image from normalized coordinates and a time uniform. No texture read, no blur/upscale, no decode. The same shader code is used everywhere the wallpaper is shown.
2. **A looping video or image sequence.** Smooth, but needs a decoder/process or texture upload every frame, and is blurry unless encoded per resolution.
3. **A remote wallpaper service.** Depends on network and an external daemon; not native.

## Visual

The wallpaper uses crisp 1920×1200 Blender 5.0 Cycles renders (`src/extension/assets/bloom-dark.jpg` and `bloom-light.jpg`) of a sculpted 3D translucent glass bloom in a 3/4 side perspective, inspired by the Windows 11 Bloom aesthetic. Four nested curved arch/shell lobes rise from below the frame with smooth parallel-transport Bezier ribbons, deep cobalt/cerulean shading, subtle lavender-peach grazing reflections and delicate luminous rims.

At runtime, a lightweight `Cogl` fragment shader samples the cached `St.Bin` background texture (`cover`) and adds gentle breathing zoom, slow edge-safe liquid drift, a traveling iridescent rim shimmer, a soft breathing core glow and fixed sub-pixel dither against banding. Low quality (`0`, battery) skips the shimmer, glow and dither. `ambient_time` advances in simulated seconds so pausing never jumps.

`ambient-source` selects between `'meniscus'` (the built-in Dark/Light renders) and `'current'` (the user's active GNOME wallpaper from `org.gnome.desktop.background` `picture-uri` / `picture-uri-dark`), so any high-resolution wallpaper can be used as static (toggle off, 0% overhead) or gently animated (toggle on).

## Architecture

### `src/extension/ambient.js`

- `AmbientSurface`: a `Clutter.Actor` with one `Clutter.OffscreenEffect` using a cached `Cogl.Snippet`. It knows its aspect and renders one frame from the shared frame state.
- `ambientView`: a small module-level facade. `BlurredWallpaper` and the overview hook call `attach(container, ...)`; when ambient wallpaper is off, `ambientView.stage` is null and nothing is added. This avoids threading the controller through `windows.js`, which creates its own `BlurredWallpaper`.
- `AmbientWallpaper`: the controller created by the extension only when the switch is on and the Shell is not in High Contrast.
  - Mounts one live `AmbientSurface` per monitor in `Main.layoutManager._backgroundGroup`, above the native `BackgroundManager` actors and below every window. New native background actors are inserted below, so the order survives wallpaper changes.
  - Runs one `GLib` timer only while something is moving. Frame intervals are 10 fps in the `full` state, 8 fps when `perf` is `pressured`, 5 fps on battery with low shader quality, and stopped when `perf` is `heavy`.
  - Recompute the active monitors on window/focus/fullscreen/overview/glass/perf/power events. An active monitor is one with no fullscreen window and whose focused window is not both horizontally and vertically maximized. Stopped monitors keep their last frame.
  - On overview `showing`, freeze `ambient_time` and repaint every registered surface once at that time; on `hidden`, resume from the same time. `BlurredWallpaper` surfaces are live, and overview workspace copies are snapshots at the frozen time.
  - `attach()` is used by `BlurredWallpaper` (one surface per monitor container, under its existing blur). For the overview's sharp workspace cards, the extension overrides `WorkspaceBackground.prototype._init` while ambient is on and attaches a snapshot surface to each workspace's `_backgroundGroup` above the native background. Those views are destroyed when the overview closes.
  - Destroy clears all surfaces, timers, signal handlers, `perf` ownership and `ambientView.stage`. A rebuild while the overview is open removes snapshot surfaces from the still-existing workspaces and the next sync recreates them.

### Why the extension owns the lifecycle

`extension._sync()` already rebuilds every optional visual on settings, style, scale, monitor and session-mode changes. Ambient follows the same rule: no state that can drift from the settings. Power comes from the existing UPower watch; `perf` is the existing singleton; overview uses `Main.overview` signals; glass-open uses the existing `_panes` map (`some(pane => pane.mapped)`), refreshed when a pane is mapped or destroyed.

### Integration points

- `blur.js`: `BlurredWallpaper` asks `ambientView.attach(container, ...)` after its `BackgroundManager` is created. This covers the overview blur, the workspace-switch backdrop, and the blurred wallpaper clone behind *Save power* windows.
- `extension.js`: constructs/destroys the controller inside `_sync()`/`_clear()`, passes `_onBattery` updates, implements `_glassOpen()`, and installs the `WorkspaceBackground` init hook before `_attachAll()`.
- `prefs.js` + schema: `ambient-wallpaper` (boolean, default false) and `ambient-motion` (0-100, default 50). Motion scales time; 0 renders one still frame. Reducing Motion will not remove the wallpaper.

## Performance contract

- No timer and no repaint while hidden by overview, lock, full screen, focused maximized window, open glass pane, heavy load, disabled animations, or motion 0. Overview snapshots paint once on entry.
- Battery: 5 fps, low-quality shader; `perf` pressured: 8 fps; `perf` heavy: stopped. The timer skips unmapped or fully transparent surfaces.
- One full-screen pass per visible monitor, no extra render targets besides the offscreen effect's own target, no per-frame allocations, one cached pipeline/snippet shared by all surfaces.
- The desktop wallpaper, its overview copy and the workspace cards all show the same frozen frame when the overview opens.

## Tests and acceptance

- Focused shell scenario (`GLASS_TEST_AMBIENT=1 tests/shell.sh Dark`): enable ambient, verify one live surface per monitor sits above the native background inside `_backgroundGroup`, time/pixels change, overview pauses and copies show the frozen time, workspace background gets a snapshot, `ambient-motion=0` stops the timer, perf state `pressured` slows and `heavy` stops, battery slows with low quality, a focused maximized window stops that monitor, opening a glass menu pauses and closing resumes, and disabling/High Contrast leaves no surfaces or timers.
- Default full suite (`tests/shell.sh Dark`): unchanged tests pass, including overview blur, workspace switch, OSD, settings rebuilds and disable cleanup.
- Screenshots at 1600x1000 and a HiDPI run to check sharpness and both palettes.
- Controlled headless GPU comparison on the 1600x1000 test shell: idle GPU of static desktop vs ambient at full state and on battery; measured and recorded without claiming live-machine numbers.
- Node tests stay unchanged; no new pure JS module is needed unless the frame/gating policy is extracted.
