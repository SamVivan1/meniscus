import assert from 'node:assert/strict';
import test from 'node:test';

import { bestPicture, board, identify, inOrder, mergeOrder, parseService, plainLabel, slotAt } from '../src/extension/trayData.js';

test('apps register with a name, a path or both', () => {
	assert.deepEqual(parseService('org.kde.StatusNotifierItem-1-1', ':1.5'), { bus: 'org.kde.StatusNotifierItem-1-1', path: '/StatusNotifierItem' });
	assert.deepEqual(parseService('/org/ayatana/x', ':1.5'), { bus: ':1.5', path: '/org/ayatana/x' });
	assert.deepEqual(parseService(':1.9/a/b', ':1.5'), { bus: ':1.9', path: '/a/b' });
	assert.equal(parseService('', ':1.5').bus, '');
});

test('Electron apps are told apart by their program', () => {
	assert.equal(identify('chrome_status_icon_1', 'slack'), 'slack:chrome_status_icon_1');
	assert.equal(identify('steam', 'steam'), 'steam');
	assert.equal(identify('', 'app'), 'app');
	assert.equal(identify('', ''), '');
});

test('labels lose the marks for shortcuts', () => {
	assert.deepEqual(['_File', 'Save _As', 'a__b', 'end_'].map(plainLabel), ['File', 'Save As', 'a_b', 'end']);
});

test('picks a picture that is large enough and what it says it is', () => {
	const square = (size, bytes = size * size * 4) => ({ width: size, height: size, bytes });

	assert.equal(bestPicture([square(128), square(22), square(64)], 64).width, 64);
	assert.equal(bestPicture([square(22), square(16)], 64).width, 22);
	assert.equal(bestPicture([square(64, 10), square(0), square(-4), square(5000)], 64), null);
});

test('an order survives apps that are not running', () => {
	assert.deepEqual(inOrder(['new', 'b', 'a'], ['a', 'gone', 'b']), ['a', 'b', 'new']);
	assert.deepEqual(mergeOrder(['a', 'gone', 'b'], ['new', 'b', 'a']), ['new', 'gone', 'b', 'a']);
	assert.deepEqual(mergeOrder([], ['b', 'b', 'a']), ['b', 'a']);
});

test('a dropped icon lands where the board shows it', () => {
	const sizes = { columns: 4, width: 10, height: 10, title: 4 };
	const places = board(5, 0, sizes);

	assert.deepEqual(places.pinned[4], { x: 0, y: 14 });
	assert.equal(places.second, 24);
	assert.equal(places.height, 38);

	for (const [part, isPinned] of [['pinned', true], ['others', false]]) {
		board(3, 6, sizes)[part].forEach(({ x, y }, index) =>
			assert.deepEqual(slotAt(x + 5, y + 5, 3, 6, sizes), { isPinned, index }));
	}

	assert.deepEqual(slotAt(-50, -50, 3, 6, sizes), { isPinned: true, index: 0 });
	assert.deepEqual(slotAt(500, 500, 3, 6, sizes), { isPinned: false, index: 6 });
	assert.deepEqual(slotAt(5, 5, 0, 0, sizes), { isPinned: true, index: 0 });
});
