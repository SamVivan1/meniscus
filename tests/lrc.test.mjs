import assert from 'node:assert/strict';
import test from 'node:test';

import { clock, lineAt, parseLyrics } from '../src/extension/lrc.js';

test('timed lines come out in order, whatever the file looks like', () => {
	const lines = parseLyrics('[ar:Someone]\r\n[00:12.50]Second\r\n[00:01.00][01:02:25]Twice\n[00:20.00]\n[00:15]<00:15.00>By <00:15.40>word');

	assert.deepEqual(lines, [
		{ time: 1, text: 'Twice' }, { time: 12.5, text: 'Second' }, { time: 15, text: 'By word' },
		{ time: 20, text: '' }, { time: 62.25, text: 'Twice' },
	]);
});

test('an offset moves every line, but none before the start', () => {
	assert.deepEqual(parseLyrics('[offset:+500]\n[00:00.20]a\n[00:02.00]b').map(({ time }) => time), [0, 1.5]);
});

test('plain text keeps its verses and has no times', () => {
	assert.deepEqual(parseLyrics('\none\n\n\ntwo\n').map(({ text }) => text), ['one', '', 'two', '']);
	assert.equal(parseLyrics('one')[0].time, null);
	assert.deepEqual(parseLyrics(''), []);
});

test('finds the line that is sung', () => {
	const lines = parseLyrics('[00:01.00]a\n[00:05.00]b');

	assert.deepEqual([0, 1, 4.9, 5, 99].map(at => lineAt(lines, at)), [-1, 0, 0, 1, 1]);
	assert.equal(lineAt(parseLyrics('plain'), 10), -1);
});

test('times are short', () => {
	assert.deepEqual([0, 74, 3725, -3].map(clock), ['0:00', '1:14', '1:02:05', '0:00']);
});
