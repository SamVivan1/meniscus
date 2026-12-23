# Handoff: release safety

Working notes for the branch `fix/release-safety`. Remove this file before merging.

## Done

| # | Commit | What | Checked by |
| --- | --- | --- | --- |
| 1 | `Keep app windows solid unless the extension runs` | Solid theme by default, glass only while the extension runs. Design: `docs/superpowers/specs/2026-12-22-glass-theme-design.md`, "Solid without the extension" | `tests/readable.sh Dark` and `Light`, `tests/install.sh`, `tests/wizard.py` |
| 2 | `Refuse to install on anything but GNOME 51` | `install.sh` stops before it builds; the wizard blocks and says why; removing works anywhere | `tests/install.sh`, `tests/wizard.py`, with a fake `gnome-shell` 50 and 52, and none |
| extra | `Set SF Pro Display as the system font from the wizard` | Every install through the wizard that turns the theme on sets the font, if it is installed. Not shipped or downloaded: Apple's license does not allow it | `tests/wizard.py`, with a fake `fc-list` |

The see-through build is byte for byte the CSS from before, so the glass looks the same.

How number 1 works:

- `build.sh` makes `SamvivanGlass-{Dark,Light}` (solid) and `…-Clear` (glass), and the same pair for libadwaita.
- `src/extension/apps.js` picks the glass at the end of `enable()`. `disable()` goes back to solid only if the user turned the extension off, not for the lock screen.
- `tools/apps.sh solid` runs from the user unit `samvivan-glass-solid.service` before every Shell start. Checked with a real user systemd: it runs before `gnome-session-pre.target`.

## To do

3. Replace the Apple logo `src/theme/assets/gnome-shell/activities-apple.svg` with a neutral icon of our own. Adjust `build.sh` (two `cp` lines). Used in `src/theme/sass/gnome-shell/common/_panel.scss` (`%apple_activites`).
4. `src/theme/sass/gnome-shell/_common.scss` names the LGPL **version 2.1**. Add its official text to the repo and name it under Credits in the README. Keep every copyright notice.
5. `tests/trial.sh` fails if User Themes is in `/usr/share/gnome-shell/extensions`: `settings.py` then does not copy its own, but the test expects the copy. It has to pass both ways.
6. `tests/shell.sh`: add `--force-animations` to `gnome-shell`. `tests/readable.sh` has it already.
7. `GLASS_TEST_WINDOWS=1 tests/shell.sh Dark` (`checkWindows` in `tests/shell-test@samvivan/extension.js`):
   - Certain: Files stays 890 px wide from x=355, and the test puts Text Editor at x=980 and expects no overlap. Place windows by their real size.
   - Now and then: "files: no glass", "glass at 352.9, window at 355", "gnome-control-center background did not open a window". Find out whether that is slow rendering or a real bug. Do not loosen the checks to make them pass.
8. GitHub Actions for the build, `node --test tests/liquid.test.mjs`, `tests/install.sh`, `tests/trial.sh` and `tests/wizard.py`. Use an Ubuntu 26.10 container if there is no runner with GNOME 51.

## Not run or not settled yet

- `tests/shell.sh` in every form (plain, blur, windows, scale 1.25, two monitors) since these changes. `tests/shell.sh` itself was changed to start from the solid files.
- A real GPU, a real login and lock, real Flatpak and Snap apps. `tests/readable.sh` imitates locking with `pushMode('unlock-dialog')`, and GNOME 52 with an extension that lists another version.
- The dimmed `Adwaita` window in the screenshots of `tests/readable.sh` is its dialog, not see-through.
- Plain GTK 4 apps (no libadwaita) have no `@window_bg_color`. The solid theme now defines it (`src/theme/gtk4-plain.scss`). With the extension on, such windows still have no tint, as before, and white text on light glass is hard to read in the dark style. Left alone because the look with the extension on must not change: ask first.
- If the Shell crashes and GNOME turns extensions off, apps stay see-through until the next login.
- The new pages of the wizard were not looked at on a screen, only driven by the test.

## Running the tests

- `tests/readable.sh` needs `xdg-desktop-portal-gnome`, or GTK 4 does not learn the name of the theme. It writes screenshots to `build-readable/`.
- `install.sh` rebuilds `build/`, so tests that run at the same time need a copy of the repo each.
- Do not install the theme into the account or session in use.

## Rules

- One commit per fix, on this branch. No merge to `main`, tag or release without the owner's yes.
- Do not change the look or motion of the glass while the extension runs, and refactor nothing outside this list.
- Text in the repo is in English. Update the README when behavior changes.

## Prompt for the next agent

```text
Continue the branch fix/release-safety of https://github.com/SamVivan1/samvivan-glass-theme on this Linux computer.
Read HANDOFF.md first, then README.md, docs/superpowers/specs/2026-12-22-glass-theme-design.md and tests/.
Check that gnome-shell --version says 51, and fetch: if the branch or main moved, look at what changed first.

Do numbers 3 to 8 of "To do", in that order, one commit each. For 5 and 7, reproduce the failure before you fix it.
For 7, find the cause of the failures that come and go; do not loosen a check to make it pass.

Then settle what "Not run or not settled yet" lists, as far as this computer allows. Ask me before you test in a real
login, and never install the theme into the account or session in use: use the tests' throwaway homes, or ./trial.sh
with another account that I name.

Before you finish, run all of these, each parallel run in its own copy of the repo:
- node --test tests/liquid.test.mjs
- tests/install.sh, tests/trial.sh, tests/wizard.py
- tests/readable.sh Dark and Light, and look at the screenshots
- ./build.sh, then tests/shell.sh Dark and tests/shell.sh Light
- GLASS_TEST_BLUR=1 GLASS_TEST_APP=gnome-calculator tests/shell.sh Dark
- GLASS_TEST_WINDOWS=1 tests/shell.sh Dark
- GLASS_TEST_SCALE=1.25 tests/shell.sh Dark and GLASS_TEST_MONITORS=2 tests/shell.sh Dark

Keep to "Rules" in HANDOFF.md. Do not push, merge, tag or release without my yes.
Report in Indonesian: the change per number, the result of every test as it is, what could not be tested
(real GPU, Snap, Flatpak), and whether number 1 holds in all four situations: apps opened after installing but before
logging out, the wizard with "Turn it on right away" off, the extension turned off, and GNOME 52.
```
