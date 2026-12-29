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
		this._sums = new Float64Array(EDGES.length + 1);
	}

	/**
	 * @param {Int16Array} samples the next ones, in mono
	 * @returns {number[]} 0 to 1 for each band, next to the loudest it was lately, so that the volume does not matter
	 */
	read(samples) {
		const sums = this._sums;
		const lows = this._lows;
		const weights = this._weights;
		const edgeCount = EDGES.length;

		sums.fill(0);

		for (let s = 0, len = samples.length; s < len; s++) {
			const sample = samples[s];
			let below = 0;

			for (let i = 0; i < edgeCount; i++) {
				const next = lows[i] + weights[i] * (sample - lows[i]);
				const diff = next - below;

				lows[i] = next;
				sums[i] += diff * diff;
				below = next;
			}

			const high = sample - below;

			sums[edgeCount] += high * high;
		}

		const count = Math.max(samples.length, 1);
		const peaks = this._peaks;
		const levels = this._levels;

		for (let i = 0; i <= edgeCount; i++) {
			const loudness = Math.sqrt(sums[i] / count);
			const peak = Math.max(loudness, peaks[i] * 0.985, FLOOR);
			const now = loudness > FLOOR ? loudness / peak : 0;
			const last = levels[i];
			// Up quickly, down slowly, and all the way, so that silence draws nothing.
			const level = last + (now - last) * (now > last ? 0.6 : 0.25);

			peaks[i] = peak;
			levels[i] = level < 0.01 ? 0 : level;
		}

		return levels;
	}
}
