// Liquid motion for everything but the dock, which has its own: surfaces, buttons and windows give like jelly.
import Clutter from 'gi://Clutter';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { PopupBaseMenuItem } from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { Spring } from './liquid.js';

const POPUPS = [Meta.WindowType.DROPDOWN_MENU, Meta.WindowType.POPUP_MENU, Meta.WindowType.COMBO];
const WINDOWS = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY];
const MOVES = [Meta.GrabOp.MOVING, Meta.GrabOp.MOVING_UNCONSTRAINED, Meta.GrabOp.KEYBOARD_MOVING];

const STIFFNESS = 340;
const DAMPING = 0.42;

export function motionAllowed() {
	const settings = St.Settings.get();

	return settings.enable_animations && settings.reduced_motion !== St.ReducedMotion.REDUCE;
}

/** Lets an actor swell and shrink on springs. All sizes are pixels that each side moves outward. */
export class Jelly {
	/**
	 * @param {Clutter.Actor} actor
	 * @param {number} limit furthest that a side may move
	 * @param {(x: number, y: number) => void} [onDraw]
	 */
	constructor(actor, limit, onDraw) {
		this._actor = actor;
		this._limit = limit;
		this._onDraw = onDraw;
		this.x = new Spring(0, STIFFNESS, DAMPING);
		this.y = new Spring(0, STIFFNESS, DAMPING);
		this._timeline = new Clutter.Timeline({ actor, duration: 1000, repeat_count: -1 });
		this._timeline.connect('new-frame', () => this._tick(this._timeline.get_delta() / 1000));
		actor.connectObject(
			'notify::mapped', () => !actor.mapped && this.stop(),
			'destroy', () => this._forget(),
			this);
	}

	get moving() {
		return this._timeline?.is_playing() ?? false;
	}

	/** Starts out this much larger, and settles from there. */
	spring(x, y) {
		this.x.value = x;
		this.y.value = y;
		this.wake();
	}

	push(x, y) {
		this.x.velocity += x;
		this.y.velocity += y;
		this.wake();
	}

	/** Stays this much larger until told otherwise. */
	hold(x, y) {
		this.x.target = x;
		this.y.target = y;
		this.wake();
	}

	wake() {
		if (!this._timeline || !this._actor.mapped || !motionAllowed()) {
			this.stop();
		} else if (!this.moving) {
			this._pivot = this._actor.pivot_point;
			this._timeline.start();
		}
	}

	/** Back to its own shape at once. */
	stop() {
		for (const spring of [this.x, this.y]) {
			spring.target = 0;
			spring.settle();
		}

		if (this.moving) {
			this._timeline.stop();
			this._draw();
			this._actor.pivot_point = this._pivot;
		}
	}

	destroy() {
		if (this._timeline) {
			this.stop();
			this._actor.disconnectObject(this);
			this._forget();
		}
	}

	_forget() {
		this._timeline?.stop();
		this._timeline = null;
	}

	_tick(seconds) {
		this.x.step(seconds);
		this.y.step(seconds);

		if ([this.x, this.y].map(spring => spring.rests(0.15)).every(Boolean) && !this.x.target && !this.y.target) {
			this.stop();
		} else {
			this._draw();
		}
	}

	_draw() {
		const [x, y] = [this.x, this.y].map(({ value }) => Math.clamp(value, -this._limit, this._limit));
		const { width, height } = this._actor;

		// An animation of the Shell, or of another extension, goes first.
		if (width && height && !this._actor.get_transition('scale-x')) {
			this._actor.pivot_point = new Graphene.Point({ x: 0.5, y: 0.5 });
			this._actor.set_scale(1 + 2 * x / width, 1 + 2 * y / height);
		}

		this._onDraw?.(x, y);
	}
}

/** Buttons and menu items of the Shell give below the pointer. */
export class PressMotion {
	constructor() {
		// Actor -> its jelly, while it moves.
		this._jellies = new Map();
		this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
		// A filter, because open menus grab the input and nothing else would see it.
		this._filter = Clutter.event_add_filter(global.stage, event => {
			switch (event.type()) {
			case Clutter.EventType.BUTTON_PRESS:
			case Clutter.EventType.TOUCH_BEGIN:
				this._press(global.stage.get_event_actor(event));
				break;
			case Clutter.EventType.BUTTON_RELEASE:
			case Clutter.EventType.TOUCH_END:
			case Clutter.EventType.TOUCH_CANCEL:
				this._release();
				break;
			}

			return Clutter.EVENT_PROPAGATE;
		});
	}

	destroy() {
		Clutter.event_remove_filter(this._filter);
		this._jellies.forEach((jelly, actor) => this._drop(actor));
	}

	_press(actor) {
		while (actor && !(actor instanceof St.Button || actor instanceof PopupBaseMenuItem
			|| actor.has_style_class_name?.('panel-button'))) {
			actor = actor.get_parent();
		}

		if (!actor || !motionAllowed()) {
			return;
		}

		let jelly = this._jellies.get(actor);

		if (!jelly) {
			// Whoever scales it already, such as the dock, has its own motion.
			if (actor.scale_x !== 1 || actor.get_transition('scale-x') || inDock(actor)) {
				return;
			}

			jelly = new Jelly(actor, 6 * this._scale);
			this._jellies.set(actor, jelly);
			actor.connectObject('destroy', () => this._jellies.delete(actor), this);
		}

		jelly.hold(-Math.min(4 * this._scale, actor.width * 0.06), -Math.min(3 * this._scale, actor.height * 0.06));
	}

	_release() {
		for (const [actor, jelly] of this._jellies) {
			if (jelly.moving) {
				jelly.hold(0, 0);
				jelly.push(40 * this._scale, 30 * this._scale);
			} else {
				this._drop(actor);
			}
		}
	}

	_drop(actor) {
		this._jellies.get(actor).destroy();
		this._jellies.delete(actor);
		actor.disconnectObject(this);
	}
}

function inDock(actor) {
	for (; actor; actor = actor.get_parent()) {
		if (actor.has_style_class_name?.('liquid-dock')) {
			return true;
		}
	}

	return false;
}

/** Windows stretch while they are dragged and bounce when they arrive; app menus swell open. */
export class WindowMotion {
	constructor() {
		this._jellies = new Map();
		this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
		global.display.connectObject(
			'window-created', (_display, window) => this._watch(window.get_compositor_private()),
			'grab-op-begin', (_display, window, op) => {
				if (MOVES.includes(op)) {
					this._dragged = window;
					this._spot = window.get_frame_rect();
				}
			},
			'grab-op-end', () => (this._dragged = null),
			this);
		global.get_window_actors().forEach(actor => this._watch(actor));
	}

	destroy() {
		global.display.disconnectObject(this);

		for (const [actor, jelly] of this._jellies) {
			actor.meta_window?.disconnectObject(this);
			actor.disconnectObject(this);
			jelly.destroy();
		}

		this._jellies.clear();
		this._dragged = null;
	}

	_watch(actor) {
		const window = actor?.meta_window;

		if (!window || this._jellies.has(actor)) {
			return;
		}

		const popup = POPUPS.includes(window.window_type);

		if (!popup && !WINDOWS.includes(window.window_type)) {
			return;
		}

		const jelly = new Jelly(actor, 14 * this._scale);

		this._jellies.set(actor, jelly);
		actor.connectObject('destroy', () => this._jellies.delete(actor), this);

		if (popup) {
			actor.connectObject('first-frame', () => jelly.spring(-7 * this._scale, -10 * this._scale), this);
			return;
		}

		// Opened, restored, tiled: the Shell, or whichever extension did it, is done with its own animation.
		actor.connectObject('transitions-completed', () => {
			if (!Main.overview.visible && !actor.is_destroyed() && !window.minimized && !window.get_maximize_flags()
				&& !window.is_fullscreen()) {
				jelly.push(110 * this._scale, -80 * this._scale);
			}
		}, this);
		window.connectObject('position-changed', () => this._drag(window, jelly), this);
	}

	_drag(window, jelly) {
		if (window !== this._dragged) {
			return;
		}

		const { x, y } = window.get_frame_rect();
		const [right, down] = [Math.abs(x - this._spot.x), Math.abs(y - this._spot.y)];

		this._spot = window.get_frame_rect();
		// Longer the way it goes, thinner the other.
		jelly.push(5 * right - 3 * down, 5 * down - 3 * right);
	}
}
