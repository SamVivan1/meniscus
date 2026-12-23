import assert from 'node:assert/strict';
import test from 'node:test';

import { Bands } from '../src/extension/bands.js';

const tone = (hertz, volume) => Int16Array.from({ length: 2048 }, (_, i) => volume * Math.sin(2 * Math.PI * hertz * i / 48000));
const settle = (bands, samples) => Array.from({ length: 30 }, () => bands.read(samples)).at(-1);

test('silence rests, also after something loud', () => {
	const bands = new Bands();

	assert.deepEqual(bands.read(new Int16Array(2048)), [0, 0, 0, 0]);
	settle(bands, tone(100, 20000));
	assert.ok(settle(bands, new Int16Array(2048)).every(level => level === 0));
	assert.ok(bands.read([]).every(Number.isFinite));
});

test('each band hears its own pitch the loudest', () => {
	[50, 300, 1200, 8000].forEach((hertz, at) => {
		const bands = new Bands();

		// All of them at full volume first, so that every band has heard its loudest.
		[50, 300, 1200, 8000].forEach(each => bands.read(tone(each, 20000)));

		const levels = settle(bands, tone(hertz, 20000)).map((level, i) => level * bands._peaks[i]);

		assert.equal(levels.indexOf(Math.max(...levels)), at, `${hertz} Hz: ${levels}`);
	});
});

test('quiet music dances as high as loud music, and falls slowly', () => {
	for (const volume of [2000, 30000]) {
		const bands = new Bands();

		assert.ok(settle(bands, tone(300, volume))[1] > 0.9);

		const after = bands.read(new Int16Array(2048))[1];

		assert.ok(after > 0.5 && after < 1, `fell to ${after}`);
	}
});
