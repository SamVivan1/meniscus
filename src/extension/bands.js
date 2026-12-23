// How loud the bass, the middle and the treble of a sound are.
const RATE = 48000;
// Hertz, between one band and the next.
const EDGES = [150, 600, 2500];
// Of 32768. Anything quieter counts as silence.
const FLOOR = 60;

export class Bands {
	constructor() {
		this._weights = EDGES.map(edge => 1 - Math.exp(-2 * Math.PI * edge / RATE));
		this._lows = EDGES.map(() => 0);
		this._peaks = [...EDGES, 0].map(() => FLOOR);
		this._levels = this._peaks.map(() => 0);
	}

	/**
	 * @param {Int16Array} samples the next ones, in mono
	 * @returns {number[]} 0 to 1 for each band, next to the loudest it was lately, so that the volume does not matter
	 */
	read(samples) {
		const sums = this._levels.map(() => 0);

		for (const sample of samples) {
			let below = 0;

			for (let i = 0; i < EDGES.length; i++) {
				this._lows[i] += this._weights[i] * (sample - this._lows[i]);
				sums[i] += (this._lows[i] - below) ** 2;
				below = this._lows[i];
			}

			sums[EDGES.length] += (sample - below) ** 2;
		}

		this._levels = sums.map((sum, i) => {
			const loudness = Math.sqrt(sum / Math.max(samples.length, 1));

			this._peaks[i] = Math.max(loudness, this._peaks[i] * 0.985, FLOOR);

			const now = loudness > FLOOR ? loudness / this._peaks[i] : 0;
			const last = this._levels[i];
			// Up quickly, down slowly, and all the way, so that silence draws nothing.
			const level = last + (now - last) * (now > last ? 0.6 : 0.25);

			return level < 0.01 ? 0 : level;
		});

		return this._levels;
	}
}
