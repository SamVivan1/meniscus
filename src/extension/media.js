// Now playing: a capsule in the top bar with a card behind it, and the same card on the lock screen.
import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import { Slider } from 'resource:///org/gnome/shell/ui/slider.js';
import { UnlockDialog } from 'resource:///org/gnome/shell/ui/unlockDialog.js';

import { Capsule } from './capsule.js';
import { Cover, loadCover } from './cover.js';
import { Fold } from './fold.js';
import { Listener } from './listener.js';
import { clock, lineAt } from './lrc.js';
import { findLyrics } from './lyrics.js';
import { motionAllowed } from './motion.js';
import { GlassPane } from './pane.js';
import { perf } from './perf.js';
import { Players } from './players.js';

const TICK = 500;
const REST = 200;

const FAINT = 'glass-faint';
// Opacity of lyrics that are not being sung.
const QUIET = 115;

const LOOP_NAMES = { None: 'Repeat: off', Playlist: 'Repeat: all', Track: 'Repeat: this one' };

function iconButton(icon, name, act, style = '') {
	const button = new St.Button({
		style_class: `icon-button flat ${style}`, icon_name: icon, accessible_name: name, can_focus: true,
		y_align: Clutter.ActorAlign.CENTER,
	});

	button.connect('clicked', act);
	return button;
}

function line(style) {
	const label = new St.Label({ style_class: style, x_align: Clutter.ActorAlign.START, opacity: style === FAINT ? 180 : 255 });

	label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
	return label;
}

function repeat(ms, act) {
	return GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
		act();
		return GLib.SOURCE_CONTINUE;
	});
}

/** Previous, play and next, wherever they are. */
class Transport {
	constructor(players, style = '') {
		this._players = players;
		this.buttons = [
			iconButton('media-skip-backward-symbolic', 'Previous', () => players.current?.previous(), style),
			iconButton('media-playback-start-symbolic', 'Play', () => players.current?.playPause(), `${style} glass-play`),
			iconButton('media-skip-forward-symbolic', 'Next', () => players.current?.next(), style),
		];
	}

	update() {
		const { current, playing } = this._players;
		const [previous, play, next] = this.buttons;

		// Without `reactive` a click would fall through to what is behind.
		previous.opacity = current?.canGoPrevious ? 255 : 90;
		next.opacity = current?.canGoNext ? 255 : 90;
		play.icon_name = playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
		play.accessible_name = playing ? 'Pause' : 'Play';
	}
}

/** Bars that dance to what is heard. */
const Equalizer = GObject.registerClass(
	class GlassSurfacesEqualizer extends St.BoxLayout {
		_init() {
			super._init({ style_class: 'glass-equalizer', y_align: Clutter.ActorAlign.CENTER });
			this._bars = [0, 1, 2, 3].map(() => {
				const bar = new St.Widget({ scale_y: 0.25 });

				bar.set_pivot_point(0.5, 0.5);
				this.add_child(bar);
				return bar;
			});
			this.connect('notify::mapped', () => this._sync());
			this.connect('destroy', () => this._stop());
		}

		setPlaying(playing) {
			this._playing = playing;
			this._sync();
		}

		_sync() {
			if (this._playing && this.mapped && motionAllowed()) {
				this._listen();
			} else {
				this._stop();
				this._move([0, 0, 0, 0], REST);
			}
		}

		_listen() {
			try {
				this._listener ??= new Listener(levels => this._move(levels, 0));
			} catch (error) {
				console.warn(`glass-surfaces: no pw-record, so the bars stay still: ${error.message}`);
			}
		}

		// Without a curve in between: every frame draws the top bar, and that costs far more than listening does.
		_move(levels, duration) {
			if (perf.foregroundBusy && duration === 0) {
				return;
			}

			const bars = this._bars;

			if (duration === 0) {
				for (let i = 0; i < bars.length; i++) {
					const bar = bars[i];
					const next = 0.25 + 0.75 * levels[i];

					if (Math.abs(next - bar.scale_y) >= 0.005) {
						bar.scale_y = next;
					}
				}

				return;
			}

			const activeDuration = motionAllowed() ? duration : 0;

			for (let i = 0; i < bars.length; i++) {
				bars[i].ease({
					scale_y: 0.25 + 0.75 * levels[i],
					duration: activeDuration,
					mode: Clutter.AnimationMode.LINEAR,
				});
			}
		}

		_stop() {
			this._listener?.stop();
			this._listener = null;
		}
	}
);

/** The color of the cover, all the way to the edge of the card. */
const Tint = GObject.registerClass(
	class GlassSurfacesTint extends St.Widget {
		_init(surface) {
			super._init();
			this._surface = surface;
		}

		vfunc_get_preferred_width() {
			return [0, 0];
		}

		vfunc_get_preferred_height() {
			return [0, 0];
		}

		vfunc_allocate(_box) {
			let [x, y] = [0, 0];

			for (let actor = this.get_parent(); actor && actor !== this._surface; actor = actor.get_parent()) {
				x += actor.allocation.x1;
				y += actor.allocation.y1;
			}

			const { width, height } = this._surface;

			super.vfunc_allocate(new Clutter.ActorBox({ x1: -x, y1: -y, x2: width - x, y2: height - y }));
		}

		setColor(color) {
			const { scale_factor: scale } = St.ThemeContext.get_for_stage(global.stage);
			const radius = this._surface.get_theme_node().get_border_radius(St.Corner.TOPLEFT) / scale;
			const nextStyle = color ? `border-radius: ${radius}px; background-gradient-direction: vertical;`
				+ `background-gradient-start: rgba(${color}, 0.42); background-gradient-end: rgba(${color}, 0.05);` : '';

			if (nextStyle !== this._lastStyle) {
				this._lastStyle = nextStyle;
				this.style = nextStyle;
			}
		}
	}
);

/** Unfolds one thing at a time below the buttons. */
const Drawer = GObject.registerClass(
	class GlassSurfacesDrawer extends St.Widget {
		_init() {
			super._init({ layout_manager: new Clutter.BinLayout(), clip_to_allocation: true, x_expand: true, visible: false });
		}

		/** @param {St.Widget | null} content */
		setContent(content) {
			const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;

			this.remove_all_transitions();
			this.get_children().forEach(child => child.remove_all_transitions());
			this.height = -1;

			if (!content) {
				const old = this.get_first_child();

				if (!old || !this.visible || !motionAllowed()) {
					this.destroy_all_children();
					this.visible = false;
					return;
				}

				old.ease({
					opacity: 0,
					translation_y: -8 * scale,
					duration: 160,
					mode: Clutter.AnimationMode.EASE_OUT_QUAD,
					onComplete: () => {
						this.destroy_all_children();
						this.visible = false;
					},
				});
				return;
			}

			this.destroy_all_children();
			this.add_child(content);
			this.visible = true;

			if (motionAllowed()) {
				content.opacity = 0;
				content.translation_y = -10 * scale;
				content.ease({
					opacity: 255,
					translation_y: 0,
					duration: 220,
					mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
				});
			}
		}
	}
);

const LyricsView = GObject.registerClass(
	class GlassSurfacesLyrics extends St.ScrollView {
		_init(onPick) {
			super._init({ style_class: 'glass-lyrics', x_expand: true, overlay_scrollbars: true });
			this.hscrollbar_policy = St.PolicyType.NEVER;
			this.vscrollbar_policy = St.PolicyType.EXTERNAL;
			this._onPick = onPick;
			this._box = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true });
			this.child = this._box;
			// It opens on a spring, so the middle moves.
			this.vadjustment.connect('notify::page-size', () => this._center(0));
			this.say('Looking for lyrics…');
		}

		say(message) {
			this._lines = [];
			this._at = -1;
			this._box.destroy_all_children();
			this._box.add_child(new St.Label({ style_class: FAINT, opacity: 180, text: message }));
			this._box.get_first_child().clutter_text.set({ line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE });
		}

		setLines(lines) {
			this._lines = lines;
			this._at = undefined;
			this._box.destroy_all_children();

			for (const { time, text } of lines) {
				const label = new St.Label({ text, x_expand: true, x_align: Clutter.ActorAlign.START });
				const button = new St.Button({
					style_class: `glass-line ${time === null ? 'plain' : ''}`, child: label, x_expand: true,
					reactive: time !== null, can_focus: time !== null, accessible_name: text,
				});

				label.clutter_text.set({ line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE });
				label.opacity = time === null ? 255 : QUIET;
				button.connect('clicked', () => this._onPick(time));
				this._box.add_child(button);
			}
		}

		follow(seconds) {
			const at = lineAt(this._lines, seconds);

			if (at === this._at) {
				return;
			}

			const first = this._at === undefined;
			const buttons = this._box.get_children();

			const fade = (button, opacity) => button?.child.ease({ opacity, duration: 400, mode: Clutter.AnimationMode.EASE_OUT_QUAD });

			fade(buttons[this._at], QUIET);
			fade(buttons[at], 255);
			this._at = at;

			this._center(first ? 0 : 450);

			if (first && buttons[at] && !buttons[at].has_allocation()) {
				// Not laid out yet: try again with the next tick.
				this._at = undefined;
			}
		}

		/** Brings the line that is sung to the middle, unless the pointer is reading somewhere else. */
		_center(duration) {
			const line = this._box.get_children()[this._at];

			if (this._lines.length && line?.has_allocation() && !this.hover) {
				const { y1, y2 } = line.allocation;
				const { vadjustment } = this;
				const middle = Math.clamp((y1 + y2 - vadjustment.page_size) / 2, 0, Math.max(0, vadjustment.upper - vadjustment.page_size));

				vadjustment.ease(middle, { duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
			}
		}
	}
);

const Card = GObject.registerClass(
	class GlassSurfacesMediaCard extends St.BoxLayout {
		/**
		 * @param {Players} players
		 * @param {object} options
		 * @param {St.Widget} options.surface what the glass of this card belongs to
		 * @param {boolean} options.locked
		 * @param {boolean} options.online whether lyrics may come from the internet
		 * @param {() => void} options.close
		 */
		_init(players, { surface, locked, online, close }) {
			super._init({ style_class: 'glass-media', orientation: Clutter.Orientation.VERTICAL, x_expand: true });
			this._players = players;
			this._locked = locked;
			this._online = online;
			this._close = close;
			this._cancellable = new Gio.Cancellable();

			// It lies below what comes next.
			this._tint = new Tint(surface ?? this);
			this.add_child(this._tint);
			this._addTrack();
			this._addSeek();
			this._addTransport();
			this._addChips();
			this._drawer = new Drawer();
			this.add_child(this._drawer);
			this._watchOutputs();

			this.connect('notify::mapped', () => {
				if (!this.mapped) {
					this._shut();
				}

				this._syncTimer();
			});
			this.connect('destroy', () => {
				this._cancellable.cancel();
				this._stop();
			});
		}

		_addTrack() {
			const row = new St.BoxLayout({ style_class: 'glass-now', x_expand: true });
			const words = new St.BoxLayout({
				orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER,
			});

			this._cover = new Cover('large');
			this._cover.set_pivot_point(0.5, 0.5);
			this._raise = new St.Button({
				child: this._cover, can_focus: !this._locked, reactive: !this._locked, y_align: Clutter.ActorAlign.CENTER,
			});
			this._raise.connect('clicked', () => {
				this._close();
				this._players.current?.raise();
			});
			this._sourceLabel = line(FAINT);
			this._source = new St.Button({
				child: this._sourceLabel, x_align: Clutter.ActorAlign.START, style_class: 'glass-source',
			});
			this._source.connect('clicked', () => this._toggle('players'));
			this._title = line('glass-title');
			this._artist = line(FAINT);
			[this._source, this._title, this._artist].forEach(actor => words.add_child(actor));
			row.add_child(this._raise);
			row.add_child(words);
			this.add_child(row);
		}

		_addSeek() {
			this._seek = new Slider(0);
			this._seek.add_style_class_name('glass-seek');
			this._seek.accessible_name = 'Position';
			this._seek.connect('drag-begin', () => (this._dragging = true));
			this._seek.connect('drag-end', () => {
				this._dragging = false;
				this._jump();
			});
			this._seek.connect('notify::value', () => {
				if (this._painting) {
					return;
				}

				// Dragging only shows the time, and letting go moves there. A key or the wheel moves at once.
				if (this._dragging) {
					this._showTimes(this._seek.value * this._players.track.length);
				} else {
					this._jump();
				}
			});
			this._times = new St.BoxLayout({ style_class: 'glass-times', x_expand: true });
			this._passed = new St.Label({ style_class: FAINT, opacity: 180, x_expand: true });
			this._left = new St.Label({ style_class: FAINT, opacity: 180 });
			this._times.add_child(this._passed);
			this._times.add_child(this._left);
			this.add_child(this._seek);
			this.add_child(this._times);
		}

		_addTransport() {
			const row = new St.BoxLayout({ style_class: 'glass-transport', x_align: Clutter.ActorAlign.CENTER, x_expand: true });

			this._transport = new Transport(this._players);
			this._shuffle = iconButton('media-playlist-shuffle-symbolic', 'Shuffle', () => this._players.toggleShuffle());
			this._loop = iconButton('media-playlist-repeat-symbolic', 'Repeat', () => this._players.cycleLoop());
			[this._shuffle, ...this._transport.buttons, this._loop].forEach(button => row.add_child(button));
			this.add_child(row);
		}

		_addChips() {
			const row = new St.BoxLayout({ style_class: 'glass-chips', x_expand: true });
			const chip = (icon, text, kind) => {
				const label = line('');
				const box = new St.BoxLayout({ x_align: Clutter.ActorAlign.CENTER });
				const button = new St.Button({ style_class: 'button glass-chip', child: box, can_focus: true, x_expand: true });

				label.text = text;
				label.y_align = Clutter.ActorAlign.CENTER;
				box.add_child(new St.Icon({ icon_name: icon }));
				box.add_child(label);
				button.label_actor = label;
				button.connect('clicked', () => this._toggle(kind));
				row.add_child(button);
				return button;
			};

			// Equal halves, whatever is written on them.
			row.layout_manager.homogeneous = true;
			this._output = chip('audio-speakers-symbolic', '', 'outputs');

			if (!this._locked) {
				this._lyrics = chip('format-justify-left-symbolic', 'Lyrics', 'lyrics');
			}

			this.add_child(row);
		}

		// Quick Settings already keeps the list of outputs.
		get _outputs() {
			return Main.panel.statusArea.quickSettings._volumeOutput?._output;
		}

		_watchOutputs() {
			this._outputs?._control.connectObject(
				'output-added', () => this._syncOutput(),
				'output-removed', () => this._syncOutput(),
				'active-output-update', () => this._syncOutput(),
				'default-sink-changed', () => this._syncOutput(),
				this);
			this._syncOutput();
		}

		_devices() {
			const { _outputs: outputs } = this;

			return [...outputs?._deviceItems.keys() ?? []].map(id => outputs._lookupDevice(id)).filter(Boolean);
		}

		_activeDevice() {
			const control = this._outputs?._control;
			const sink = control?.get_default_sink();

			return sink ? control.lookup_device_from_stream(sink) : null;
		}

		_syncOutput() {
			this._output.visible = this._devices().length > 0;
			this._output.label_actor.text = this._activeDevice()?.description ?? 'Output';

			if (this._open === 'outputs') {
				this._fillDrawer();
			}
		}

		_toggle(kind) {
			this._open = this._open === kind ? null : kind;
			this._fillDrawer();
		}

		_shut() {
			this._open = null;
			this._drawer.remove_all_transitions();
			this._drawer.destroy_all_children();
			this._drawer.height = -1;
			this._drawer.visible = false;
			this._view = null;
			this._syncChips();
		}

		_syncChips() {
			this._output.checked = this._open === 'outputs';

			if (this._lyrics) {
				this._lyrics.checked = this._open === 'lyrics';
			}
		}

		_fillDrawer() {
			this._view = null;
			this._syncChips();

			switch (this._open) {
			case 'outputs': {
				const active = this._activeDevice()?.get_id();

				this._drawer.setContent(this._list(this._devices().map(device => [
					[device.description, device.origin].filter(Boolean).join(' – '), device.get_gicon(), device.get_id() === active,
					() => this._outputs._activateDevice(device),
				])));
				break;
			}
			case 'players':
				this._drawer.setContent(this._list(this._players.list.map(player => [
					player.source.title ?? '', player.source.icon, player === this._players.current,
					() => this._players.choose(player),
				])));
				break;
			case 'lyrics':
				this._view = new LyricsView(time => this._players.seek(time));
				this._drawer.setContent(this._view);
				this._loadLyrics();
				break;
			default:
				this._drawer.setContent(null);
			}
		}

		_list(rows) {
			const box = new St.BoxLayout({ style_class: 'glass-list', orientation: Clutter.Orientation.VERTICAL, x_expand: true });

			for (const [name, gicon, active, choose] of rows) {
				const content = new St.BoxLayout({ x_expand: true });
				const label = line('');
				const button = new St.Button({ style_class: 'glass-row', child: content, can_focus: true, x_expand: true });

				label.text = name;
				label.x_expand = true;
				label.y_align = Clutter.ActorAlign.CENTER;
				content.add_child(new St.Icon({ gicon, fallback_icon_name: 'audio-x-generic-symbolic' }));
				content.add_child(label);

				if (active) {
					content.add_child(new St.Icon({ icon_name: 'object-select-symbolic' }));
					button.add_accessible_state(Atk.StateType.CHECKED);
				}

				button.label_actor = label;
				button.connect('clicked', () => {
					choose();
					this._toggle(this._open);
				});
				box.add_child(button);
			}

			return box;
		}

		async _loadLyrics() {
			const { _view: view, _key: key } = this;
			let lines = [];
			let failed = false;

			try {
				lines = await findLyrics(this._players.track, this._online, this._cancellable);
			} catch (error) {
				failed = true;
				console.debug(`glass-surfaces: lyrics: ${error.message}`);
			}

			// The drawer closed, or another track came on.
			if (this._cancellable.is_cancelled() || view !== this._view || key !== this._key) {
				return;
			}

			if (lines.length) {
				view.setLines(lines);
				view.follow(this._players.position);
			} else if (failed) {
				view.say('Could not reach the lyrics service.');
			} else {
				view.say(this._online ? 'No lyrics for this one.'
					: 'No lyrics with this one. The settings of Glass Surfaces can look for them online.');
			}
		}

		/** @param {{surface: object, color: number[]} | null} cover */
		setCover(cover) {
			this._cover.setPicture(cover?.surface ?? null);
			this._tint.setColor(cover?.color ?? null);
		}

		update() {
			const { track, list, name, key, playing, shuffle, loop } = this._players;

			this._title.text = track.title;
			this._artist.text = track.artist || track.album;
			this._artist.visible = Boolean(this._artist.text);
			this._sourceLabel.text = list.length > 1 ? `${name}  ▾` : name;
			this._source.reactive = this._source.can_focus = list.length > 1;
			this._raise.accessible_name = `Open ${name}`;
			this._transport.update();
			this._shuffle.visible = shuffle !== undefined;
			this._shuffle.checked = shuffle === true;
			this._loop.visible = loop !== undefined;
			this._loop.checked = loop !== undefined && loop !== 'None';
			this._loop.icon_name = loop === 'Track' ? 'media-playlist-repeat-song-symbolic' : 'media-playlist-repeat-symbolic';
			this._loop.accessible_name = LOOP_NAMES[loop] ?? 'Repeat';
			this._seek.visible = this._times.visible = track.length > 0;
			this._seek.reactive = this._seek.can_focus = this._players.canSeek;

			if (playing !== this._playing) {
				this._playing = playing;
				this._cover.ease({
					scale_x: playing ? 1 : 0.88, scale_y: playing ? 1 : 0.88,
					duration: 450, mode: Clutter.AnimationMode.EASE_OUT_BACK,
				});
			}

			if (key !== this._key) {
				this._key = key;

				if (this._open === 'lyrics') {
					this._view.say('Looking for lyrics…');
					this._loadLyrics();
				}
			}

			if (this._open === 'players') {
				if (list.length > 1) {
					this._fillDrawer();
				} else {
					this._toggle('players');
				}
			}

			this._syncTimer();
		}

		_syncTimer() {
			if (this.mapped) {
				this._paint();
			}

			if (this.mapped && this._players.playing) {
				this._timer ??= repeat(TICK, () => {
					// Browsers and others jump without a word.
					this._players.askPosition();
					this._paint();
				});
			} else {
				this._stop();
			}
		}

		_stop() {
			if (this._timer) {
				GLib.source_remove(this._timer);
				this._timer = null;
			}
		}

		_paint() {
			const { position, track: { length } } = this._players;

			this._view?.follow(position);

			if (this._dragging || !length) {
				return;
			}

			this._painting = true;
			this._seek.value = position / length;
			this._painting = false;
			this._showTimes(position);
		}

		_showTimes(position) {
			const { length } = this._players.track;
			const passed = clock(position);
			const left = `-${clock(length - Math.floor(position))}`;

			if (this._passed.text !== passed) {
				this._passed.text = passed;
			}

			if (this._left.text !== left) {
				this._left.text = left;
			}
		}

		_jump() {
			this._players.seek(this._seek.value * this._players.track.length);
			this._paint();
		}
	}
);

/** The capsule in the top bar. It is only there while there is something to play. */
class BarHost {
	constructor(players, settings) {
		this._players = players;
		this._always = settings.get_boolean('media-controls');
		this._capsule = new Capsule('Now playing');
		this._capsule.add_style_class_name('glass-media-capsule');

		const { menu } = this._capsule;

		this.card = new Card(players, {
			surface: menu.box, locked: false, online: settings.get_boolean('lyrics-online'), close: () => menu.close(),
		});
		this._capsule.card.actor.add_child(this.card);

		const row = new St.BoxLayout({ style_class: 'glass-capsule', y_align: Clutter.ActorAlign.FILL });

		this._cover = new Cover('small');
		this._title = line('glass-capsule-title');
		this._title.y_align = Clutter.ActorAlign.CENTER;
		this._equalizer = new Equalizer();
		this._buttons = new St.BoxLayout({ y_align: Clutter.ActorAlign.CENTER });
		this._transport = new Transport(players, 'glass-mini');
		this._transport.buttons.forEach(button => {
			// The card has the same buttons for the keyboard.
			button.can_focus = false;
			this._buttons.add_child(button);
		});
		this._controls = new Fold(this._buttons, Infinity, this._always);
		[this._cover, new Fold(this._title, 40), this._equalizer, this._controls].forEach(actor => row.add_child(actor));
		this._capsule.add_child(row);

		// A press on a button in the capsule is not one on the capsule.
		this._capsule._clickGesture.connect('should-handle-sequence',
			(_gesture, event) => !this._buttons.contains(global.stage.get_event_actor(event)));
		this._capsule.connect('notify::hover', () => this._syncControls());
		menu.connect('open-state-changed', () => this._syncControls());

		const scroll = new Clutter.ScrollController({
			flags: Clutter.ScrollControllerFlags.SCROLL_VERTICAL | Clutter.ScrollControllerFlags.PHYSICAL_DIRECTION,
		});

		scroll.connect('scroll', (_controller, _sprite, _source, _dx, dy) =>
			Main.panel.statusArea.quickSettings._volumeOutput?._onScroll(null, 0, dy));
		this._capsule.add_action(scroll);
		Main.panel.addToStatusArea('glass-surfaces-media', this._capsule,
			Main.panel.statusArea['glass-surfaces-logo'] ? 1 : 0, 'left');
	}

	destroy() {
		this._capsule.destroy();
	}

	_syncControls() {
		this._controls.setOpen(this._always || (this._capsule.hover && !this._capsule.menu.isOpen));
	}

	setCover(cover) {
		this._cover.setPicture(cover?.surface ?? null);
	}

	update() {
		const { current, track, playing } = this._players;

		this._capsule.visible = Boolean(current);
		this._title.text = track.title;
		this._capsule.accessible_name = `Now playing: ${track.title}`;
		this._equalizer.setPlaying(playing);
		this._transport.update();
	}
}

/** The card below the clock of the lock screen. */
class LockHost {
	constructor(players, dialog) {
		this._players = players;
		this._list = dialog._notificationsBox;
		this._bin = new St.BoxLayout({ style_class: 'glass-lock-card', x_expand: true });

		// Only the wallpaper: a clone of the windows would show them to anyone.
		if (!St.Settings.get().high_contrast) {
			this._bin.add_child(new GlassPane(this._bin, { behind: [dialog._backgroundGroup] }));
		}

		this.card = new Card(players, { surface: this._bin, locked: true, online: false, close: () => {} });
		this._bin.add_child(this.card);
		this._list._notificationBox.insert_child_at_index(this._bin, 0);
	}

	destroy() {
		this._bin.destroy();
		this._list._updateVisibility();
	}

	setCover() {}

	update() {
		this._bin.visible = Boolean(this._players.current);
		this._list._updateVisibility();
	}
}

/** Takes the players out of a list of notifications of the Shell, as they would be there twice. */
class Hidden {
	constructor(list, players) {
		this._list = list;
		list._mediaSource.disconnectObject(list);
		[...players.keys()].forEach(player => list._removePlayer(player));
	}

	restore() {
		const { _list: list } = this;

		list._mediaSource.connectObject(
			'player-added', (_source, player) => list._addPlayer(player),
			'player-removed', (_source, player) => list._removePlayer(player),
			list);
		list._mediaSource.players.forEach(player => list._addPlayer(player));
	}
}

function lockDialog() {
	const search = actor => actor instanceof UnlockDialog ? actor
		: actor.get_children().reduce((found, child) => found ?? search(child), null);

	return Main.layoutManager.screenShieldGroup.get_children().reduce((found, child) => found ?? search(child), null);
}

/** Whether the owner of the computer lets this app show itself while it is locked. */
function mayShow(player) {
	const policy = MessageTray.NotificationPolicy.newForApp(player.app);
	const allowed = policy.enable && policy.showInLockScreen;

	policy.destroy();

	return allowed;
}

export class Media {
	/** On the lock screen as well. */
	static onLock = true;

	constructor(settings, _path, locked) {
		const dialog = locked ? lockDialog() : null;

		this._cancellable = new Gio.Cancellable();
		this._cover = '';

		if (locked && !dialog) {
			return;
		}

		this._players = new Players(() => this._update(), locked ? mayShow : undefined);

		const list = locked ? dialog._notificationsBox : Main.panel.statusArea.dateMenu._messageList._messageView;

		try {
			this._host = locked ? new LockHost(this._players, dialog) : new BarHost(this._players, settings);
			this._hidden = new Hidden(list, locked ? list._players : list._playerToMessage);
			this._dialog = dialog;
			// It takes the card along.
			dialog?.connectObject('destroy', () => (this._dialog = this._host = this._hidden = null), this);
			this._update();
		} catch (error) {
			this.destroy();
			throw error;
		}
	}

	destroy() {
		this._cancellable.cancel();
		this._players?.destroy();

		// Unlocked: the card slides away with the lock screen, which takes it along.
		const leaves = this._dialog && !Main.sessionMode.isLocked;

		this._dialog?.disconnectObject(this);

		if (!leaves) {
			this._host?.destroy();
			this._hidden?.restore();
		}

		this._host = this._hidden = this._players = null;
	}

	_update() {
		if (!this._host) {
			return;
		}

		this._host.update();
		this._host.card.update();

		// Some use the same address for every picture.
		const wanted = `${this._players.track.cover}\n${this._players.key}`;

		if (wanted !== this._cover) {
			this._cover = wanted;
			this._loadCover(wanted);
		}
	}

	async _loadCover(wanted) {
		const cover = await loadCover(this._players.track.cover, this._cancellable);

		if (this._host && !this._cancellable.is_cancelled() && wanted === this._cover) {
			this._host.setCover(cover);
			this._host.card.setCover(cover);
		}
	}
}
