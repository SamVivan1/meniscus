// Windows on their way: one motion per window, that whatever happens to the window next goes on from.
import Clutter from 'gi://Clutter';

import { Spring } from './liquid.js';
import { perf } from './perf.js';

const STIFFNESS = 500;
const FADE_STIFFNESS = 1600;

// Window actor -> its flight.
const flights = new Map();

export class Flight {
	/** @returns {Flight | undefined} */
	static of(actor) {
		return flights.get(actor);
	}

	static endAll() {
		[...flights.values()].forEach(flight => flight.end());
	}

	/** @param {Meta.WindowActor} actor seen where it belongs; the springs tell where it goes from there */
	constructor(actor) {
		this._actor = actor;
		// How far the window seems from its place, and how much larger, in pixels.
		this.x = new Spring(0, STIFFNESS, 1);
		this.y = new Spring(0, STIFFNESS, 1);
		this.width = new Spring(0, STIFFNESS, 1);
		this.height = new Spring(0, STIFFNESS, 1);
		this.alpha = new Spring(1, FADE_STIFFNESS, 1);
		this._springs = [this.x, this.y, this.width, this.height];
		this._measure();
		this._timeline = new Clutter.Timeline({ actor, duration: 1000, repeat_count: -1 });
		this._timeline.connect('new-frame', () => this._tick(this._timeline.get_delta() / 1000));
		actor.connectObject(
			'notify::mapped', () => !actor.mapped && this.end(),
			'destroy', () => {
				flights.delete(actor);
				this._timeline.stop();
				this._endFg();
			}, this);
		flights.set(actor, this);
		this._fg = true;
		this._firstFrame = true;
		perf.beginForeground();
		this._timeline.start();
	}

	_endFg() {
		if (this._fg) {
			this._fg = false;
			perf.endForeground();
		}
	}

	/** Whether the Shell waits for it. */
	get awaited() {
		return Boolean(this._done);
	}

	/** Goes on at this pace, and tells the Shell by `done` that it arrived. */
	fly(stiffness, damping, done) {
		const effectiveStiffness = perf.stiffness(stiffness);
		const effectiveDamping = perf.damping(damping);

		this._springs.forEach(spring => spring.tune(effectiveStiffness, effectiveDamping));
		this._done = done;
		this._actor.set_pivot_point(0, 0);
		this.draw();
	}

	/** Takes a picture of the window along, which lies over it. */
	carry(clone) {
		this._clone = clone;
	}

	/** Stays with this place of the window, whatever the window does meanwhile. */
	hold(frame, buffer) {
		this._move(frame, buffer);
		this._held = true;
	}

	/** On to where the window is now, without a jump. */
	follow() {
		const { meta_window: window } = this._actor;

		this._held = false;
		this._move(window.get_frame_rect(), window.get_buffer_rect());
	}

	/**
	 * The Shell considers it done, as something else happens to the window. The actor is plain until the next
	 * draw, because the Shell may take a picture of it first.
	 */
	release() {
		this._done = null;
		this._clone = null;
		this.follow();
		this._reset();
	}

	end() {
		if (flights.delete(this._actor)) {
			this._endFg();
			this._timeline.stop();
			this._actor.disconnectObject(this);
			this._reset();
			this._done?.();
		}
	}

	_reset() {
		const { _actor: actor } = this;

		// Setting it would stop an animation of the Shell.
		if (!actor.get_transition('scale-x')) {
			actor.set_scale(1, 1);
		}

		if (this.alpha.value !== 1 && !actor.get_transition('opacity')) {
			actor.opacity = 255;
		}

		actor.translation_x = 0;
		actor.translation_y = 0;
	}

	_measure() {
		const { meta_window: window } = this._actor;

		this._frame = window.get_frame_rect();
		this._buffer = window.get_buffer_rect();
	}

	_move(frame, buffer) {
		for (const key of ['x', 'y', 'width', 'height']) {
			this[key].value += this._frame[key] - frame[key];
		}

		this._frame = frame;
		this._buffer = buffer;
	}

	_tick(seconds) {
		if (this._actor.get_transition('scale-x')) {
			// Someone else animates it now.
			this.end();
			return;
		}

		perf.sample(seconds);

		const fades = this.alpha.value !== this.alpha.target;
		// Only clamp the very first frame (cold start); subsequent frames advance at true wall-clock dt.
		const dt = this._firstFrame ? Math.min(seconds, 1 / 60) : seconds;

		this._firstFrame = false;
		const springs = this._springs;
		const restScale = perf.restScale();
		const posEpsilon = 0.25 * restScale;
		let rests = true;

		for (let i = 0; i < springs.length; i++) {
			const spring = springs[i];

			spring.step(dt);

			if (!spring.rests(posEpsilon)) {
				rests = false;
			}
		}

		this.alpha.step(dt);

		if (this.alpha.rests(0.01 * restScale) && (rests || !this.alpha.target)) {
			this.end();
			return;
		}

		if (fades) {
			this._actor.opacity = 255 * Math.clamp(this.alpha.value, 0, 1);
		}

		this.draw();
	}

	/** For whoever took over from the Shell after this frame was already prepared. */
	draw() {
		// A window that is dragged takes its flight along.
		if (!this._held) {
			this._measure();
		}

		const { _actor: actor, _frame: frame, _buffer: buffer } = this;
		const width = Math.max(1 + this.width.value / frame.width, 0);
		const height = Math.max(1 + this.height.value / frame.height, 0);
		const [x, y] = [frame.x + this.x.value, frame.y + this.y.value];

		actor.set_scale(width, height);
		actor.translation_x = x - actor.x - (frame.x - buffer.x) * width;
		actor.translation_y = y - actor.y - (frame.y - buffer.y) * height;

		this._clone?.set_position(x, y);
		this._clone?.set_scale(width * frame.width / this._clone.width, height * frame.height / this._clone.height);
	}
}
