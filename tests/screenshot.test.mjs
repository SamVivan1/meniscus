import test from 'node:test';
import assert from 'node:assert/strict';

import {
	PinRegistry,
	ScreenshotDeduplicator,
	adjustOpacity,
	clampPinRect,
	computeHudPosition,
	computePinFitSize,
	computePinZoom,
	isScreenshotFilename,
	nextOpacityStep,
} from '../src/extension/screenshotData.js';

const WORK = { x: 0, y: 32, width: 1920, height: 1048 };

test('isScreenshotFilename accepts image formats and ignores temp/hidden files', () => {
	assert.equal(isScreenshotFilename('Screenshot From 2026-12-30 01-14-59.png'), true);
	assert.equal(isScreenshotFilename('capture.JPG'), true);
	assert.equal(isScreenshotFilename('clip.webp'), true);
	assert.equal(isScreenshotFilename('.hidden.png'), false);
	assert.equal(isScreenshotFilename('.goutputstream-XYZ123'), false);
	assert.equal(isScreenshotFilename('shot.png.tmp'), false);
	assert.equal(isScreenshotFilename('notes.txt'), false);
	assert.equal(isScreenshotFilename(''), false);
});

test('ScreenshotDeduplicator suppresses duplicates within window and stays bounded', () => {
	const dedup = new ScreenshotDeduplicator(2500, 6);

	assert.equal(dedup.accept('/tmp/a.png', 1000), true);
	assert.equal(dedup.accept('/tmp/a.png', 2000), false);
	assert.equal(dedup.accept('/tmp/a.png', 3600), true);

	for (let i = 0; i < 20; i++) {
		dedup.accept(`/tmp/shot-${i}.png`, 5000 + i * 10);
	}

	assert.ok(dedup.size <= 6, `expected <= 6 entries, got ${dedup.size}`);
});

test('computeHudPosition places HUD in bottom-right and bottom-left above dock', () => {
	const right = computeHudPosition(WORK, 304, 216, 'bottom-right', 96);
	const left = computeHudPosition(WORK, 304, 216, 'bottom-left', 96);

	assert.equal(right.x, 1920 - 304 - 20);
	assert.equal(right.y, 32 + 1048 - 216 - 96);
	assert.equal(left.x, 20);
	assert.equal(left.y, right.y);
});

test('computePinFitSize and computePinZoom preserve aspect ratio and respect bounds', () => {
	const fit = computePinFitSize(3840, 2160, WORK, 0.42);

	assert.ok(fit.width <= Math.round(1920 * 0.42));
	assert.ok(fit.height <= Math.round(1048 * 0.42));
	assert.ok(Math.abs(fit.width / fit.height - 16 / 9) < 0.03);

	const zoomedIn = computePinZoom({ x: 400, y: 200, width: fit.width, height: fit.height }, 16 / 9, 4, WORK);

	assert.ok(zoomedIn.width > fit.width);
	assert.ok(Math.abs(zoomedIn.width / zoomedIn.height - 16 / 9) < 0.03);

	const zoomedMax = computePinZoom(zoomedIn, 16 / 9, 30, WORK);

	assert.ok(zoomedMax.width <= Math.round(1920 * 0.85));
	assert.ok(zoomedMax.height <= Math.round(1048 * 0.85));

	const zoomedMin = computePinZoom(zoomedIn, 16 / 9, -40, WORK);

	assert.ok(zoomedMin.width >= 120);
});

test('clampPinRect keeps pinned overlay reachable on screen', () => {
	const clamped = clampPinRect({ x: -1000, y: -50, width: 320, height: 200 }, WORK);

	assert.ok(clamped.x + clamped.width >= 64);
	assert.ok(clamped.y >= WORK.y);
});

test('opacity stepping and PinRegistry eviction stay bounded', () => {
	assert.equal(nextOpacityStep(1.0), 0.72);
	assert.equal(nextOpacityStep(0.72), 0.42);
	assert.equal(nextOpacityStep(0.42), 1.0);
	assert.equal(adjustOpacity(1.0, 5), 1.0);
	assert.equal(adjustOpacity(0.3, -5), 0.25);

	const reg = new PinRegistry(3);

	assert.deepEqual(reg.add('a'), []);
	assert.deepEqual(reg.add('b'), []);
	assert.deepEqual(reg.add('c'), []);
	assert.deepEqual(reg.add('d'), ['a']);
	assert.equal(reg.count, 3);
	assert.deepEqual(reg.setMaxPins(2), ['b']);
	assert.deepEqual(reg.items, ['c', 'd']);
});
