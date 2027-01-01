import assert from 'node:assert/strict';
import test from 'node:test';

import { dimplePull, dimpleRadius, inwardPull, isDragExceeded } from '../src/extension/dimpleData.js';

test('dimpleRadius returns 0 for tiny surfaces and clamps for normal windows', () => {
	assert.equal(dimpleRadius(50, 100), 0);
	assert.equal(dimpleRadius(100, 63), 0);
	assert.equal(dimpleRadius(200, 200), 130);
	assert.equal(dimpleRadius(1200, 900), 220);
	assert.equal(dimpleRadius(400, 500), 144);
	assert.equal(dimpleRadius(400, 500, 2), 260);
	assert.equal(dimpleRadius(800, 1000, 2), 288);
});

test('dimplePull is zero at center and beyond radius, peaks inside', () => {
	assert.equal(dimplePull(0, 180, 36, 1), 0);
	assert.equal(dimplePull(-10, 180, 36, 1), 0);
	assert.equal(dimplePull(180, 180, 36, 1), 0);
	assert.equal(dimplePull(220, 180, 36, 1), 0);

	const mid = dimplePull(80, 180, 36, 1);
	const nearEdge = dimplePull(160, 180, 36, 1);

	assert.ok(mid > 5 && mid < 12, `expected peak around ~10px, got ${mid}`);
	assert.ok(mid > nearEdge && nearEdge > 0);
	assert.ok(Math.abs(dimplePull(80, 180, 36, -0.5) + mid * 0.5) < 1e-9);
});

test('isDragExceeded respects drag threshold and display scale', () => {
	assert.equal(isDragExceeded(100, 100, 120, 100), false);
	assert.equal(isDragExceeded(100, 100, 124, 100), false);
	assert.equal(isDragExceeded(100, 100, 125, 100), true);
	assert.equal(isDragExceeded(100, 100, 130, 100, 2), false);
	assert.equal(isDragExceeded(100, 100, 149, 100, 2), true);
});

test('inwardPull leans neighbors toward the press point and sinks slightly', () => {
	const right = inwardPull(60, 0, 260);
	const left = inwardPull(-60, 0, 260);
	const diag = inwardPull(60, 80, 260);

	assert.ok(right.leanX < 0, 'right neighbor must pull left toward press');
	assert.equal(right.leanY, 0);
	assert.ok(right.sink < 0);

	assert.ok(left.leanX > 0, 'left neighbor must pull right toward press');
	assert.ok(diag.leanX < 0 && diag.leanY < 0 && diag.sink < 0);

	const closer = inwardPull(40, 0, 260);
	const farther = inwardPull(180, 0, 260);

	assert.ok(Math.abs(closer.leanX) > Math.abs(farther.leanX));
	assert.ok(Math.abs(closer.sink) > Math.abs(farther.sink));
	assert.deepEqual(inwardPull(0, 0, 260), { leanX: 0, leanY: 0, sink: 0 });
	assert.deepEqual(inwardPull(260, 0, 260), { leanX: 0, leanY: 0, sink: 0 });
	assert.deepEqual(inwardPull(300, 0, 260), { leanX: 0, leanY: 0, sink: 0 });
});
