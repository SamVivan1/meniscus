// Motion of the dock, free of any Shell import so that Node can test it.

const MAX_STEP = 1 / 240;

/** A damped spring. Damping below 1 overshoots, which is what makes the glass look liquid. */
export class Spring {
	constructor(value, stiffness, damping) {
		this.value = value;
		this.target = value;
		this.velocity = 0;
		this.tune(stiffness, damping);
	}

	tune(stiffness, damping) {
		this._stiffness = stiffness;
		this._friction = 2 * damping * Math.sqrt(stiffness);
	}

	/** Moves on by `seconds`; small steps keep it stable when frames are dropped. */
	step(seconds) {
		for (let left = Math.min(seconds, 0.1); left > 0; left -= MAX_STEP) {
			const time = Math.min(left, MAX_STEP);

			this.velocity += ((this.target - this.value) * this._stiffness - this.velocity * this._friction) * time;
			this.value += this.velocity * time;
		}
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
