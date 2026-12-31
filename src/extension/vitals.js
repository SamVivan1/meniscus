// How the computer is doing: pinned numbers in the top bar, and a card with everything there is to know.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';
import Cairo from 'cairo';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { Capsule } from './capsule.js';
import { Spring } from './liquid.js';
import { motionAllowed } from './motion.js';
import { perf } from './perf.js';
import { arrange, format, full, highest, level, part, short, widest } from './readings.js';
import { CATEGORIES, Sensors } from './sensors.js';

const COLUMNS = 4;
const WIDE = ['processor', 'network', 'storage'];
const CHARTS = { processor: 'processor/usage', network: 'network/download' };
const NOTES = { network: ' ↓', storage: ' free', system: 'load' };
const HISTORY = 40;
// Speeds take two readings, and nobody wants to wait a whole interval for the first.
const SECOND_LOOK = 700;

function line(style = '') {
	const label = new St.Label({ style_class: style, y_align: Clutter.ActorAlign.CENTER });

	label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
	return label;
}

function setLevel(actor, name) {
	if (actor._vitalLevel === name) {
		return;
	}

	actor._vitalLevel = name;

	for (const other of ['warm', 'hot']) {
		if (other === name) {
			actor.add_style_class_name(other);
		} else {
			actor.remove_style_class_name(other);
		}
	}
}

/** A number that takes the same room whatever it says, so that nothing around it moves. */
const Steady = GObject.registerClass(
	class GlassSurfacesSteady extends St.Label {
		_init(template) {
			super._init({ y_align: Clutter.ActorAlign.CENTER });
			this._template = template;

			for (const signal of ['style-changed', 'resource-scale-changed']) {
				this.connect(signal, () => (this._room = null));
			}
		}

		vfunc_get_preferred_width(forHeight) {
			if (!this._room) {
				// A copy of its own, as get_font_description() frees what it does not own.
				const layout = this.clutter_text.get_layout().copy();

				layout.set_width(-1);
				layout.set_text(this._template, -1);
				this._room = Math.ceil(layout.get_pixel_size()[0] / this.get_resource_scale());
			}

			const width = Math.max(this._room, super.vfunc_get_preferred_width(forHeight)[1]);

			return [width, width];
		}
	}
);

/** How far something is, around its icon. */
const Ring = GObject.registerClass(
	class GlassSurfacesRing extends St.Widget {
		_init(gicon) {
			super._init({ style_class: 'glass-ring', layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER });
			this._part = 0;
			this._circle = new St.DrawingArea({ x_expand: true, y_expand: true });
			this._circle.connect('repaint', () => this._paint());
			this.add_child(this._circle);
			this.add_child(new St.Icon({
				gicon, x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
			}));
		}

		setPart(value) {
			if (Math.abs(value - this._part) < 0.004) {
				return;
			}

			this._part = value;
			this._circle.queue_repaint();
		}

		_paint() {
			const context = this._circle.get_context();
			const [width, height] = this._circle.get_surface_size();
			const { red, green, blue } = this.get_theme_node().get_foreground_color();
			const thick = width / 9;
			const top = -Math.PI / 2;

			context.setLineWidth(thick);

			for (const [end, strength] of [[1, 0.25], [this._part, 1]]) {
				if (end > 0) {
					context.setSourceRGBA(red / 255, green / 255, blue / 255, strength);
					context.arc(width / 2, height / 2, (width - thick) / 2, top, top + end * 2 * Math.PI);
					context.stroke();
				}
			}

			context.$dispose();
		}
	}
);

/**
 * The same thing in several sizes, of which the largest that fits shows. It gives way like a Fold does: what the Shell
 * hands out decides, and without any room it is gone. So whatever else is in the top bar, the system icons stay whole.
 * Smoothly morphs pill width and crossfades stages on a critically-damped spring with zero idle CPU/GPU cost.
 */
const snapSpring = (spring, value) => {
	spring.target = value;
	spring.settle();
};

const Stages = GObject.registerClass({
	Signals: { 'shown-changed': {} },
}, class GlassSurfacesStages extends St.Widget {
	_init(params) {
		super._init({ clip_to_allocation: true, ...params });
		this._emitLaterId = 0;
		this._shown = null;
		this._outgoing = null;
		this._animatingFade = false;
		this._hasShownOnce = false;
		this._widthReady = false;
		this._widthSpring = new Spring(0, 560, 0.94);
		this._fade = new Spring(1, 520, 0.94);
		this._timeline = null;
		this.connect('destroy', () => {
			this._stopTimeline();

			if (this._emitLaterId) {
				global.compositor.get_laters().remove(this._emitLaterId);
				this._emitLaterId = 0;
			}

			this._outgoing = null;
			this._shown = null;
		});
	}

	// From wide to narrow.
	setStages(stages) {
		this._shown = null;
		this._outgoing = null;
		this._animatingFade = false;
		snapSpring(this._fade, 1);
		this.destroy_all_children();
		stages.forEach(stage => {
			stage.set_pivot_point(0.5, 0.5);
			stage.opacity = 0;
			this.add_child(stage);
		});
	}

	get shown() {
		return this._shown ?? null;
	}

	/** The largest one that fits into `width`, and how wide it is. */
	pick(width) {
		return this.get_children().map(stage => [stage, stage.get_preferred_width(-1)[1]])
			.find(([, wanted]) => wanted <= width + 0.5) ?? [null, 0];
	}

	/** Animated width handed to Capsule.vfunc_allocate, strictly clamped to availableWidth. */
	fitWidth(availableWidth) {
		const room = Math.max(0, availableWidth);
		const [, targetWidth] = this.pick(room);

		if (!this._widthReady) {
			this._widthReady = true;
			snapSpring(this._widthSpring, targetWidth);
			return Math.min(room, targetWidth);
		}

		if (Math.abs(targetWidth - this._widthSpring.target) > 0.5) {
			if (targetWidth <= 0 || room <= 0) {
				// Squeezed out completely during a collision: settle immediately so no ghost frame lingers.
				this._stopTimeline();
				snapSpring(this._widthSpring, 0);
				snapSpring(this._fade, 1);
				this._outgoing = null;
				this._animatingFade = false;
				return 0;
			}

			if (motionAllowed() && this.mapped) {
				// Start smoothly from whichever is narrower so shrinking never stalls behind availableWidth.
				this._widthSpring.value = Math.min(this._widthSpring.value, room);
				this._widthSpring.target = targetWidth;
				this._startTimeline();
			} else {
				this._stopTimeline();
				snapSpring(this._widthSpring, targetWidth);
			}
		}

		if (!this._timeline?.is_playing()) {
			return Math.min(room, targetWidth);
		}

		return Math.min(room, Math.max(0, Math.round(this._widthSpring.value)));
	}

	_startTimeline() {
		if (!this._timeline) {
			this._timeline = new Clutter.Timeline({ actor: this, duration: 1000, repeat_count: -1 });
			this._timeline.connect('new-frame', () => this._tick(this._timeline.get_delta() / 1000));
		}

		if (!this._timeline.is_playing()) {
			this._timeline.start();
		}
	}

	_stopTimeline() {
		this._timeline?.stop();
	}

	_applyVisuals() {
		const p = Math.clamp(this._fade.value, 0, 1);
		const animating = this._animatingFade && p < 0.99;

		for (const stage of this.get_children()) {
			if (stage === this._shown) {
				const alpha = animating ? p : 1;
				const scale = animating ? 0.9 + 0.1 * p : 1;

				stage.opacity = Math.round(255 * alpha);
				stage.set_scale(scale, scale);
			} else if (animating && stage === this._outgoing) {
				const outAlpha = Math.clamp(1 - p * 1.45, 0, 1);
				const outScale = 1 - 0.1 * p;

				stage.opacity = Math.round(255 * outAlpha);
				stage.set_scale(outScale, outScale);
			} else {
				stage.opacity = 0;
				stage.set_scale(1, 1);
			}
		}
	}

	_tick(seconds) {
		const dt = Math.min(seconds, 1 / 30);

		perf.sample(dt);
		this._widthSpring.step(dt);
		this._fade.step(dt);

		const widthDone = this._widthSpring.rests(0.4);
		const fadeDone = this._fade.rests(0.01);

		if (widthDone && fadeDone) {
			this._widthSpring.settle();
			this._fade.settle();
			this._outgoing = null;
			this._animatingFade = false;
			this._stopTimeline();
		}

		this._applyVisuals();
		this.queue_relayout();
	}

	vfunc_get_preferred_width(_forHeight) {
		return [0, Math.max(0, ...this.get_children().map(stage => stage.get_preferred_width(-1)[1]))];
	}

	vfunc_get_preferred_height(_forWidth) {
		return [0, Math.max(0, ...this.get_children().map(stage => stage.get_preferred_height(-1)[1]))];
	}

	vfunc_allocate(box) {
		this.set_allocation(box);

		const [rawWidth, height] = [box.get_width(), box.get_height()];
		const width = Math.max(0, rawWidth);
		const stages = this.get_children();
		const widths = stages.map(stage => stage.get_preferred_width(-1)[1]);
		const previous = this._shown;

		if (width <= 0) {
			this._shown = null;
			this._outgoing = null;
			this._animatingFade = false;
			snapSpring(this._fade, 1);
			this._applyVisuals();
			stages.forEach((stage, index) => {
				stage.allocate(new Clutter.ActorBox({ x1: -widths[index], y1: 0, x2: 0, y2: height }));
			});
			return;
		}

		// Pick against the target width when morphing so the incoming stage stays selected during shrink/grow.
		const pickWidth = this._timeline?.is_playing() ? this._widthSpring.target : width;
		const [next] = this.pick(pickWidth);

		this._shown = next;

		if (next !== previous) {
			if (this._hasShownOnce && next && motionAllowed() && this.mapped) {
				const alreadyFading = this._animatingFade && this._fade.value > 0.15;

				this._outgoing = stages.includes(previous) ? previous : null;
				this._animatingFade = true;
				this._fade.value = alreadyFading ? Math.min(this._fade.value, 0.35) : 0;
				this._fade.velocity = 0;
				this._fade.target = 1;
				this._startTimeline();
			} else {
				this._outgoing = null;
				this._animatingFade = false;
				snapSpring(this._fade, 1);
			}

			this._hasShownOnce = true;

			// Emit BEFORE_REDRAW so newly revealed rings/labels refresh on the very same frame before paint.
			if (!this._emitLaterId) {
				this._emitLaterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
					this._emitLaterId = 0;
					this.emit('shown-changed');
					return GLib.SOURCE_REMOVE;
				});
			}
		}

		this._applyVisuals();

		stages.forEach((stage, index) => {
			// Whatever is left over stays on the side of the clock.
			stage.allocate(new Clutter.ActorBox({ x1: width - widths[index], y1: 0, x2: width, y2: height }));
		});
	}
});

/** A bar that fills up. */
const Meter = GObject.registerClass(
	class GlassSurfacesMeter extends St.Widget {
		_init() {
			super._init({ style_class: 'glass-meter', x_expand: true });
			this._bar = new St.Widget({ style_class: 'glass-meter-bar', scale_x: 0 });
			this._bar.add_constraint(new Clutter.BindConstraint({ source: this, coordinate: Clutter.BindCoordinate.SIZE }));
			this.add_child(this._bar);
		}

		setPart(value) {
			if (this._part !== undefined && Math.abs(value - this._part) < 0.002) {
				return;
			}

			this._part = value;
			this._bar.ease({ scale_x: value, duration: 600, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
		}
	}
);

/** What a number did lately. */
const Chart = GObject.registerClass(
	class GlassSurfacesChart extends St.DrawingArea {
		_init(least) {
			super._init({ style_class: 'glass-chart', x_expand: true, y_expand: true, y_align: Clutter.ActorAlign.END });
			this._least = least;
			this._values = [];
		}

		setValues(values) {
			this._values = values;
			this.queue_repaint();
		}

		vfunc_repaint() {
			const context = this.get_context();
			const [width, height] = this.get_surface_size();
			const node = this.get_theme_node();
			const { red, green, blue } = node.get_foreground_color();
			const color = [red / 255, green / 255, blue / 255];
			const round = node.get_border_radius(St.Corner.BOTTOMLEFT) * this.get_resource_scale();
			const top = Math.max(this._least, ...this._values);
			const step = width / (HISTORY - 1);
			const from = width - (this._values.length - 1) * step;

			if (this._values.length > 1) {
				const fade = new Cairo.LinearGradient(0, 0, 0, height);
				let last = null;

				// It goes to the very edge of its tile, which has round corners.
				context.arc(width - round, height - round, round, 0, Math.PI / 2);
				context.arc(round, height - round, round, Math.PI / 2, Math.PI);
				context.lineTo(0, 0);
				context.lineTo(width, 0);
				context.clip();

				this._values.forEach((value, index) => {
					const [x, y] = [from + index * step, height - 3 - (height - 6) * value / top];

					context.curveTo(x - step / 2, last ?? y, x - step / 2, y, x, y);
					last = y;
				});
				context.setLineWidth(height / 22);
				context.setSourceRGBA(...color, 1);
				context.strokePreserve();
				context.lineTo(width, height);
				context.lineTo(from, height);
				context.closePath();
				fade.addColorStopRGBA(0, ...color, 0.53);
				fade.addColorStopRGBA(1, ...color, 0);
				context.setSource(fade);
				context.fill();
			}

			context.$dispose();
		}
	}
);

export class Vitals {
	constructor(settings, path) {
		this._settings = settings;
		this._path = path;
		this._units = {
			fahrenheit: settings.get_string('vitals-temperature') === 'fahrenheit', precise: settings.get_boolean('vitals-precise'),
			binary: settings.get_boolean('vitals-binary'), bits: settings.get_boolean('vitals-bits'),
		};
		this._limits = { heat: settings.get_int('vitals-warm'), use: settings.get_int('vitals-busy') };
		this._interval = settings.get_int('vitals-interval');
		this._sensors = new Sensors({
			interval: this._interval, storage: settings.get_string('vitals-storage'), battery: settings.get_string('vitals-battery'),
			publicAddress: settings.get_boolean('vitals-public-address'),
		});
		this._rows = new Map();
		this._history = new Map();
		this._icons = new Map();
		this._stageShows = new Map();

		this._capsule = new Capsule('System Monitor');
		// Its neighbours keep their distance already, and without any room nothing of it may be left.
		this._capsule.style = '-minimum-hpadding: 0; -natural-hpadding: 0;';
		this._stages = new Stages({ y_expand: true });
		this._stages.connect('shown-changed', () => this._runStageShows());
		this._capsule.add_child(this._stages);
		this._capsule.fit = width => this._stages.fitWidth(width);
		this._pages = new St.Widget({
			style_class: 'glass-vitals', layout_manager: new Clutter.BinLayout(), clip_to_allocation: true, x_expand: true,
		});
		// The stylesheet is the same for both styles, and only the color of the text tells them apart.
		this._pages.connect('style-changed', () => {
			const { red, green, blue } = this._pages.get_theme_node().get_foreground_color();

			this._pages[red + green + blue < 383 ? 'add_style_class_name' : 'remove_style_class_name']('light');
		});
		this._capsule.card.actor.add_child(this._pages);
		this._fillCapsule();
		this._showPage(null, false);

		// Not in full screen, and not while the top bar is hidden for any other reason.
		this._capsule.connect('notify::mapped', () => this._syncTimer());
		this._capsule.menu.connect('open-state-changed', (_menu, opened) => {
			if (opened) {
				this._showPage(null, false);
			}

			this._syncTimer(opened);
		});
		// This key does not start the extension anew, see extension.js: that would close the card in one's hand.
		settings.connectObject('changed::vitals-pinned', () => this._syncPins(), this);
		perf.onStateChange(this, () => this._syncTimer());
		// On the left end of the right side, so that nothing of the system comes after it.
		Main.panel.addToStatusArea('glass-surfaces-vitals', this._capsule, 0, 'right');
		// Once, to know which tiles there are.
		this._refresh(Object.keys(CATEGORIES));
	}

	destroy() {
		perf.disconnectOwner(this);
		this._settings.disconnectObject(this);
		this._keepBattery(false);
		this._sensors.destroy();
		this._stop();
		this._capsule.destroy();
	}

	get _pinned() {
		return this._settings.get_strv('vitals-pinned');
	}

	_icon(category) {
		let icon = this._icons.get(category);

		if (!icon) {
			icon = Gio.FileIcon.new(Gio.File.new_for_path(`${this._path}/icons/${category}-symbolic.svg`));
			this._icons.set(category, icon);
		}

		return icon;
	}

	_syncTimer(soon = false) {
		this._stop();

		if (!this._capsule.mapped && !this._capsule.menu.isOpen) {
			return;
		}

		if (!this._reading) {
			this._refresh();
		}

		const interval = perf.frugalGlass() ? Math.max(this._interval * 2, 6) : this._interval;

		this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, interval, () => {
			this._refresh();
			return GLib.SOURCE_CONTINUE;
		});

		if (soon) {
			this._lookAgain();

			if (this._capsule.menu.isOpen && !this._category) {
				this._prefetchId = GLib.timeout_add_once(GLib.PRIORITY_LOW, 250, () => {
					this._prefetchId = 0;
					this._prefetchDetails();
				});
			}
		}
	}

	_lookAgain() {
		if (this._second) {
			GLib.source_remove(this._second);
		}

		this._second = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, SECOND_LOOK, () => {
			this._second = null;
			this._refresh();
		});
	}

	_stop() {
		for (const name of ['_timer', '_second', '_prefetchId']) {
			if (this[name]) {
				GLib.source_remove(this[name]);
				this[name] = null;
			}
		}
	}

	async _prefetchDetails() {
		if (!this._capsule.menu.isOpen || this._category || this._sensors.gone) {
			return;
		}

		if (this._reading) {
			this._prefetchPending = true;
			return;
		}

		this._reading = true;

		const all = new Map(Object.keys(CATEGORIES).map(category => [category, null]));
		const rows = await this._sensors.read(all);

		this._reading = false;

		if (this._sensors.gone) {
			return;
		}

		rows.forEach((row, id) => this._rows.set(id, row));

		if (this._capsule.menu.isOpen && this._category) {
			this._page.update();
		}

		if (this._missed) {
			this._missed = false;
			this._refresh();
		}
	}

	/** Only what someone can see: ids per category, or null for a page that shows all of it. */
	_wanted(extra) {
		const wanted = new Map();
		const want = id => {
			const category = id.slice(0, id.indexOf('/'));

			if (!wanted.has(category)) {
				wanted.set(category, new Set());
			}

			wanted.get(category)?.add(id);
		};

		this._pinned.forEach(want);

		if (this._capsule.menu.isOpen) {
			if (this._category) {
				wanted.set(this._category, null);
			} else {
				extra = Object.keys(CATEGORIES);
			}
		}

		if (extra.length && !this._sensors.ready) {
			// Which sensors stand for their category is not known before the first reading.
			extra.forEach(category => wanted.set(category, null));
		} else {
			extra.flatMap(category => this._sensors.main(category)).forEach(want);
		}

		return wanted;
	}

	async _refresh(extra = []) {
		// A chip that takes longer than the interval must not pile up readings.
		if (this._reading) {
			this._missed = true;
			return;
		}

		this._reading = true;

		const rows = await this._sensors.read(this._wanted(extra));

		this._reading = false;

		if (this._sensors.gone) {
			return;
		}

		rows.forEach((row, id) => this._rows.set(id, row));

		for (const id of Object.values(CHARTS)) {
			if (Number.isFinite(rows.get(id)?.value)) {
				this._history.set(id, [...this._history.get(id) ?? [], rows.get(id).value].slice(-HISTORY));
			}
		}

		this._update();

		// Someone opened another page meanwhile.
		if (this._missed) {
			this._missed = false;
			this._refresh();
		} else if (this._prefetchPending) {
			this._prefetchPending = false;
			this._prefetchDetails();
		}
	}

	/** The Shell cuts its percentage short before it lets anything else go, even while there is room to take from here. */
	_keepBattery(whole) {
		const text = Main.panel.statusArea.quickSettings?._system?._percentageLabel?.clutter_text;

		if (text) {
			const mode = whole ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END;

			if (text.ellipsize !== mode) {
				text.ellipsize = mode;
			}
		}
	}

	_runStageShows(pins = this._pinned.map(id => this._rows.get(id)).filter(Boolean)) {
		const shown = this._stages.shown;
		const callbacks = shown ? this._stageShows.get(shown) : null;

		if (callbacks) {
			callbacks.forEach(show => show(pins));
		} else {
			this._shows.forEach(show => show(pins));
		}
	}

	_update() {
		// The Shell makes that label some time after it started.
		this._keepBattery(true);

		const pins = this._pinned.map(id => this._rows.get(id)).filter(Boolean);

		if (pins.map(({ id }) => id).join() !== this._shownPins) {
			this._fillCapsule(pins);
		}

		this._runStageShows(pins);

		if (this._capsule.menu.isOpen) {
			this._page.update();
		}
	}

	_syncPins() {
		this._fillCapsule(this._pinned.map(id => this._rows.get(id)).filter(Boolean));
		this._update();
		this._syncTimer(true);
	}

	_fillCapsule(pins = []) {
		const row = () => new St.BoxLayout({ style_class: 'glass-capsule glass-vitals-row', y_expand: true });
		const [wide, brief, single] = [row(), row(), row()];

		[brief, single].forEach(stage => stage.add_style_class_name('brief'));

		this._shownPins = pins.map(({ id }) => id).join();
		this._shows = [];
		this._stageShows.clear();

		const addShow = (stage, callback) => {
			let list = this._stageShows.get(stage);

			if (!list) {
				list = [];
				this._stageShows.set(stage, list);
			}

			list.push(callback);
			this._shows.push(callback);
		};

		for (const pin of pins) {
			wide.add_child(this._number(pin, false, cb => addShow(wide, cb)));
			brief.add_child(pin.kind === 'percent'
				? this._ring(pin, cb => addShow(brief, cb))
				: this._number(pin, true, cb => addShow(brief, cb)));
		}

		if (pins.length) {
			this._addHighest(single, pins, cb => addShow(single, cb));
		} else {
			// Something to open the card with.
			single.add_child(new St.Icon({ style_class: 'system-status-icon', gicon: this._icon('system') }));
		}

		this._stages.setStages([wide, brief, single].filter(stage => stage.get_n_children()));
	}

	_number(pin, brief, register) {
		const box = new St.BoxLayout({ style_class: 'glass-vital', y_align: Clutter.ActorAlign.CENTER });
		const number = new Steady(widest(pin, this._units, brief));

		box.add_child(new St.Icon({ gicon: this._icon(pin.category), y_align: Clutter.ActorAlign.CENTER }));
		box.add_child(number);
		register(() => {
			const now = this._rows.get(pin.id);
			const next = (brief ? short : full)(now, this._units);

			if (number.text !== next) {
				number.text = next;
			}

			setLevel(box, level(now, this._limits));
		});

		return box;
	}

	_ring(pin, register) {
		const ring = new Ring(this._icon(pin.category));

		register(() => {
			const now = this._rows.get(pin.id);

			setLevel(ring, level(now, this._limits));
			ring.setPart(part(now));
		});

		return ring;
	}

	/** One ring, for whichever is the highest right now. */
	_addHighest(box, pins, register) {
		let shown = null;
		const update = now => {
			const top = highest(now);

			if (top.id !== shown?.id) {
				box.destroy_all_children();
				shown = { id: top.id, actor: part(top) === null ? this._plain(top) : new Ring(this._icon(top.category)) };
				box.add_child(shown.actor);
			}

			setLevel(shown.actor, level(top, this._limits));
			shown.actor.setPart?.(part(top));
		};

		register(update);
		update(pins);
	}

	// Without any end there is nothing to go around.
	_plain(pin) {
		return new St.Icon({ style_class: 'system-status-icon', gicon: this._icon(pin.category) });
	}

	/** @param {string | null} category null for the tiles */
	_showPage(category, animate = true) {
		const pages = this._pages;
		const { key_focus: focus } = global.stage;
		const focused = focus && pages.contains(focus);
		const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;

		this._category = category;
		pages.remove_all_transitions();
		pages.destroy_all_children();
		this._page = category ? this._details(category) : this._overview();
		this._page.update();
		pages.add_child(this._page.actor);
		pages.height = -1;

		if (focused) {
			this._page.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
		}

		if (animate) {
			this._page.actor.opacity = 0;
			this._page.actor.translation_x = (category ? 16 : -16) * scale;
			this._page.actor.ease({
				opacity: 255,
				translation_x: 0,
				duration: 220,
				mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
			});
			this._refresh();
			this._lookAgain();
		}
	}

	_header(title, back) {
		const header = new St.BoxLayout({ style_class: 'glass-vitals-header', x_expand: true });
		const note = line('glass-vitals-note');

		if (back) {
			const button = new St.Button({
				style_class: 'icon-button flat', icon_name: 'go-previous-symbolic', accessible_name: 'Back', can_focus: true,
			});

			button.connect('clicked', () => this._showPage(null));
			header.add_child(button);
		}

		const label = line('glass-title');

		label.text = title;
		label.x_expand = true;
		note.opacity = 180;
		header.add_child(label);
		header.add_child(note);

		return { header, note };
	}

	_overview() {
		const actor = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true });
		const { header, note } = this._header('System Monitor', false);
		const layout = new Clutter.GridLayout({ column_homogeneous: true });
		const grid = new St.Widget({ layout_manager: layout, x_expand: true });
		const list = new St.BoxLayout({ x_expand: true });
		// For screens that are too low for all of them.
		const scroll = new St.ScrollView({ child: list, x_expand: true, overlay_scrollbars: true });
		const { scale_factor: scale } = St.ThemeContext.get_for_stage(global.stage);
		let shown = '';
		let tiles = [];

		layout.column_spacing = layout.row_spacing = 10 * scale;
		actor.add_child(header);
		scroll.hscrollbar_policy = St.PolicyType.NEVER;
		list.add_child(grid);
		actor.add_child(scroll);

		return {
			actor,
			update: () => {
				const uptime = this._rows.get('system/uptime');
				const there = Object.keys(CATEGORIES).filter(category => this._mainRows(category).length);

				note.text = uptime ? `Up ${full(uptime, this._units)}` : '';

				if (there.join() !== shown) {
					shown = there.join();
					grid.destroy_all_children();
					tiles = there.map(category => this._tile(category));
					arrange(there.map(category => WIDE.includes(category) ? 2 : 1), COLUMNS)
						.forEach(({ row, column, span }, index) => layout.attach(tiles[index].actor, column, row, span, 1));
				}

				tiles.forEach(tile => tile.update());
			},
		};
	}

	_mainRows(category) {
		return this._sensors.ready ? this._sensors.main(category).map(id => this._rows.get(id)).filter(Boolean) : [];
	}

	_tile(category) {
		const { title, short: brief = title } = CATEGORIES[category];
		const chart = category in CHARTS ? new Chart(category === 'processor' ? 100 : 1e5) : null;
		const box = new St.BoxLayout({
			style_class: 'glass-tile-box', orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_expand: true,
		});
		const layers = new St.Widget({ layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true });
		const head = new St.BoxLayout({ style_class: 'glass-tile-head' });
		const name = line();
		const value = new St.BoxLayout({
			style_class: 'glass-tile-value', y_expand: true, y_align: chart ? Clutter.ActorAlign.START : Clutter.ActorAlign.CENTER,
			// Thousands leave no room beside them.
			orientation: category === 'fan' ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
		});
		const [number, unit] = [line('glass-tile-number'), line('glass-tile-unit')];
		const meter = new Meter();
		const button = new St.Button({ style_class: `glass-tile ${category}`, can_focus: true, x_expand: true, child: layers });

		name.text = brief;
		head.add_child(new St.Icon({ gicon: this._icon(category), y_align: Clutter.ActorAlign.CENTER }));
		head.add_child(name);
		number.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
		unit.y_align = Clutter.ActorAlign.END;
		value.add_child(number);
		value.add_child(unit);
		[head, value, meter].forEach(child => box.add_child(child));

		if (chart) {
			layers.add_child(chart);
		}

		layers.add_child(box);
		button.connect('clicked', () => this._showPage(category));

		return {
			actor: button,
			update: () => {
				const rows = this._mainRows(category);
				const [main] = rows;

				if (!main) {
					return;
				}

				const text = format(main, this._units);
				const filled = rows.find(row => part(row) !== null);

				number.text = text.number;
				unit.text = `${text.unit}${NOTES[category] ?? ''}`;
				button.accessible_name = `${title}: ${full(main, this._units)}`;
				setLevel(button, level(filled ?? main, this._limits));
				meter.visible = Boolean(filled) && !chart;

				if (filled) {
					meter.setPart(part(filled));
				}

				chart?.setValues(this._history.get(CHARTS[category]) ?? []);
			},
		};
	}

	_details(category) {
		const actor = new St.BoxLayout({ style_class: category, orientation: Clutter.Orientation.VERTICAL, x_expand: true });
		const { header, note } = this._header(CATEGORIES[category].title, true);
		const list = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true });
		const scroll = new St.ScrollView({ style_class: 'glass-vitals-list', child: list, x_expand: true, overlay_scrollbars: true });
		let shown = '';
		let entries = [];

		scroll.hscrollbar_policy = St.PolicyType.NEVER;
		note.text = 'Pin to show in the top bar';
		actor.add_child(header);
		actor.add_child(scroll);

		return {
			actor,
			update: () => {
				const rows = [...this._rows.values()].filter(row => row.category === category);

				scroll.style = rows.length ? '' : 'min-height: 240px;';

				if (rows.map(({ id }) => id).join() !== shown) {
					shown = rows.map(({ id }) => id).join();
					list.destroy_all_children();
					entries = rows.map(row => this._entry(row));
					entries.forEach(entry => list.add_child(entry.actor));
				}

				entries.forEach(entry => entry.update());
			},
		};
	}

	_entry({ id, name, kind }) {
		const pins = kind !== 'text';
		const box = new St.BoxLayout({ x_expand: true });
		const [title, value] = [line(), line('glass-vitals-value')];
		const pin = new St.Icon({ icon_name: 'view-pin-symbolic', y_align: Clutter.ActorAlign.CENTER });
		const button = new St.Button({
			style_class: 'glass-row', child: box, can_focus: pins, reactive: pins, toggle_mode: pins, x_expand: true,
		});

		title.text = name;
		title.x_expand = true;
		[title, value, pin].forEach(child => box.add_child(child));
		button.connect('clicked', () => {
			const others = this._pinned.filter(other => other !== id);

			this._settings.set_strv('vitals-pinned', others.length < this._pinned.length ? others : [...others, id]);
		});

		return {
			actor: button,
			update: () => {
				const row = this._rows.get(id);

				value.text = full(row, this._units);
				button.accessible_name = `${name}: ${value.text}`;
				button.checked = this._pinned.includes(id);
				pin.opacity = !pins ? 0 : button.checked ? 255 : 70;
				setLevel(value, level(row, this._limits));
			},
		};
	}
}
