// Motion of the dock, free of any Shell import so that Node can test it.

// Cap single-frame dt so a long suspend/stall never teleports an animation,
// while low-FPS frames (down to 4 FPS) still advance at true wall-clock speed.
const MAX_DT = 0.25;
const CRITICAL_EPSILON = 1e-4;

/** A damped spring. Damping below 1 overshoots, which is what makes the glass look liquid. */
export class Spring {
	constructor(value, stiffness, damping) {
		this.value = value;
		this.target = value;
		this.velocity = 0;
		this.tune(stiffness, damping);
	}

	tune(stiffness, damping) {
		this._stiffness = Math.max(0, stiffness);
		this._damping = Math.max(0, damping);
		this._omega = Math.sqrt(this._stiffness);
		this._friction = 2 * this._damping * this._omega;
	}

	/**
	 * Advances the spring analytically by `seconds`.
	 * Exact closed-form integration is O(1), unconditionally stable at any frame rate,
	 * and guarantees wall-clock duration never stretches into slow motion under low FPS.
	 */
	step(seconds) {
		if (!(seconds > 0)) {
			return;
		}

		const dt = Math.min(seconds, MAX_DT);
		const omega = this._omega;

		if (omega === 0) {
			this.value += this.velocity * dt;
			return;
		}

		const x0 = this.value - this.target;
		const v0 = this.velocity;

		if (x0 === 0 && v0 === 0) {
			return;
		}

		const zeta = this._damping;
		let x;
		let v;

		if (zeta < 1 - CRITICAL_EPSILON) {
			const omegaD = omega * Math.sqrt(1 - zeta * zeta);
			const decay = Math.exp(-zeta * omega * dt);
			const cos = Math.cos(omegaD * dt);
			const sin = Math.sin(omegaD * dt);
			const b = (v0 + zeta * omega * x0) / omegaD;

			x = decay * (x0 * cos + b * sin);
			v = decay * ((b * omegaD - x0 * zeta * omega) * cos - (x0 * omegaD + b * zeta * omega) * sin);
		} else if (zeta > 1 + CRITICAL_EPSILON) {
			const omegaD = omega * Math.sqrt(zeta * zeta - 1);
			const r1 = -zeta * omega + omegaD;
			const r2 = -zeta * omega - omegaD;
			const e1 = Math.exp(r1 * dt);
			const e2 = Math.exp(r2 * dt);
			const c1 = (v0 - r2 * x0) / (2 * omegaD);
			const c2 = x0 - c1;

			x = c1 * e1 + c2 * e2;
			v = c1 * r1 * e1 + c2 * r2 * e2;
		} else {
			const decay = Math.exp(-omega * dt);
			const b = v0 + omega * x0;

			x = decay * (x0 + b * dt);
			v = decay * (b - omega * (x0 + b * dt));
		}

		this.value = this.target + x;
		this.velocity = v;
	}

	settle() {
		this.value = this.target;
		this.velocity = 0;
	}

	/** Whether what is left of the motion is smaller than `precision`; if so, it ends on target. */
	rests(precision) {
		if (Math.abs(this.target - this.value) > precision || Math.abs(this.velocity) > precision * 10) {
			return false;
		}

		this.settle();

		return true;
	}
}

/** How high something bounces at `time`: 0 on the ground, 1 at the top, once every `period`. */
export function hop(time, period) {
	const part = time % period / period;

	return 4 * part * (1 - part);
}

/** Follows `pull` ever less, and never further than `limit`. */
export function rubber(pull, limit) {
	return limit * pull / (Math.abs(pull) + limit * 3);
}

/** How much an icon grows at `distance` from the pointer: 1 right below it, 0 from `reach` on. */
export function bell(distance, reach) {
	return Math.abs(distance) < reach ? (1 + Math.cos(Math.PI * distance / reach)) / 2 : 0;
}

/**
 * Makes room for scaled icons.
 *
 * @param {{center: number, width: number, scale: number}[]} items icons at rest, left to right
 * @param {number} pointer spot that must not move
 * @param {number} focus 0 grows from the middle, 1 grows around the pointer
 * @returns {{offsets: number[], left: number, right: number}} shift per icon, and growth of each side
 */
export function wave(items, pointer, focus) {
	const extra = items.map(({ width, scale }) => width * (scale - 1));
	const total = extra.reduce((sum, value) => sum + value, 0);
	let before = -total / 2;
	const raw = extra.map(value => {
		const offset = before + value / 2;

		before += value;

		return offset;
	});
	const anchor = focus * at(items, raw, pointer);

	return {
		offsets: raw.map(offset => offset - anchor),
		left: total / 2 + anchor,
		right: total / 2 - anchor,
	};
}

// Offset at any spot, interpolated between the icons around it.
function at(items, offsets, spot) {
	const next = items.findIndex(({ center }) => center >= spot);

	if (next === 0) {
		return offsets[0];
	}

	if (next === -1) {
		return offsets.at(-1) ?? 0;
	}

	const from = items[next - 1].center;
	const part = (spot - from) / (items[next].center - from);

	return offsets[next - 1] + (offsets[next] - offsets[next - 1]) * part;
}
