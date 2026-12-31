// A capsule in the top bar that melts into a card, and back.
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import { BoxPointer, PopupAnimation } from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { Spring } from './liquid.js';
import { motion, motionAllowed } from './motion.js';
import { GlassPane } from './pane.js';
import { perf } from './perf.js';

// Room for the glass to start out in the top bar, which is above the card.
const MARGIN = 90;
const STIFFNESS = 260;
const DAMPING = 0.68;
const SHADOW = 0.3;

const mix = (from, to, part) => from + (to - from) * part;
const ramp = (value, from, to) => Math.clamp((value - from) / (to - from), 0, 1);

/** Draws the glass and the content of a menu somewhere between its button and its full size. */
export class Melt {
	constructor(menu, content, source = menu.sourceActor) {
		this._menu = menu;
		this._content = content;
		this._source = source;
		this._pointer = menu._boxPointer;
		// How much of it is a card.
		this._part = new Spring(this._menu.isOpen ? 1 : 0, STIFFNESS, DAMPING);
		this._timeline = new Clutter.Timeline({ actor: this._pointer, duration: 1000, repeat_count: -1 });
		this._timeline.connect('new-frame', () => this._tick(this._timeline.get_delta() / 1000));
		this._pointer.glassMargin = MARGIN;
		this._pointer.open = (animate, done) => this._open(animate, done);
		this._pointer.close = (animate, done) => this._close(animate, done);
		this._pointer.connectObject('destroy', () => this._onDestroy(), this);
	}

	destroy() {
		if (!this._pointer) {
			return;
		}

		const pointer = this._pointer;
		const closed = this._closed;

		pointer.disconnectObject(this);
		this._cachedPane?.disconnectObject(this);
		this._cachedPane = null;
		this._rest();
		delete pointer.glassMargin;
		delete pointer.open;
		delete pointer.close;
		this._pointer = null;
		closed?.();
	}

	_onDestroy() {
		this._endFg();
		this._cachedPane = null;
		this._timeline.stop();
		this._closed = null;
		this._pointer = null;
	}

	_beginFg() {
		if (!this._fg) {
			this._fg = true;
			perf.beginForeground();
		}
	}

	_endFg() {
		if (this._fg) {
			this._fg = false;
			perf.endForeground();
		}
	}

	get _sourceActor() {
		return typeof this._source === 'function' ? this._source() : this._source;
	}

	// High Contrast has no glass to shape.
	get _pane() {
		if (this._cachedPane) {
			return this._cachedPane;
		}

		const pane = this._menu.box.get_children().find(child => child instanceof GlassPane) ?? null;

		if (pane) {
			this._cachedPane = pane;
			pane.connectObject('destroy', () => {
				if (this._cachedPane === pane) {
					this._cachedPane = null;
				}
			}, this);
		}

		return pane;
	}

	_melts(animate) {
		return motionAllowed() && !perf.ultraLight() && Boolean(animate & PopupAnimation.SLIDE) && Boolean(this._sourceActor?.mapped);
	}

	_tune() {
		this._part.tune(perf.stiffness(STIFFNESS), perf.damping(Math.max(0.5, 1 - (1 - DAMPING) * motion.strength)));
	}

	_open(animate, done) {
		const melts = this._melts(animate);
		const source = this._sourceActor;

		this._closed = null;
		// The extension puts the glass in here, so whether there is any is only known afterwards.
		BoxPointer.prototype.open.call(this._pointer, melts ? PopupAnimation.NONE : animate, done);

		if (!melts || !this._pane) {
			this._part.value = this._part.target = 1;
			this._rest();
			return;
		}

		this._tune();
		this._part.target = 1;
		this._rim = source.get_theme_node().get_border_width(St.Side.TOP);
		this._boxRadius = this._menu.box.get_theme_node().get_border_radius(St.Corner.TOPLEFT);
		this._pointer.opacity = 255 * ramp(this._part.value, 0, 0.15);

		if (!this._timeline.is_playing()) {
			this._skipFirst = true;
		}

		this._beginFg();
		this._timeline.start();
	}

	_close(animate, done) {
		if (!this._pointer.visible) {
			return;
		}

		const pointer = this._pointer;
		const source = this._sourceActor;
		const finish = kind => BoxPointer.prototype.close.call(pointer, kind, done);

		if (!this._melts(animate) || !this._pane) {
			this._part.value = this._part.target = 0;
			this._rest();
			finish(animate);
			return;
		}

		// From here on it takes no more clicks, as with every menu of the Shell.
		pointer._muteInput.enabled = true;
		pointer._muteKeys.enabled = true;
		this._tune();
		this._part.target = 0;
		this._rim = source.get_theme_node().get_border_width(St.Side.TOP);
		this._boxRadius = this._menu.box.get_theme_node().get_border_radius(St.Corner.TOPLEFT);
		this._closed = () => finish(PopupAnimation.NONE);

		if (!this._timeline.is_playing()) {
			this._skipFirst = true;
		}

		this._beginFg();
		this._timeline.start();
	}

	_tick(seconds) {
		const { box } = this._menu;

		if (!box.has_allocation() || !box.width) {
			return;
		}

		if (this._skipFirst) {
			this._skipFirst = false;
			this._draw(this._part.value);
			return;
		}

		perf.sample(seconds);

		if (!this._sourceActor?.mapped) {
			const closed = this._closed;

			this._part.settle();
			this._rest();
			closed?.();
			return;
		}

		this._part.step(seconds);

		// Falls into the capsule without swinging back out of it.
		if (this._closed ? this._part.value < 0.02 : this._part.rests(0.001 * perf.restScale())) {
			const closed = this._closed;

			this._part.settle();
			this._rest();
			closed?.();
			return;
		}

		this._draw(this._part.value);
	}

	_rest() {
		this._endFg();
		this._timeline.stop();

		const closing = Boolean(this._closed);

		this._closed = null;
		this._content.remove_clip();
		this._content.opacity = 255;

		if (!closing && this._pointer.visible) {
			this._pointer.opacity = 255;
		}

		this._pane?.setShape({
			glass_grow_x: 0,
			glass_grow_y: 0,
			glass_shift_x: 0,
			glass_shift_y: 0,
			glass_shadow: SHADOW,
		}, 0);
	}

	_draw(part) {
		const { box } = this._menu;
		const button = this._sourceActor;
		const { width, height } = box;
		const [x, y] = box.get_transformed_position();
		const [buttonX, buttonY] = button.get_transformed_position();
		const [buttonWidth, buttonHeight] = button.get_transformed_size();
		// Its pill, see pills.js.
		const rim = this._rim ?? button.get_theme_node().get_border_width(St.Side.TOP);
		const boxRadius = this._boxRadius ?? box.get_theme_node().get_border_radius(St.Corner.TOPLEFT);
		const left = mix(buttonX + rim - x, 0, part);
		const top = mix(buttonY + rim - y, 0, part);
		const wide = Math.max(1, mix(buttonWidth - 2 * rim, width, part));
		const high = Math.max(1, mix(buttonHeight - 2 * rim, height, part));

		this._pane?.setShape({
			glass_grow_x: (wide - width) / 2,
			glass_grow_y: (high - height) / 2,
			glass_shift_x: left + (wide - width) / 2,
			glass_shift_y: top + (high - height) / 2,
			glass_radius: Math.min(high / 2, mix(Math.max(1, buttonHeight / 2 - rim), boxRadius, part)),
			glass_shadow: SHADOW * Math.clamp(part, 0, 1),
		}, 0);
		// What is in the top bar shows until the glass has left it.
		this._pointer.opacity = 255 * ramp(part, 0, 0.15);
		this._content.opacity = 255 * ramp(part, 0.35, 0.85);
		this._content.set_clip(left - this._content.x, top - this._content.y, wide, high);
	}
}

/** Goes into the top bar with Main.panel.addToStatusArea(). What the card shows goes into `card`. */
export const Capsule = GObject.registerClass(
	class GlassSurfacesCapsule extends PanelMenu.Button {
		/** @param {string} name for screen readers */
		_init(name) {
			super._init(0, name);
			this.card = new PopupMenu.PopupMenuSection();
			this.menu.addMenuItem(this.card);
			this.menu.setSourceAlignment(0);
			this.menu.box.add_style_class_name('glass-card');
			this._melt = new Melt(this.menu, this.card.actor);
		}

		// With `fit` it takes no more of its room than that says, so that the glass around it is never empty.
		vfunc_allocate(box) {
			if (this.fit) {
				const available = Math.max(0, box.get_width());
				const width = Math.max(0, Math.min(available, this.fit(available)));

				// What is left over stays on the side of the clock.
				if (this.get_text_direction() === Clutter.TextDirection.RTL) {
					box.x2 = box.x1 + width;
				} else {
					box.x1 = box.x2 - width;
				}
			}

			super.vfunc_allocate(box);
		}
	}
);
