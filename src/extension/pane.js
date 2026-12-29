import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { LensEffect } from './lens.js';
import { Jelly } from './motion.js';
import { perf } from './perf.js';

// Same frost as samvivan-gnome-widget: a heavier one would smear away the distortion at the rim.
export const BLUR_RADIUS = 9;

// Backdrop kept around the pane so the blur and the lens never sample past its edge.
export const LENS_MARGIN = 24;

// Shared pre-blurred wallpaper actor used by all surfaces in frugal / power-saver mode (zero live BlurEffect FBOs).
let frugalBackdrop = null;

export function setFrugalBackdrop(actor) {
	frugalBackdrop = actor ?? null;
}

export function getFrugalBackdrop() {
	return frugalBackdrop;
}

function bind(source, coordinate, offset = 0) {
	return new Clutter.BindConstraint({source, coordinate, offset});
}

/** Blur and lens over a backdrop, without any idea of where it is or what is behind it. */
export const GlassSheet = GObject.registerClass(
	class GlassSurfacesSheet extends St.Widget {
		_init(margin, blur, params, pills = 0, { frugal = false, ultra = false } = {}) {
			super._init({reactive: false, ...params});

			this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
			this._margin = margin * this._scale;
			this._frugalSheet = Boolean(frugal || ultra);
			this._ultraSheet = Boolean(ultra);

			const size = () => [
				bind(this, Clutter.BindCoordinate.WIDTH, this._margin * 2),
				bind(this, Clutter.BindCoordinate.HEIGHT, this._margin * 2),
			];

			this._lensEffect = new LensEffect();
			this._lensEffect.pills = pills;
			this._lens = new Clutter.Actor({x: -this._margin, y: -this._margin});
			size().forEach(constraint => this._lens.add_constraint(constraint));

			if (this._ultraSheet) {
				this._lensEffect.enabled = false;
				this._lens.hide();
			} else {
				this._lens.add_effect(this._lensEffect);
			}

			this._frost = new Clutter.Actor({clip_to_allocation: true});
			size().forEach(constraint => this._frost.add_constraint(constraint));

			if (!this._frugalSheet) {
				this._frost.add_effect(new Shell.BlurEffect({
					mode: Shell.BlurMode.ACTOR,
					radius: blur * this._scale,
					brightness: 1,
				}));
			}

			// What is behind the glass moves all the time. Without this flag every change there would
			// queue a relayout of the menu as well, and leave closed menus with a stale allocation.
			this._backdrop = new Clutter.Actor();
			this._backdrop.set_no_layout(true);
			this._frost.add_child(this._backdrop);
			this._lens.add_child(this._frost);
			this.add_child(this._lens);
		}

		// Never makes the shared parent any bigger.
		vfunc_get_preferred_width() {
			return [0, 0];
		}

		vfunc_get_preferred_height() {
			return [0, 0];
		}

		// Sized by hand: a clone scales its source to fit, and overviewGroup asks for no size of its own.
		_addClone(source) {
			const clone = new Clutter.Clone({
				source, width: global.screen_width, height: global.screen_height,
			});

			this._backdrop.add_child(clone);
			return clone;
		}

		_addWindows() {
			if (this._ultraSheet) {
				return;
			}

			if (this._frugalSheet && frugalBackdrop) {
				this._addClone(frugalBackdrop);
				return;
			}

			const { overviewGroup } = Main.layoutManager;
			const windows = this._addClone(global.window_group);
			const overview = this._addClone(overviewGroup);
			const sync = () => {
				// Opacity, because hiding would queue a relayout while the menu itself is hidden.
				overview.opacity = overviewGroup.visible ? 255 : 0;
				windows.opacity = overviewGroup.visible ? 0 : 255;
			};

			overviewGroup.connectObject('notify::visible', sync, this);
			sync();
		}

		/** Looks through to stage position x, y. */
		_look(x, y, width, height, shape) {
			if (this._ultraSheet) {
				return;
			}

			// Translation, not position: this runs while the stage is being laid out.
			const tx = this._margin - x;
			const ty = this._margin - y;

			if (tx !== this._lastTx) {
				this._lastTx = tx;
				this._backdrop.translation_x = tx;
			}

			if (ty !== this._lastTy) {
				this._lastTy = ty;
				this._backdrop.translation_y = ty;
			}

			this._lensEffect.setUniforms({
				lens_width: width + this._margin * 2,
				lens_height: height + this._margin * 2,
				glass_margin: this._margin,
				glass_radius: Math.max(1, Math.min(this._radius, width / 2, height / 2)),
				glass_dark: this._dark ? 1 : 0,
				glass_quality: perf.quality(),
				...shape,
			});
		}
	}
);

/**
 * Pane of glass that fills `target`, added either as its sibling below or as its first child.
 *
 * Unlike the desktop widgets, shell surfaces float above windows, so the pane looks
 * through a live clone of what is behind them. Clones never contain the pane itself.
 */
export const GlassPane = GObject.registerClass(
	class GlassSurfacesPane extends GlassSheet {
		/**
		 * @param {St.Widget} target surface to put glass behind
		 * @param {object} options
		 * @param {Clutter.Actor[]} options.behind what to look through to, for surfaces inside the overview;
		 *   by default the windows, or the overview when it is open
		 * @param {number} options.margin room around the target for glass that changes shape, see setShape()
		 * @param {number} options.blur
		 */
		_init(target, { behind = null, margin = LENS_MARGIN, blur = BLUR_RADIUS } = {}) {
			const ultra = perf.ultraLight();
			const frugal = perf.frugalGlass() && Boolean(frugalBackdrop);

			super._init(margin, blur, {
				style_class: ultra ? 'glass-pane-ultra' : (margin > LENS_MARGIN ? '' : 'glass-pane'),
			}, 0, { frugal, ultra });

			this._target = target;
			this._targetAlive = true;
			this._shape = {};
			this._offsetX = 0;
			this._offsetY = 0;
			this._ancestors = [];
			this._jelly = margin > LENS_MARGIN ? null
				: new Jelly(target, 10 * this._scale, (x, y) => this._drawJelly(x, y));
			this._box = target.has_allocation() ? target.allocation : new Clutter.ActorBox();

			target.bind_property('visible', this, 'visible', GObject.BindingFlags.SYNC_CREATE);

			if (!ultra) {
				if (behind && !frugal) {
					behind.forEach(source => this._addClone(source));
				} else if (behind && frugal && frugalBackdrop) {
					this._addClone(frugalBackdrop);
				} else {
					this._addWindows();
				}
			}

			target.add_style_class_name('glass-surface');
			target.connectObject(
				'notify::allocation', () => this._follow(),
				'style-changed', () => this._syncStyle(),
				'destroy', () => {
					this._targetAlive = false;
					this.destroy();
				},
				this);
			this.connect('notify::mapped', () => {
				this._watchAncestors();

				if (this.mapped) {
					this._jelly?.spring(-6 * this._scale, -10 * this._scale);
				}
			});
			this.connect('destroy', () => this._onDestroy());
			this._watchAncestors();
			this._syncStyle();
		}

		// Always the target's box, whatever slot the parent hands out.
		vfunc_allocate(_box) {
			if (this.get_parent() !== this._target) {
				super.vfunc_allocate(this._box);
				return;
			}

			const { allocation } = this._target;

			super.vfunc_allocate(new Clutter.ActorBox({
				x1: 0, y1: 0, x2: allocation.get_width(), y2: allocation.get_height(),
			}));
		}

		_follow() {
			const { allocation } = this._target;
			const grown = [allocation.get_width() - this._box.get_width(), allocation.get_height() - this._box.get_height()];

			// Resized while in view, such as a menu that unfolds: the glass runs a little further and comes back.
			if (this._jelly && this._target.mapped && this._box.get_width() && grown.some(size => Math.abs(size) >= 1)) {
				const [x, y] = grown.map(size => Math.clamp(size * 4, -40 * this._scale, 40 * this._scale));

				this._jelly.push(x - y / 2, y - x / 2);
			}

			const changed = allocation.x1 !== this._box.x1 || allocation.y1 !== this._box.y1
				|| allocation.x2 !== this._box.x2 || allocation.y2 !== this._box.y2;

			this._box = allocation;

			// Siblings may be laid out before the target, and some targets lay out only the children they know.
			if (changed && this.get_parent()) {
				this.allocate(this._box);
			}
		}

		// The backdrop must stay still on screen, so any parent that moves matters.
		_watchAncestors() {
			this._ancestors.forEach(actor => actor.disconnectObject(this._backdrop));
			this._ancestors = [];

			if (!this.mapped) {
				return;
			}

			for (let actor = this; actor && actor !== global.stage; actor = actor.get_parent()) {
				actor.connectObject('notify::allocation', () => this._queueGeometry(), this._backdrop);
				this._ancestors.push(actor);
			}

			this._syncGeometry();
		}

		_queueGeometry() {
			this._geoLaterId ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
				this._geoLaterId = 0;
				this._syncGeometry();
				return GLib.SOURCE_REMOVE;
			});
		}

		_syncStyle() {
			if (!this._target.get_stage()) {
				return;
			}

			const node = this._target.get_theme_node();
			const { red, green, blue } = node.get_foreground_color();

			// Light text needs dark glass, whichever theme is loaded.
			this._dark = 0.2126 * red + 0.7152 * green + 0.0722 * blue > 127;
			this._radius = node.get_border_radius(St.Corner.TOPLEFT);

			if (this._ultraSheet) {
				if (this._dark) {
					this.remove_style_class_name('light');
				} else {
					this.add_style_class_name('light');
				}
			}

			// CSS lengths get scaled again. On the pane, not the target: there it would dim the glass.
			const nextStyle = `border-radius: ${this._radius / this._scale}px;`;

			if (nextStyle !== this._lastStyle) {
				this._lastStyle = nextStyle;
				this.style = nextStyle;
			}

			if (!this._ultraSheet) {
				this._queueGeometry();
			}
		}

		/**
		 * @param {object} shape liquid uniforms of the lens
		 * @param {number} offsetY how far the glass is translated, which allocations do not show
		 * @param {number} offsetX
		 */
		setShape(shape, offsetY, offsetX = 0) {
			this._shape = shape;
			this._offsetX = offsetX;
			this._offsetY = offsetY;

			if (!this._ultraSheet) {
				this._syncGeometry();
			}
		}

		_drawJelly(x, y) {
			const { translation_x: right, translation_y: down } = this._target;

			// As a child it moves along with the target.
			if (this.get_parent() !== this._target) {
				this.pivot_point = this._target.pivot_point;
				this.set_scale(this._target.scale_x, this._target.scale_y);
				this.translation_x = right;
				this.translation_y = down;
			}

			this.setShape({ glass_bulge_x: x * 0.7, glass_bulge_y: y * 0.7 }, down, right);
		}

		_syncGeometry() {
			if (this._geoLaterId) {
				global.compositor.get_laters().remove(this._geoLaterId);
				this._geoLaterId = 0;
			}

			if (!this.visible || !this.mapped || !this.has_allocation() || this._radius === undefined) {
				return;
			}

			const width = this.allocation.get_width();
			const height = this.allocation.get_height();

			if (!width || !height) {
				return;
			}

			let x = 0;
			let y = 0;

			for (const actor of this._ancestors) {
				x += actor.allocation.x1;
				y += actor.allocation.y1;
			}

			this._look(x + this._offsetX, y + this._offsetY, width, height, this._shape);
		}

		_onDestroy() {
			if (this._geoLaterId) {
				global.compositor.get_laters().remove(this._geoLaterId);
				this._geoLaterId = 0;
			}

			this._jelly?.destroy();
			this._jelly = null;
			this._box = null;
			this._shape = null;
			this._ancestors.forEach(actor => {
				try {
					actor.disconnectObject(this._backdrop);
				} catch {}
			});
			this._ancestors = [];
			try {
				Main.layoutManager.overviewGroup.disconnectObject(this);
			} catch {}
			if (this._targetAlive) {
				try {
					this._target.disconnectObject(this);
				} catch {}
				try {
					this._target.remove_style_class_name('glass-surface');
				} catch {}
			}
		}
	}
);
