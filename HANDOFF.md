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

`main` was merged on 2026-12-23. The style follower from there keeps the `-Clear` theme, and `settings.py` puts back both the font and the color scheme.

| # | What | Checked by |
| --- | --- | --- |
| 3 | The Apple logo is gone, without a replacement: nothing showed it. The built CSS is the same | comparing both builds |
| 4 | `COPYING.LGPL-2.1`, named in the README, and in the themes of a release | same text as on gnu.org |
| 5 | `tests/trial.sh` passes with User Themes in `/usr/share` and without | both, the first through `bwrap` |
| 6 | `--force-animations` in `tests/shell.sh` | all forms of it |
| 7 | The window test waits until windows stand still, and goes by the real size of Files | GPU, software rendering, and one core shared with 5 busy loops |
| 8 | GitHub also runs `trial.sh` and `wizard.py`, in a container of Ubuntu 26.10 | not run on GitHub yet |
| extra | The wizard promises the font only if it is installed, Enter closes its failure page, and no text of the check page is cut | `tests/wizard.py`, and pictures of every page |

What was behind number 7: all of it was timing, not the glass. The test moved Files before the Shell had placed it, so the move was lost and it stayed at x=355, 890 wide. It measured the glass while the window was still swinging. On a busy core Files takes 8 to 14 seconds to open, and glass comes with the first frame.

## To decide

- Plain GTK 4 apps (no libadwaita) have no `@window_fg_color` in the see-through theme, so with the extension on their text is white. In the light style that is hardly readable, in the dark style only over something light. `src/theme/gtk4-plain.scss` fixes it for the solid theme. Left alone because the look with the extension on must not change: ask first.
- `version-name` is still 0.11.0, and `v0.11.0` exists already. Raise it before the next release.

## Not run or not settled yet

- The workflow on GitHub. It starts with a pull request.
- A real login and lock, real Flatpak and Snap apps. `tests/readable.sh` imitates locking with `pushMode('unlock-dialog')`, and GNOME 52 with an extension that lists another version.
- If the Shell crashes and GNOME turns extensions off, or the extension is turned off while the screen is locked, apps stay see-through until the next login.
- The dimmed `Adwaita` window in the screenshots of `tests/readable.sh` is its dialog, not see-through.

## Running the tests

- `tests/readable.sh` needs `xdg-desktop-portal-gnome`, or GTK 4 does not learn the name of the theme. It writes screenshots to `build-readable/`.
- `install.sh` rebuilds `build/`, so tests that run at the same time need a copy of the repo each.
- Do not install the theme into the account or session in use.

## Rules

- One commit per fix, on this branch. No merge to `main`, tag or release without the owner's yes.
- Do not change the look or motion of the glass while the extension runs, and refactor nothing outside this list.
- Text in the repo is in English. Update the README when behavior changes.
