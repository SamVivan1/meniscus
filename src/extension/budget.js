// Frame-budget governor, free of any Shell import so that Node can test it.

const EMA_ALPHA = 0.2;
const COOLDOWN_MS = 1500;

/** Tracks actual frame time with hysteresis so effects shed smoothly and never flap. */
export class Budget {
	constructor(frameMs = 1000 / 60) {
		this._frameMs = frameMs;
		this._enabled = true;
		this.state = 'full';
		this.ema = frameMs;
		this._high = 0;
		this._low = 0;
	}

	get enabled() {
		return this._enabled;
	}

	set enabled(value) {
		this._enabled = Boolean(value);

		if (!this._enabled) {
			this.reset();
		}
	}

	reset() {
		this.state = 'full';
		this.ema = this._frameMs;
		this._high = 0;
		this._low = 0;
	}

	/** Records one frame delta in seconds and returns the current quality state. */
	sample(seconds) {
		if (!this._enabled) {
			this.reset();
			return this.state;
		}

		if (!(seconds > 0 && seconds <= 0.5)) {
			return this.state;
		}

		this.ema += (seconds * 1000 - this.ema) * EMA_ALPHA;

		if (this.state === 'full') {
			if (this.ema > this._frameMs * 1.65) {
				this._low = 0;

				if (++this._high >= 8) {
					this.state = 'pressured';
					this._high = 0;
				}
			} else {
				this._high = 0;
			}
		} else if (this.state === 'pressured') {
			if (this.ema > this._frameMs * 2.8) {
				this._low = 0;

				if (++this._high >= 12) {
					this.state = 'heavy';
					this._high = 0;
				}
			} else if (this.ema < this._frameMs * 1.25) {
				this._high = 0;

				if (++this._low >= 60) {
					this.state = 'full';
					this._low = 0;
				}
			} else {
				this._high = 0;
				this._low = 0;
			}
		} else if (this.ema < this._frameMs * 1.8) {
			if (++this._low >= 60) {
				this.state = 'pressured';
				this._low = 0;
			}
		} else {
			this._low = 0;
		}

		return this.state;
	}

	/** Steps back down after an idle pause so an old spike never sticks forever. */
	coolDown(elapsedMs) {
		if (!this._enabled) {
			this.reset();
			return this.state;
		}

		if (elapsedMs >= COOLDOWN_MS) {
			if (this.state === 'heavy') {
				this.state = 'pressured';
			} else if (this.state === 'pressured') {
				this.state = 'full';
			}

			this.ema = this._frameMs;
			this._high = 0;
			this._low = 0;
		}

		return this.state;
	}

	/** Raises spring damping when frame rate drops so overshoot does not stutter. */
	damping(base) {
		if (this.state === 'heavy') {
			return 1;
		}

		if (this.state === 'pressured') {
			return Math.min(1, base + (1 - base) * 0.65);
		}

		return base;
	}

	quality() {
		return this.state === 'heavy' ? 0 : 1;
	}

	allowRipples() {
		return this.state === 'full';
	}

	allowWaterfall() {
		return this.state === 'full';
	}

	frugalMotion() {
		return this.state !== 'full';
	}
}
