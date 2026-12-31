import assert from 'node:assert/strict';
import test from 'node:test';

import {
	bartenderItemProgress,
	clampStep,
	isCollapsibleIndicator,
	isCollapsibleRole,
	mergePillRects,
	scrollZone,
	workspaceDirection,
} from '../src/extension/panelToolsData.js';
import {
	MAX_DOCK_FOLDERS,
	MAX_THUMB_BYTES,
	computeFanOffsets,
	folderIconName,
	isThumbnailCandidate,
	normalizeFolderList,
} from '../src/extension/stackData.js';

test('stackData filters thumbnails, normalizes folder list, and maps icons', () => {
	assert.equal(isThumbnailCandidate({ name: 'photo.png', mimeType: 'image/png', size: 1024 }), true);
	assert.equal(isThumbnailCandidate({ name: 'huge.jpg', mimeType: 'image/jpeg', size: MAX_THUMB_BYTES + 1 }), false);
	assert.equal(isThumbnailCandidate({ name: 'vector.svg', mimeType: 'image/svg+xml', size: 500 }), false);
	assert.equal(isThumbnailCandidate({ name: 'notes.pdf', mimeType: 'application/pdf', size: 1000 }), false);

	const raw = [
		'  /home/a/Pictures/  ',
		'/home/a/Pictures',
		'/home/a/Documents',
		'',
		...Array.from({ length: MAX_DOCK_FOLDERS + 3 }, (_, i) => `/tmp/f${i}`),
	];
	const normalized = normalizeFolderList(raw);

	assert.equal(normalized.length, MAX_DOCK_FOLDERS);
	assert.equal(normalized[0], '/home/a/Pictures');
	assert.equal(normalized[1], '/home/a/Documents');

	assert.equal(folderIconName('/home/u/Downloads'), 'folder-download');
	assert.equal(folderIconName('/home/u/Screenshots'), 'folder-pictures');
	assert.equal(folderIconName('/home/u/Projects'), 'folder');

	const offsets = computeFanOffsets(4);

	assert.equal(offsets.length, 4);
	assert.ok(offsets[0].shiftX > offsets[3].shiftX);
	assert.equal(offsets[3].shiftX, 0);
});

test('panelToolsData protects core roles and computes scroll zones and steps', () => {
	assert.equal(isCollapsibleRole('quickSettings'), false);
	assert.equal(isCollapsibleRole('glass-surfaces-bartender'), false);
	assert.equal(isCollapsibleRole('glass-surfaces-vitals'), false);
	assert.equal(isCollapsibleRole('glass-surfaces-spotlight'), false);
	assert.equal(isCollapsibleRole(''), false);
	assert.equal(isCollapsibleRole('some-third-party-ext'), true);

	// Hidden third-party indicators (e.g. GSConnect / Tiling Assistant) must not be counted or collapsed.
	assert.equal(isCollapsibleIndicator({
		role: 'gsconnect-device',
		indicatorVisible: false,
		containerVisible: true,
		alreadyManaged: false,
	}), false);
	assert.equal(isCollapsibleIndicator({
		role: 'third-party-hidden-container',
		indicatorVisible: true,
		containerVisible: false,
		alreadyManaged: false,
	}), false);
	assert.equal(isCollapsibleIndicator({
		role: 'third-party-managed',
		indicatorVisible: true,
		containerVisible: false,
		alreadyManaged: true,
	}), true);
	assert.equal(isCollapsibleIndicator({
		role: 'third-party-active',
		indicatorVisible: true,
		containerVisible: true,
		alreadyManaged: false,
	}), true);
	assert.equal(isCollapsibleIndicator({
		role: 'glass-surfaces-spotlight',
		indicatorVisible: true,
		containerVisible: true,
		alreadyManaged: false,
	}), false);

	assert.equal(scrollZone(100, 0, 1000), 'left');
	assert.equal(scrollZone(500, 0, 1000), 'center');
	assert.equal(scrollZone(900, 0, 1000), 'right');
	assert.equal(scrollZone(10, 0, 0), 'center');

	assert.equal(clampStep(0.98, 1, 0.05, 0, 1), 1);
	assert.equal(clampStep(0.02, -1, 0.05, 0, 1), 0);
	assert.equal(clampStep(0.5, 2, 0.05, 0, 1), 0.6);

	assert.equal(workspaceDirection('up'), -1);
	assert.equal(workspaceDirection('left'), -1);
	assert.equal(workspaceDirection('down'), 1);
	assert.equal(workspaceDirection('right'), 1);
	assert.equal(workspaceDirection('smooth'), 0);
});

test('bartender unified pill helpers interpolate right-anchored bounds and stagger icons', () => {
	// Collapsed: [1240..1280]. Expanded: chevron [1170..1210] + item [1210..1280].
	const anchor = { x1: 1170, y1: 4, x2: 1210, y2: 32 };
	const items = [{ x1: 1210, y1: 4, x2: 1280, y2: 32 }];

	const closed = mergePillRects(anchor, items, 0);

	assert.equal(closed.centerX, 1260);
	assert.equal(closed.halfW, 20);
	assert.equal(closed.anchorOffsetX, 70);

	const mid = mergePillRects(anchor, items, 0.5);

	assert.equal(mid.centerX, 1242.5);
	assert.equal(mid.halfW, 37.5);
	assert.equal(mid.anchorOffsetX, 35);

	const open = mergePillRects(anchor, items, 1);

	assert.equal(open.centerX, 1225);
	assert.equal(open.halfW, 55);
	assert.equal(open.anchorOffsetX, 0);

	// Staggered items: item 0 starts revealing before item 2.
	const firstEarly = bartenderItemProgress(0.15, 0, 3);
	const lastEarly = bartenderItemProgress(0.15, 2, 3);

	assert.ok(firstEarly.clamped > 0);
	assert.equal(lastEarly.clamped, 0);

	const settled = bartenderItemProgress(1, 2, 3);

	assert.equal(settled.clamped, 1);
});
