import test from 'node:test';
import assert from 'node:assert/strict';

import {
	LAYOUT_PRESETS,
	LAYOUT_PRESETS_PORTRAIT,
	ZONE_DEFS,
	computeCenterRect,
	computeFreeRect,
	computeSyncedNeighborResize,
	computeZoneRect,
	detectAdaptiveSnap,
	detectEdgeSnap,
	getLayoutPresets,
	isPortraitWorkArea,
	nextCycleZone,
	rectBottom,
	rectRight,
} from '../src/extension/tilingData.js';

const WORK = { x: 0, y: 32, width: 1600, height: 968 };
const PORTRAIT = { x: 0, y: 32, width: 1080, height: 1888 };

test('computeZoneRect produces gap-accurate non-overlapping halves, top/bottom, and quarters', () => {
	const left = computeZoneRect(WORK, ZONE_DEFS['left-50'], 8, 10, false);
	const right = computeZoneRect(WORK, ZONE_DEFS['right-50'], 8, 10, false);

	assert.equal(left.x, 10);
	assert.equal(left.y, 42);
	assert.equal(right.x - rectRight(left), 8);
	assert.equal(rectRight(right), 1590);
	assert.equal(left.height, 948);
	assert.equal(right.height, 948);

	// Vertical top/bottom split on portrait monitor
	const top = computeZoneRect(PORTRAIT, ZONE_DEFS['top-50'], 8, 8, false);
	const bottom = computeZoneRect(PORTRAIT, ZONE_DEFS['bottom-50'], 8, 8, false);

	assert.equal(top.width, 1064);
	assert.equal(bottom.width, 1064);
	assert.equal(bottom.y - rectBottom(top), 8);
	assert.equal(rectBottom(bottom), 32 + 1888 - 8);

	const maxNoGap = computeZoneRect(WORK, ZONE_DEFS.maximize, 8, 10, false);

	assert.equal(maxNoGap.maximize, true);
	assert.equal(maxNoGap.width, 1600);

	const maxWithGap = computeZoneRect(WORK, ZONE_DEFS.maximize, 8, 10, true);

	assert.equal(maxWithGap.maximize, false);
	assert.equal(maxWithGap.x, 10);
	assert.equal(maxWithGap.width, 1580);
});

test('LAYOUT_PRESETS and LAYOUT_PRESETS_PORTRAIT cover 100% area and include Top/Bottom 50-50', () => {
	assert.equal(LAYOUT_PRESETS.length, 7);
	assert.equal(LAYOUT_PRESETS_PORTRAIT.length, 7);
	assert.ok(LAYOUT_PRESETS.some(p => p.id === 'halves-vertical'));
	assert.equal(LAYOUT_PRESETS_PORTRAIT[0].id, 'halves-vertical');
	assert.equal(isPortraitWorkArea(PORTRAIT), true);
	assert.equal(isPortraitWorkArea(WORK), false);
	assert.equal(getLayoutPresets(PORTRAIT), LAYOUT_PRESETS_PORTRAIT);
	assert.equal(getLayoutPresets(WORK), LAYOUT_PRESETS);

	for (const preset of [...LAYOUT_PRESETS, ...LAYOUT_PRESETS_PORTRAIT]) {
		const area = preset.zones.reduce((sum, z) => sum + z.w * z.h, 0);

		assert.ok(Math.abs(area - 1.0) < 0.005, `${preset.id} total area=${area}`);
	}
});

test('detectEdgeSnap distinguishes halves, quarters, bottom, and portrait top/bottom split', () => {
	assert.deepEqual(detectEdgeSnap(5, 500, WORK), { zoneId: 'left-50', pickerTrigger: false, holdZoneId: null });
	assert.deepEqual(detectEdgeSnap(1595, 500, WORK), { zoneId: 'right-50', pickerTrigger: false, holdZoneId: null });
	assert.deepEqual(detectEdgeSnap(5, 45, WORK), { zoneId: 'top-left', pickerTrigger: false, holdZoneId: null });
	assert.deepEqual(detectEdgeSnap(1595, 45, WORK), { zoneId: 'top-right', pickerTrigger: false, holdZoneId: null });
	assert.deepEqual(detectEdgeSnap(5, 990, WORK), { zoneId: 'bottom-left', pickerTrigger: false, holdZoneId: null });
	assert.deepEqual(detectEdgeSnap(1595, 990, WORK), { zoneId: 'bottom-right', pickerTrigger: false, holdZoneId: null });
	assert.deepEqual(detectEdgeSnap(800, 38, WORK, 18, 0.16, true), { zoneId: 'maximize', holdZoneId: 'top-50', pickerTrigger: true });
	assert.deepEqual(detectEdgeSnap(800, 995, WORK), { zoneId: 'bottom-50', pickerTrigger: false, holdZoneId: null });
	assert.equal(detectEdgeSnap(800, 500, WORK), null);

	// Portrait monitor: top edge defaults to top-50 (with maximize on hold), bottom edge to bottom-50
	assert.deepEqual(detectEdgeSnap(540, 38, PORTRAIT, 18, 0.16, true), { zoneId: 'top-50', holdZoneId: 'maximize', pickerTrigger: true });
	assert.deepEqual(detectEdgeSnap(540, 1915, PORTRAIT), { zoneId: 'bottom-50', pickerTrigger: false, holdZoneId: null });
});

test('nextCycleZone cycles landscape halves and portrait top/bottom splits', () => {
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

	// Portrait vertical monitor cycling
	assert.equal(nextCycleZone(null, 'up', true), 'top-50');
	assert.equal(nextCycleZone('top-50', 'up', true), 'top-65');
	assert.equal(nextCycleZone('top-65', 'up', true), 'maximize');
	assert.equal(nextCycleZone('maximize', 'down', true), 'top-50');
	assert.equal(nextCycleZone('top-50', 'down', true), 'bottom-50');
	assert.equal(nextCycleZone(null, 'down', true), 'bottom-50');
	assert.equal(nextCycleZone('bottom-50', 'down', true), 'bottom-65');
	assert.equal(nextCycleZone('bottom-65', 'down', true), 'restore');
});

test('computeFreeRect finds remaining unfilled half (landscape & portrait) and adaptive snap splits', () => {
	const left = computeZoneRect(WORK, ZONE_DEFS['left-65'], 8, 8, false);
	const free = computeFreeRect(WORK, [left], 8, 8);

	assert.ok(free);
	assert.equal(free.x, rectRight(left) + 8);
	assert.ok(free.width > 500);

	// Portrait: top half occupied -> free rect is bottom half
	const top = computeZoneRect(PORTRAIT, ZONE_DEFS['top-50'], 8, 8, false);
	const freeBottom = computeFreeRect(PORTRAIT, [top], 8, 8);

	assert.ok(freeBottom);
	assert.equal(freeBottom.y, rectBottom(top) + 8);
	assert.ok(freeBottom.height > 800);

	const overFree = detectAdaptiveSnap(free.x + 100, free.y + 200, WORK, [{ id: 1, ...left }], 8, 8);

	assert.ok(overFree && !overFree.splitTarget);
	assert.equal(overFree.rect.x, free.x);

	const overLeft = detectAdaptiveSnap(left.x + left.width - 30, left.y + 400, WORK, [{ id: 1, ...left }], 8, 8);

	assert.ok(overLeft && overLeft.splitTarget);
	assert.equal(overLeft.splitTarget.id, 1);
	assert.equal(overLeft.rect.x - rectRight(overLeft.splitTarget.rect), 8);
});

test('computeSyncedNeighborResize moves shared vertical and horizontal borders cleanly', () => {
	const leftBefore = computeZoneRect(WORK, ZONE_DEFS['left-50'], 8, 8, false);
	const rightBefore = computeZoneRect(WORK, ZONE_DEFS['right-50'], 8, 8, false);
	const leftAfter = { ...leftBefore, width: leftBefore.width + 120 };

	const updates = computeSyncedNeighborResize(leftBefore, leftAfter, [{ id: 2, rect: rightBefore }], 8);

	assert.equal(updates.length, 1);
	assert.equal(updates[0].id, 2);
	assert.equal(updates[0].rect.x, rectRight(leftAfter) + 8);
	assert.equal(updates[0].rect.width, rightBefore.width - 120);

	// Portrait top/bottom synced horizontal border resize
	const topBefore = computeZoneRect(PORTRAIT, ZONE_DEFS['top-50'], 8, 8, false);
	const botBefore = computeZoneRect(PORTRAIT, ZONE_DEFS['bottom-50'], 8, 8, false);
	const topAfter = { ...topBefore, height: topBefore.height + 150 };
	const vUpdates = computeSyncedNeighborResize(topBefore, topAfter, [{ id: 3, rect: botBefore }], 8);

	assert.equal(vUpdates.length, 1);
	assert.equal(vUpdates[0].rect.y, rectBottom(topAfter) + 8);
	assert.equal(vUpdates[0].rect.height, botBefore.height - 150);
});

test('computeCenterRect centers cleanly within workArea', () => {
	const c = computeCenterRect(WORK);

	assert.equal(c.width, 1120);
	assert.equal(c.height, 774);
	assert.equal(c.x, 240);
	assert.equal(c.y, 32 + 97);
});
