// Liquid motion: the jelly that surfaces, controls and windows are made of, and what windows do with it.
import Clutter from 'gi://Clutter';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { Flight } from './flight.js';
import { Spring } from './liquid.js';
import { perf } from './perf.js';

const POPUPS = [Meta.WindowType.DROPDOWN_MENU, Meta.WindowType.POPUP_MENU, Meta.WindowType.COMBO];
const WINDOWS = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY];
const MOVES = [Meta.GrabOp.MOVING, Meta.GrabOp.MOVING_UNCONSTRAINED, Meta.GrabOp.KEYBOARD_MOVING];

const STIFFNESS = 420;
const DAMPING = 0.55;
const FADE = 0.14;
// What the Shell shows of the old size makes room for the new one.
const CROSSFADE = 150;
const CENTER_PIVOT = new Graphene.Point({ x: 0.5, y: 0.5 });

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
		this._baseStiffness = STIFFNESS;
		this._baseDamping = DAMPING;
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
		this._baseStiffness = stiffness;
		this._baseDamping = damping;
		const effectiveStiffness = perf.stiffness(stiffness);
		const effectiveDamping = perf.damping(damping);

		this._springs.forEach(spring => spring.tune(effectiveStiffness, effectiveDamping));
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
			const effectiveStiffness = perf.stiffness(this._baseStiffness);
			const effectiveDamping = perf.damping(this._baseDamping);

			this._springs.forEach(spring => spring.tune(effectiveStiffness, effectiveDamping));
			this._pivot = this._actor.pivot_point;
			this._skipFirst = true;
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
		this._actor = null;
		this._onDraw = null;
		this._pivot = null;
	}

	_tick(seconds) {
		if (this._skipFirst) {
			this._skipFirst = false;
			this._draw();
			return;
		}

		perf.sample(seconds);

		if (this._fade) {
			this._fade.left -= Math.min(seconds, 0.25);

			if (this._fade.left > FADE) {
				return;
			}
		}

		const springs = this._springs;
		const restEpsilon = 0.15 * perf.restScale();
		let allRest = !this._fade;

		for (let i = 0; i < springs.length; i++) {
			const spring = springs[i];

			spring.step(seconds);

			if (!spring.rests(restEpsilon) || spring.target) {
				allRest = false;
			}
		}

		if (allRest) {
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
			this._actor.pivot_point = CENTER_PIVOT;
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

export const atEdges = window => Boolean(window.get_maximize_flags()) || window.is_fullscreen();

/** Windows stretch while they are dragged and fly to their new size on springs; app menus swell open. */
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
		// The Shell connected first, so its own part is done already. Before anything that happens to a window comes
		// 'kill-window-effects'.
		global.window_manager.connectObject(
			'kill-window-effects', (_wm, actor) => this._release(actor),
			'size-change', (_wm, actor, _change, frame, buffer) => {
				const flight = Main.wm._resizePending.has(actor) && Flight.of(actor);

				// The app takes a moment to draw its new size, and keeps moving meanwhile.
				if (flight) {
					flight.hold(frame, buffer);
					flight.draw();
				}
			},
			'size-changed', (_wm, actor) => this._resize(actor),
			this);
		global.get_window_actors().forEach(actor => this._watch(actor));
	}

	destroy() {
		global.display.disconnectObject(this);
		global.window_manager.disconnectObject(this);
		Flight.endAll();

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
		actor.connectObject('destroy', () => {
			actor.meta_window?.disconnectObject(this);
			this._jellies.delete(actor);
		}, this);

		if (popup) {
			actor.connectObject('first-frame', () => jelly.spring(-7 * this._scale, -10 * this._scale), this);
			return;
		}

		window.connectObject('position-changed', () => this._drag(window, jelly), this);
	}

	/** Whatever moves the window goes on, and hands over to what comes next. */
	_release(actor) {
		const jelly = this._jellies.get(actor);

		if (jelly?.moving && !Flight.of(actor)) {
			const flight = new Flight(actor);
			const { strength } = motion;

			for (const [size, place, { value, velocity }] of [['width', 'x', jelly.x], ['height', 'y', jelly.y]]) {
				const side = strength * Math.clamp(value, -14 * this._scale, 14 * this._scale);

				flight[size].value = 2 * side;
				flight[size].velocity = 2 * strength * velocity;
				flight[place].value = -side;
				flight[place].velocity = -strength * velocity;
			}

			jelly.stop();
		}

		Flight.of(actor)?.release();
	}

	/** Replaces how the Shell grows a window to its new size, which starts and stops at once. */
	_resize(actor) {
		const { _resizing: resizing } = Main.wm;

		if (!motionAllowed() || !resizing.has(actor)) {
			return;
		}

		const { clone, oldRect } = actor.__animationInfo;
		let flight = Flight.of(actor);

		// The app took another size than it was given, or got there in two steps.
		if (flight?.awaited) {
			flight.follow();
			return;
		}

		// Off the list, so that this does not end it.
		resizing.delete(actor);
		actor.remove_all_transitions();
		clone.remove_all_transitions();
		resizing.add(actor);

		if (!flight) {
			flight = new Flight(actor);
			// It is still seen where it was.
			flight.hold(oldRect, oldRect);
			[flight.x, flight.y, flight.width, flight.height].forEach(spring => spring.settle());
		}

		flight.follow();
		flight.carry(clone);
		// At the edges of the screen a swing would show what is behind.
		flight.fly(500, atEdges(actor.meta_window) ? 1 : 1 - 0.2 * Math.min(motion.strength, 1),
			() => Main.wm._sizeChangeWindowDone(global.window_manager, actor));
		clone.ease({ opacity: 0, duration: CROSSFADE, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
	}

	_drag(window, jelly) {
		if (window !== this._dragged || !perf.allowDragJelly()) {
			return;
		}

		const rect = window.get_frame_rect();
		const [right, down] = [Math.abs(rect.x - this._spot.x), Math.abs(rect.y - this._spot.y)];

		this._spot = rect;

		const actor = window.get_compositor_private();

		// Pulled out of its maximized size, it leaps to the pointer: that is up to its flight.
		if (Main.wm._resizePending.has(actor) || Flight.of(actor)) {
			return;
		}

		// Longer the way it goes, thinner the other.
		jelly.push(5 * right - 3 * down, 5 * down - 3 * right);
	}
}
