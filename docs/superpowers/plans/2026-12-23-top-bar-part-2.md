# Top bar, part 2: media and lock screen

**Goal:** a media capsule and card, a top bar that never overflows, and media and the logo on the lock screen.

**Architecture:** the players come from the list that the calendar of the Shell already keeps, so nothing watches the bus twice. One `MediaCard` serves the capsule and the lock screen. On lock the extension stays on, clears everything as before, and starts only the modules that belong there.

**Spec:** [2026-12-23-top-bar-design.md](../specs/2026-12-23-top-bar-design.md), step 5.

## Global constraints

- Everything of [part 1](2026-12-23-top-bar-part-1.md).
- Shrinking needs no code of ours to watch the top bar: a capsule reports how small it can get and how large it wants to be, and the box of the Shell gives it what is left. What cannot shrink, such as the system capsule, reports one size.
- On the lock screen no glass may look through to windows, and the logo has no menu.
- An app that may not show itself on the lock screen does not get a card there.
- Nothing asks the internet for lyrics unless `lyrics-online` is on. It is off by default.

## Review focus

- A player that quits while its card is open, or sends no title, length, cover or track id.
- `playerctld` repeats another player and is left out.
- Locking and unlocking with a card open: no dock, glass or window behind anything, and all of it back afterwards.
- Turning the extension off while locked makes apps solid.
- Many other icons in the top bar: the title gives way, the battery stays whole.

## Tasks

1. **Lyrics as text** (`lrc.js`, `tests/lrc.test.mjs`): `parseLyrics(text): {time: number | null, text: string}[]`, `lineAt(lines, seconds): number`.
2. **Players** (`players.js`): `Players(onChange)` with `list`, `current`, `choose()`, `track`, `position()`, `seek()`, `toggleShuffle()`, `cycleLoop()`.
3. **Capsule and card** (`media.js`, `cover.js`, `lyrics.js`). Keys `show-media`, `media-controls`, `lyrics-online`.
4. **Lock screen** (`extension.js`, `metadata.json`, `modules.js`, `logo.js`).
5. **Settings and tests**: `GLASS_TEST_MEDIA=1 tests/shell.sh`, with players that the test makes up, and the lock dialog of the Shell.
