import assert from 'node:assert/strict';
import test from 'node:test';

import { Spring, bell, hop, rubber, wave } from '../src/extension/liquid.js';

const row = scales => scales.map((scale, index) => ({ center: 30 + index * 60, width: 60, scale }));

test('a soft spring overshoots, then rests on its target', () => {
	const spring = new Spring(0, 300, 0.5);
	let highest = 0;

	spring.target = 1;

	for (let frame = 0; frame < 120; frame++) {
		spring.step(1 / 60);
		highest = Math.max(highest, spring.value);
	}

	assert.ok(highest > 1.05 && highest < 1.5);
	assert.ok(spring.rests(0.001));
	assert.equal(spring.value, 1);
});

test('a dropped frame does not blow the spring up', () => {
	const spring = new Spring(0, 600, 0.6);

	spring.target = 1;
	spring.step(5);
	assert.ok(Math.abs(spring.value) < 2);
});

test('analytical spring matches across 60 FPS and 10 FPS (no slow motion)', () => {
	for (const damping of [0.55, 1.0, 1.4]) {
		const fast = new Spring(0, 420, damping);
		const slow = new Spring(0, 420, damping);

		fast.target = 100;
		slow.target = 100;

		// Advance both by exactly 0.30 seconds of wall-clock time.
		for (let i = 0; i < 18; i++) {
			fast.step(1 / 60);
		}

		for (let i = 0; i < 3; i++) {
			slow.step(0.1);
		}

		assert.ok(Math.abs(fast.value - slow.value) < 1e-6,
			`damping ${damping}: 60fps=${fast.value}, 10fps=${slow.value}`);
		assert.ok(Math.abs(fast.velocity - slow.velocity) < 1e-5,
			`damping ${damping}: vel 60fps=${fast.velocity}, 10fps=${slow.velocity}`);
	}
});

test('rubber gives less and less, both ways', () => {
	assert.equal(rubber(0, 10), 0);
	assert.ok(rubber(20, 10) - rubber(10, 10) < rubber(10, 10));
	assert.ok(rubber(1e6, 10) < 10);
	assert.equal(rubber(-50, 10), -rubber(50, 10));
});

test('a hop leaves the ground and lands on it again', () => {
	assert.equal(hop(0, 0.6), 0);
	assert.ok(Math.abs(hop(0.3, 0.6) - 1) < 1e-9);
	assert.ok(hop(0.599, 0.6) < 0.01);
	assert.ok(Math.abs(hop(0.75, 0.6) - hop(0.15, 0.6)) < 1e-9);
});

test('only icons within reach grow', () => {
	assert.equal(bell(0, 100), 1);
	assert.equal(bell(100, 100), 0);
	assert.equal(bell(-300, 100), 0);
});

test('growing icons keep touching, and the glass grows by as much', () => {
	const items = row([1, 1.2, 1.5, 1.2, 1]);
	const { offsets, left, right } = wave(items, 150, 1);

	for (let i = 1; i < items.length; i++) {
		const gap = (items[i].center + offsets[i] - items[i].width * items[i].scale / 2) -
			(items[i - 1].center + offsets[i - 1] + items[i - 1].width * items[i - 1].scale / 2);

		assert.ok(Math.abs(gap) < 1e-9);
	}

	assert.ok(Math.abs(left + right - 60 * 0.9) < 1e-9);
});

test('the icon below the pointer stays there', () => {
	const { offsets } = wave(row([1.5, 1.2, 1, 1]), 30, 1);

	assert.ok(Math.abs(offsets[0]) < 1e-9);
});

test('an empty dock is fine', () => {
	assert.deepEqual(wave([], 10, 1), { offsets: [], left: 0, right: 0 });
});
