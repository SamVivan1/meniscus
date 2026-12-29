// One highlight per menu or switcher, which glides from row to row like a drop instead of going out here and on again there.
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

import { PopupBaseMenuItem } from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { Spring } from './liquid.js';
import { motionAllowed } from './motion.js';
import { GlassPane } from './pane.js';
import { perf } from './perf.js';

// Rows of our own cards, which are plain buttons.
const ROWS = ['glass-row', 'glass-tray-cell'];
const BOXES = ['popup-menu-content', 'quick-toggle-menu'];
const [FADE_IN, FADE_OUT] = [120, 260];
const ORIGIN_3D = new Graphene.Point3D();

const isRow = actor => actor instanceof PopupBaseMenuItem || ROWS.some(name => actor.has_style_class_name?.(name));
const isChosen = row => row instanceof PopupBaseMenuItem ? row.active : row.hover || row.has_key_focus();

/** What holds all rows that the highlight can reach: what scrolls, or else the menu. */
function hostOf(row) {
	for (let actor = row.get_parent(); actor; actor = actor.get_parent()) {
		if (actor.get_parent() instanceof St.ScrollView || BOXES.some(name => actor.has_style_class_name?.(name))) {
			return actor instanceof St.BoxLayout ? actor : null;
		}
	}

	return null;
}

const Glide = GObject.registerClass(
	class GlassSurfacesGlide extends St.Widget {
		_init(host) {
			super._init();
			// It changes its size with every frame, and nothing around it has to be laid out for that.
			this.set_no_layout(true);
			this._drop = new St.Widget({ style_class: 'glass-glide', opacity: 0 });
			this._drop.set_pivot_point(0.5, 0.5);
			this._baseWidth = 0;
			this._baseHeight = 0;
			this.add_child(this._drop);
			this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
			this._baseStiffness = 420;
			this._baseDamping = 0.72;
			this._springs = [0, 0, 0, 0].map(value => new Spring(value, this._baseStiffness, this._baseDamping));
			// Below the rows, on top of the glass.
			let hostAlive = true;
			host.connectObject('destroy', () => {
				hostAlive = false;
			}, this);
			host.insert_child_at_index(this, host.get_first_child() instanceof GlassPane ? 1 : 0);
			host.add_style_class_name('glass-gliding');
			this._timeline = new Clutter.Timeline({ actor: this._drop, duration: 1000, repeat_count: -1 });
			this._timeline.connect('new-frame', () => this._tick(this._timeline.get_delta() / 1000));
			this.connect('destroy', () => {
				this._timeline.stop();
				if (hostAlive) {
					hostAlive = false;
					try {
						host.disconnectObject(this);
					} catch {}
					try {
						host.remove_style_class_name('glass-gliding');
					} catch {}
				}
			});
		}

		get row() {
			return this._row ?? null;
		}

		vfunc_get_preferred_width() {
			return [0, 0];
		}

		vfunc_get_preferred_height() {
			return [0, 0];
		}

		// In the corner of its host, whatever slot that hands out.
		vfunc_allocate(_box) {
			super.vfunc_allocate(new Clutter.ActorBox());
		}

		/** @param {?St.Widget} row to go to, or nothing to fade out, `softly` or at once */
		go(row, softly = true) {
			if (row === this.row) {
				return;
			}

			this._row = row;

			if (row) {
				const radius = row.get_theme_node().get_border_radius(St.Corner.TOPLEFT) / this._scale;

				if (radius !== this._lastRadius) {
					this._lastRadius = radius;
					this._drop.style = `border-radius: ${radius}px;`;
				}

				if (this._drop.opacity === 0 || !motionAllowed()) {
					this._aim();
					this._springs.forEach(spring => spring.settle());
					this._draw();
				}

				this._syncSpringTuning();
				this._timeline.start();
			}

			this._drop.ease({
				opacity: row ? 255 : 0,
				duration: motionAllowed() && softly ? row ? FADE_IN : FADE_OUT : 0,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			});
		}

		tune(stiffness, damping) {
			this._baseStiffness = stiffness;
			this._baseDamping = damping;
			this._syncSpringTuning();
		}

		_syncSpringTuning() {
			const effectiveStiffness = perf.stiffness(this._baseStiffness);
			const effectiveDamping = perf.damping(this._baseDamping);

			this._springs.forEach(spring => spring.tune(effectiveStiffness, effectiveDamping));
		}

		/** In the accent color, where the theme has one for it. */
		light(on) {
			this._drop[on ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('selected');
		}

		_setBaseSize(width, height) {
			const baseWidth = Math.max(1, Math.round(width));
			const baseHeight = Math.max(1, Math.round(height));

			if (baseWidth !== this._baseWidth || baseHeight !== this._baseHeight) {
				this._baseWidth = baseWidth;
				this._baseHeight = baseHeight;
				this._drop.set_size(baseWidth, baseHeight);
			}
		}

		/** To where the row is now, which may be moving itself. */
		_aim() {
			const row = this._row;
			const parent = this.get_parent();

			if (!row || !parent) {
				return;
			}

			// Also where a list between the two has scrolled to.
			const { x, y } = row.apply_relative_transform_to_point(parent, ORIGIN_3D);
			const width = row.allocation.get_width() * row.scale_x;
			const height = row.allocation.get_height() * row.scale_y;

			if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
				return;
			}

			const springs = this._springs;

			this._setBaseSize(width, height);
			springs[0].target = x;
			springs[1].target = y;
			springs[2].target = width;
			springs[3].target = height;
		}

		_tick(seconds) {
			if (this._row) {
				this._aim();
			}

			const springs = this._springs;
			const restEpsilon = 0.1 * perf.restScale();
			let allRest = true;

			for (let i = 0; i < 4; i++) {
				const spring = springs[i];

				spring.step(seconds);

				if (!spring.rests(restEpsilon)) {
					allRest = false;
				}
			}

			// While a row is lit it stays awake only as long as something moves.
			if (allRest && !this._row?.get_transition('translation-y')) {
				this._timeline.stop();
			}

			this._draw();
		}

		/** Wakes up when the row that it is on moves. */
		wake() {
			if (this._row && !this._timeline.is_playing()) {
				this._syncSpringTuning();
				this._timeline.start();
			}
		}

		_draw() {
			const springs = this._springs;
			const x = springs[0].value;
			const y = springs[1].value;
			const width = springs[2].value;
			const height = springs[3].value;

			if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
				return;
			}

			// Longer the faster it goes, like a drop.
			const maxStretch = 12 * this._scale;
			const longer = Math.min(maxStretch, Math.abs(springs[2].velocity) / 90);
			const higher = Math.min(maxStretch, Math.abs(springs[3].velocity) / 90);
			const baseWidth = this._baseWidth || Math.max(1, width);
			const baseHeight = this._baseHeight || Math.max(1, height);

			if (!this._baseWidth || !this._baseHeight) {
				this._setBaseSize(baseWidth, baseHeight);
			}

			// Scale on the GPU instead of resizing every frame, which would re-rasterize border-radius and shadow.
			this._drop.set_scale(Math.max(1, width + longer) / baseWidth, Math.max(1, height + higher) / baseHeight);
			this._drop.translation_x = x + (width - baseWidth) / 2;
			this._drop.translation_y = y + (height - baseHeight) / 2;
		}
	}
);

export class Glides {
	constructor() {
		// Host -> its highlight.
		this._glides = new Map();
		this._rows = new Set();
		// A row of a menu takes the keyboard as soon as it is the one, also below the pointer.
		global.stage.connectObject('notify::key-focus', () => this.reach(global.stage.key_focus), this);
	}

	destroy() {
		try {
			global.stage.disconnectObject(this);
		} catch {}
		const rows = [...this._rows];
		this._rows.clear();
		rows.forEach(row => {
			try {
				row.disconnectObject(this);
			} catch {}
		});
		const glides = [...this._glides.values()];
		this._glides.clear();
		glides.forEach(glide => {
			try {
				glide.destroy();
			} catch {}
		});
	}

	get hasActive() {
		for (const glide of this._glides.values()) {
			if (glide.row || glide._drop.opacity > 0) {
				return true;
			}
		}

		return false;
	}

	/** The pointer or the keyboard is on `actor`. From here on its row tells by itself when it is the one. */
	reach(actor) {
		while (actor && !isRow(actor)) {
			actor = actor.get_parent();
		}

		if (!actor || this._rows.has(actor) || St.Settings.get().high_contrast) {
			return;
		}

		const row = actor;
		const sync = () => this._sync(row);
		const cachedHost = hostOf(row);
		const wake = () => {
			const glide = this._glides.get(cachedHost ?? hostOf(row));

			if (glide?.row === row) {
				glide.wake();
			}
		};

		this._rows.add(row);
		row.connectObject(
			row instanceof PopupBaseMenuItem ? 'notify::active' : 'notify::hover', sync,
			'key-focus-in', sync,
			'key-focus-out', sync,
			// Its page made way for another one.
			'notify::mapped', sync,
			'notify::allocation', wake,
			'notify::translation-y', wake,
			'destroy', () => {
				this._rows.delete(row);
				this._glides.forEach(glide => glide.row === row && glide.go(null));
			},
			this);
		sync();
	}

	/** The switcher `list` is at `item`, or only at a window of it when `outlined`. */
	choose(list, item, outlined) {
		if (St.Settings.get().high_contrast) {
			return;
		}

		let glide = this._glides.get(list);

		if (!glide) {
			glide = this._add(list);
			// It goes far, and a swing at the end would leave the glass.
			glide.tune(600, 1);

			const wake = () => glide.wake();
			// The list lays out only the children that it knows.
			const place = () => glide.allocate(new Clutter.ActorBox());

			list.connectObject('notify::allocation', () => {
				place();
				wake();
			}, glide);
			list._scrollView.hadjustment.connectObject('notify::value', wake, glide);
			place();
		}

		if (item !== glide.row) {
			const wake = () => glide.wake();

			glide.row?.disconnectObject(glide);
			item.connectObject(
				'notify::allocation', wake,
				'notify::translation-y', wake,
				'notify::scale-x', wake,
				'destroy', () => glide.go(null),
				glide);
			glide.go(item);
		}

		glide.light(!outlined);
	}

	_add(host) {
		const glide = new Glide(host);

		glide.connect('destroy', () => this._glides.delete(host));
		this._glides.set(host, glide);

		return glide;
	}

	_sync(row) {
		if (!row.mapped || !isChosen(row)) {
			this._glides.forEach(glide => glide.row === row && glide.go(null, row.mapped));
			return;
		}

		const host = hostOf(row);

		if (host) {
			(this._glides.get(host) ?? this._add(host)).go(row);
		}
	}
}
