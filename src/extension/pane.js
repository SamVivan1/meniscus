import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { LensEffect } from './lens.js';

// Same frost as samvivan-gnome-widget: a heavier one would smear away the distortion at the rim.
const BLUR_RADIUS = 9;

// Backdrop kept around the pane so the blur and the lens never sample past its edge.
export const LENS_MARGIN = 24;

function bind(source, coordinate, offset = 0) {
	return new Clutter.BindConstraint({source, coordinate, offset});
}

/** Blur and lens over a backdrop, without any idea of where it is or what is behind it. */
export const GlassSheet = GObject.registerClass(
	class GlassSurfacesSheet extends St.Widget {
		_init(margin, blur, params) {
			super._init({reactive: false, ...params});

			this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
			this._margin = margin * this._scale;

			const size = () => [
				bind(this, Clutter.BindCoordinate.WIDTH, this._margin * 2),
				bind(this, Clutter.BindCoordinate.HEIGHT, this._margin * 2),
			];

			this._lensEffect = new LensEffect();
			this._lens = new Clutter.Actor({x: -this._margin, y: -this._margin});
			size().forEach(constraint => this._lens.add_constraint(constraint));
			this._lens.add_effect(this._lensEffect);

			this._frost = new Clutter.Actor({clip_to_allocation: true});
			size().forEach(constraint => this._frost.add_constraint(constraint));
			this._frost.add_effect(new Shell.BlurEffect({
				mode: Shell.BlurMode.ACTOR,
				radius: blur * this._scale,
				brightness: 1,
			}));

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

		/** Looks through to stage position x, y. */
		_look(x, y, width, height, shape) {
			// Translation, not position: this runs while the stage is being laid out.
			this._backdrop.translation_x = this._margin - x;
			this._backdrop.translation_y = this._margin - y;
			this._lensEffect.setUniforms({
				lens_width: width + this._margin * 2,
				lens_height: height + this._margin * 2,
				glass_margin: this._margin,
				glass_radius: Math.max(1, Math.min(this._radius, width / 2, height / 2)),
				glass_dark: this._dark ? 1 : 0,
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
		 * @param {boolean} wallpaperOnly look through to the wallpaper, for surfaces inside the overview
		 * @param {number} margin room around the target for glass that changes shape, see setShape()
		 */
		_init(target, wallpaperOnly = false, margin = LENS_MARGIN) {
			super._init(margin, BLUR_RADIUS, {style_class: margin > LENS_MARGIN ? '' : 'glass-pane'});

			this._target = target;
			this._shape = {};
			this._offsetY = 0;
			this._ancestors = [];
			this._box = target.has_allocation() ? target.allocation : new Clutter.ActorBox();

			target.bind_property('visible', this, 'visible', GObject.BindingFlags.SYNC_CREATE);

			if (wallpaperOnly) {
				this._addWallpaper();
			} else {
				this._addWindows();
			}

			target.add_style_class_name('glass-surface');
			target.connectObject(
				'notify::allocation', () => this._follow(),
				'style-changed', () => this._syncStyle(),
				'destroy', () => this.destroy(),
				this);
			this.connect('notify::mapped', () => this._watchAncestors());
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
			this._box = this._target.allocation;

			// Siblings may be laid out before the target; children always come after it.
			if (this.get_parent() && this.get_parent() !== this._target) {
				this.allocate(this._box);
			}
		}

		_addWallpaper() {
			this._background = new Background.BackgroundManager({
				container: this._backdrop,
				monitorIndex: Main.layoutManager.primaryIndex,
				controlPosition: true,
			});
		}

		_addWindows() {
			const { overviewGroup } = Main.layoutManager;
			// Sized by hand: a clone scales its source to fit, and overviewGroup asks for no size of its own.
			const clone = source => new Clutter.Clone({
				source, width: global.screen_width, height: global.screen_height,
			});
			const windows = clone(global.window_group);
			const overview = clone(overviewGroup);
			const sync = () => {
				// Opacity, because hiding would queue a relayout while the menu itself is hidden.
				overview.opacity = overviewGroup.visible ? 255 : 0;
				windows.opacity = overviewGroup.visible ? 0 : 255;
			};

			this._backdrop.add_child(windows);
			this._backdrop.add_child(overview);
			overviewGroup.connectObject('notify::visible', sync, this);
			sync();
		}

		// The backdrop must stay still on screen, so any parent that moves matters.
		_watchAncestors() {
			this._ancestors.forEach(actor => actor.disconnectObject(this._backdrop));
			this._ancestors = [];

			if (!this.mapped) {
				return;
			}

			for (let actor = this; actor && actor !== global.stage; actor = actor.get_parent()) {
				actor.connectObject('notify::allocation', () => this._syncGeometry(), this._backdrop);
				this._ancestors.push(actor);
			}

			this._syncGeometry();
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
			// CSS lengths get scaled again. On the pane, not the target: there it would dim the glass.
			this.style = `border-radius: ${this._radius / this._scale}px;`;
			this._syncGeometry();
		}

		/**
		 * @param {object} shape liquid uniforms of the lens
		 * @param {number} offsetY how far an ancestor is translated, which allocations do not show
		 */
		setShape(shape, offsetY) {
			this._shape = shape;
			this._offsetY = offsetY;
			this._syncGeometry();
		}

		_syncGeometry() {
			if (!this.has_allocation() || this._radius === undefined) {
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

			this._look(x, y + this._offsetY, width, height, this._shape);
		}

		_onDestroy() {
			this._ancestors.forEach(actor => actor.disconnectObject(this._backdrop));
			this._ancestors = [];
			Main.layoutManager.overviewGroup.disconnectObject(this);
			this._target.disconnectObject(this);
			this._target.remove_style_class_name('glass-surface');
			this._background?.destroy();
			this._background = null;
		}
	}
);
