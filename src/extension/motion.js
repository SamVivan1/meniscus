// Liquid motion: the jelly that surfaces, controls and windows are made of, and what windows do with it.
import Clutter from 'gi://Clutter';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { Spring } from './liquid.js';

const POPUPS = [Meta.WindowType.DROPDOWN_MENU, Meta.WindowType.POPUP_MENU, Meta.WindowType.COMBO];
const WINDOWS = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY];
const MOVES = [Meta.GrabOp.MOVING, Meta.GrabOp.MOVING_UNCONSTRAINED, Meta.GrabOp.KEYBOARD_MOVING];

const STIFFNESS = 420;
const DAMPING = 0.55;
const FADE = 0.14;

/** How far everything swings: 1 as designed, 0 not at all. */
export const motion = { strength: 1 };

// Actor -> its jelly, so that nobody gives an actor a second one.
const jellies = new WeakMap();

export function motionAllowed() {
	const settings = St.Settings.get();

	return settings.enable_animations && settings.reduced_motion !== St.ReducedMotion.REDUCE;
}

/**
 * Lets an actor swell, shrink and drift on springs. Sizes are pixels that each side moves outward. What was never
 * asked for stays untouched, so that others can move the actor meanwhile.
 */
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
		this.driftX = new Spring(0, STIFFNESS, DAMPING);
		this.driftY = new Spring(0, STIFFNESS, DAMPING);
		this._springs = [this.x, this.y, this.driftX, this.driftY];
		jellies.set(actor, this);
		this._timeline = new Clutter.Timeline({ actor, duration: 1000, repeat_count: -1 });
		this._timeline.connect('new-frame', () => this._tick(this._timeline.get_delta() / 1000));
		actor.connectObject(
			'notify::mapped', () => !actor.mapped && this.stop(),
			'destroy', () => this._forget(),
			this);
	}

	/** @returns {Jelly | undefined} */
	static of(actor) {
		return jellies.get(actor);
	}

	get moving() {
		return this._timeline?.is_playing() ?? false;
	}

	tune(stiffness, damping) {
		this._springs.forEach(spring => spring.tune(stiffness, damping));
	}

	/** Starts out this far away, and swings home. */
	throw(x, y) {
		this.driftX.value = x;
		this.driftY.value = y;
		this._drifts = true;
		this.wake();
	}

	/** Stays hidden for `delay` seconds, then appears this far away and swings home. */
	pour(x, y, delay) {
		// Whoever else fades it goes first.
		if (motionAllowed() && this._actor.mapped && !this._fade && !this._actor.get_transition('opacity')) {
			this._fade = { left: delay + FADE, opacity: this._actor.opacity };
		}

		this.throw(x, y);

		if (this.moving) {
			this._draw();
		}
	}

	/** Sends it off at this speed; it swings home. */
	kick(x, y) {
		this.driftX.velocity += x;
		this.driftY.velocity += y;
		this._drifts = true;
		this.wake();
	}

	/** Stays this far away until told otherwise. */
	lean(x, y) {
		this.driftX.target = x;
		this.driftY.target = y;
		this._drifts = true;
		this.wake();
	}

	/** Starts out this much larger, and settles from there. */
	spring(x, y) {
		this._swells = true;
		this.x.value = x;
		this.y.value = y;
		this.wake();
	}

	push(x, y) {
		this._swells = true;
		this.x.velocity += x;
		this.y.velocity += y;
		this.wake();
	}

	/** Stays this much larger until told otherwise. */
	hold(x, y) {
		this._swells = true;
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
		for (const spring of this._springs) {
			spring.target = 0;
			spring.settle();
		}

		if (this.moving) {
			this._timeline.stop();

			if (this._fade) {
				this._fade.left = 0;
			}

			this._draw();
			this._actor.pivot_point = this._pivot;
			this._swells = this._drifts = false;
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
		jellies.delete(this._actor);
		this._timeline?.stop();
		this._timeline = null;
	}

	_tick(seconds) {
		if (this._fade) {
			// The first frame of a menu takes long, and would use up the delays of all at once.
			this._fade.left -= Math.min(seconds, 1 / 30);

			if (this._fade.left > FADE) {
				return;
			}
		}

		this._springs.forEach(spring => spring.step(seconds));

		if (!this._fade && this._springs.map(spring => spring.rests(0.15) && !spring.target).every(Boolean)) {
			this.stop();
		} else {
			this._draw();
		}
	}

	_draw() {
		const { strength } = motion;
		const [x, y] = [this.x, this.y].map(({ value }) => strength * Math.clamp(value, -this._limit, this._limit));
		const { width, height } = this._actor;

		// An animation of the Shell, or of another extension, goes first.
		if (this._swells && width && height && !this._actor.get_transition('scale-x')) {
			this._actor.pivot_point = new Graphene.Point({ x: 0.5, y: 0.5 });
			this._actor.set_scale(1 + 2 * x / width, 1 + 2 * y / height);
		}

		if (this._drifts && !this._actor.get_transition('translation-x') && !this._actor.get_transition('translation-y')) {
			this._actor.translation_x = strength * Math.clamp(this.driftX.value, -4 * this._limit, 4 * this._limit);
			this._actor.translation_y = strength * Math.clamp(this.driftY.value, -4 * this._limit, 4 * this._limit);
		}

		if (this._fade) {
			const { left, opacity } = this._fade;

			this._actor.opacity = opacity * (1 - Math.clamp(left / FADE, 0, 1));

			if (left <= 0) {
				this._fade = null;
			}
		}

		this._onDraw?.(x, y);
	}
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
