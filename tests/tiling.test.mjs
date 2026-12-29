import test from 'node:test';
import assert from 'node:assert/strict';

import {
	LAYOUT_PRESETS,
	ZONE_DEFS,
	computeCenterRect,
	computeFreeRect,
	computeSyncedNeighborResize,
	computeZoneRect,
	detectAdaptiveSnap,
	detectEdgeSnap,
	nextCycleZone,
	rectRight,
} from '../src/extension/tilingData.js';

const WORK = { x: 0, y: 32, width: 1600, height: 968 };

test('computeZoneRect produces gap-accurate non-overlapping halves and quarters', () => {
	const left = computeZoneRect(WORK, ZONE_DEFS['left-50'], 8, 10, false);
	const right = computeZoneRect(WORK, ZONE_DEFS['right-50'], 8, 10, false);

	assert.equal(left.x, 10);
	assert.equal(left.y, 42);
	assert.equal(right.x - rectRight(left), 8);
	assert.equal(rectRight(right), 1590);
	assert.equal(left.height, 948);
	assert.equal(right.height, 948);

	const maxNoGap = computeZoneRect(WORK, ZONE_DEFS.maximize, 8, 10, false);

	assert.equal(maxNoGap.maximize, true);
	assert.equal(maxNoGap.width, 1600);

	const maxWithGap = computeZoneRect(WORK, ZONE_DEFS.maximize, 8, 10, true);

	assert.equal(maxWithGap.maximize, false);
	assert.equal(maxWithGap.x, 10);
	assert.equal(maxWithGap.width, 1580);
});

test('LAYOUT_PRESETS cover 50/50, 65/35, 3-column, main+stack, 2x2, and maximize', () => {
	assert.equal(LAYOUT_PRESETS.length, 6);

	for (const preset of LAYOUT_PRESETS) {
		const area = preset.zones.reduce((sum, z) => sum + z.w * z.h, 0);

		assert.ok(Math.abs(area - 1.0) < 0.005, `${preset.id} total area=${area}`);
	}
});

test('detectEdgeSnap distinguishes halves, quarters, bottom, and top-center layout picker', () => {
	assert.deepEqual(detectEdgeSnap(5, 500, WORK), { zoneId: 'left-50', pickerTrigger: false });
	assert.deepEqual(detectEdgeSnap(1595, 500, WORK), { zoneId: 'right-50', pickerTrigger: false });
	assert.deepEqual(detectEdgeSnap(5, 45, WORK), { zoneId: 'top-left', pickerTrigger: false });
	assert.deepEqual(detectEdgeSnap(1595, 45, WORK), { zoneId: 'top-right', pickerTrigger: false });
	assert.deepEqual(detectEdgeSnap(5, 990, WORK), { zoneId: 'bottom-left', pickerTrigger: false });
	assert.deepEqual(detectEdgeSnap(1595, 990, WORK), { zoneId: 'bottom-right', pickerTrigger: false });
	assert.deepEqual(detectEdgeSnap(800, 38, WORK, 18, 0.16, true), { zoneId: 'maximize', pickerTrigger: true });
	assert.deepEqual(detectEdgeSnap(800, 995, WORK), { zoneId: 'bottom-50', pickerTrigger: false });
	assert.equal(detectEdgeSnap(800, 500, WORK), null);
});

test('nextCycleZone cycles halves 50->65->35 and chains halves into quarters', () => {
	assert.equal(nextCycleZone(null, 'left'), 'left-50');
	assert.equal(nextCycleZone('left-50', 'left'), 'left-65');
	assert.equal(nextCycleZone('left-65', 'left'), 'left-35');
	assert.equal(nextCycleZone('left-35', 'left'), 'left-50');

	assert.equal(nextCycleZone('left-50', 'up'), 'top-left');
	assert.equal(nextCycleZone('left-50', 'down'), 'bottom-left');
	assert.equal(nextCycleZone('right-65', 'up'), 'top-right');
	assert.equal(nextCycleZone('top-left', 'down'), 'left-50');
	assert.equal(nextCycleZone('maximize', 'down'), 'restore');
	assert.equal(nextCycleZone(null, 'up'), 'maximize');
});

test('computeFreeRect finds remaining unfilled half and adaptive snap splits existing tile', () => {
	const left = computeZoneRect(WORK, ZONE_DEFS['left-65'], 8, 8, false);
	const free = computeFreeRect(WORK, [left], 8, 8);

	assert.ok(free);
	assert.equal(free.x, rectRight(left) + 8);
	assert.ok(free.width > 500);

	// Adaptive snap over free space picks the free rect
	const overFree = detectAdaptiveSnap(free.x + 100, free.y + 200, WORK, [{ id: 1, ...left }], 8, 8);

	assert.ok(overFree && !overFree.splitTarget);
	assert.equal(overFree.rect.x, free.x);

	// Adaptive snap over existing left tile splits it cleanly
	const overLeft = detectAdaptiveSnap(left.x + left.width - 30, left.y + 400, WORK, [{ id: 1, ...left }], 8, 8);

	assert.ok(overLeft && overLeft.splitTarget);
	assert.equal(overLeft.splitTarget.id, 1);
	assert.equal(overLeft.rect.x - rectRight(overLeft.splitTarget.rect), 8);
});

test('computeSyncedNeighborResize moves shared vertical border cleanly', () => {
	const leftBefore = computeZoneRect(WORK, ZONE_DEFS['left-50'], 8, 8, false);
	const rightBefore = computeZoneRect(WORK, ZONE_DEFS['right-50'], 8, 8, false);
	const leftAfter = { ...leftBefore, width: leftBefore.width + 120 };

	const updates = computeSyncedNeighborResize(leftBefore, leftAfter, [{ id: 2, rect: rightBefore }], 8);

	assert.equal(updates.length, 1);
	assert.equal(updates[0].id, 2);
	assert.equal(updates[0].rect.x, rectRight(leftAfter) + 8);
	assert.equal(updates[0].rect.width, rightBefore.width - 120);
});

test('computeCenterRect centers cleanly within workArea', () => {
	const c = computeCenterRect(WORK);

	assert.equal(c.width, 1120);
	assert.equal(c.height, 774);
	assert.equal(c.x, 240);
	assert.equal(c.y, 32 + 97);
});
