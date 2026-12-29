// Frame-budget governor, free of any Shell import so that Node can test it.

const EMA_ALPHA = 0.2;
const COOLDOWN_MS = 1500;
const POWER_MODES = new Set(['full', 'saver', 'ultra']);
const STATE_RANK = { full: 0, pressured: 1, heavy: 2 };

/** Tracks actual frame time with hysteresis and power-saver floors so effects shed smoothly and never flap. */
export class Budget {
	constructor(frameMs = 1000 / 60) {
		this._frameMs = frameMs;
		this._enabled = true;
		this._powerMode = 'full';
		this.state = 'full';
		this.ema = frameMs;
		this._high = 0;
		this._low = 0;
	}

	_floorState() {
		if (this._powerMode === 'ultra') {
			return 'heavy';
		}

		if (this._powerMode === 'saver') {
			return 'pressured';
		}

		return 'full';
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

	get powerMode() {
		return this._powerMode;
	}

	set powerMode(mode) {
		const next = POWER_MODES.has(mode) ? mode : 'full';

		if (next === this._powerMode) {
			return;
		}

		const prevFloor = this._floorState();

		this._powerMode = next;
		const floor = this._floorState();

		if (STATE_RANK[this.state] < STATE_RANK[floor] || STATE_RANK[floor] < STATE_RANK[prevFloor]) {
			this.state = floor;
			this.ema = this._frameMs;
			this._high = 0;
			this._low = 0;
		}
	}

	reset() {
		this.state = this._floorState();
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
		const floorRank = STATE_RANK[this._floorState()];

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
			} else if (this.ema < this._frameMs * 1.25 && floorRank < STATE_RANK.pressured) {
				this._high = 0;

				if (++this._low >= 60) {
					this.state = 'full';
					this._low = 0;
				}
			} else {
				this._high = 0;
				this._low = 0;
			}
		} else if (this.ema < this._frameMs * 1.8 && floorRank < STATE_RANK.heavy) {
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
			const floorRank = STATE_RANK[this._floorState()];

			if (this.state === 'heavy' && floorRank < STATE_RANK.heavy) {
				this.state = 'pressured';
			} else if (this.state === 'pressured' && floorRank < STATE_RANK.pressured) {
				this.state = 'full';
			}

			this.ema = this._frameMs;
			this._high = 0;
			this._low = 0;
		}

		return this.state;
	}

	/** Raises spring stiffness under load or power saving so transitions finish crisply in fewer GPU frames. */
	stiffness(base) {
		if (this.state === 'heavy') {
			return base * 1.4;
		}

		if (this.state === 'pressured') {
			return base * 1.25;
		}

		return base;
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

	/** Widens settle precision under load or power saving to cut invisible sub-pixel tail frames. */
	restScale() {
		if (this.state === 'heavy') {
			return 4;
		}

		if (this.state === 'pressured') {
			return 2.5;
		}

		return 1;
	}

	quality() {
		return this.state === 'heavy' || this._powerMode !== 'full' ? 0 : 1;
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

	frugalGlass() {
		return this._powerMode === 'saver' || this._powerMode === 'ultra';
	}

	ultraLight() {
		return this._powerMode === 'ultra';
	}

	allowHoverSwell() {
		return this.state === 'full' && this._powerMode === 'full';
	}

	allowDragJelly() {
		return this.state === 'full' && this._powerMode === 'full';
	}

	fastMinimize() {
		return this.state === 'heavy' || this._powerMode !== 'full';
	}
}
