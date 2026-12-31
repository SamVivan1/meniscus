import assert from 'node:assert/strict';
import test from 'node:test';

import { parsePreset, serializePreset } from '../src/extension/presetData.js';

test('glass-style preset validation accepts clear and mac and rejects invalid values', () => {
	const spec = {
		'glass-style': { type: 's', choices: ['clear', 'mac'] },
		'follow-style': { type: 'b' },
	};

	for (const value of ['clear', 'mac']) {
		const raw = serializePreset({ 'glass-style': value, 'follow-style': true }, '0.23.1');
		const parsed = parsePreset(raw, spec);

		assert.equal(parsed.ok, true);
		assert.deepEqual(parsed.applied, { 'glass-style': value, 'follow-style': true });
		assert.deepEqual(parsed.skipped, []);
	}

	const bad = serializePreset({ 'glass-style': 'frosted', 'follow-style': false }, '0.23.1');
	const parsedBad = parsePreset(bad, spec);

	assert.equal(parsedBad.ok, true);
	assert.deepEqual(parsedBad.applied, { 'follow-style': false });
	assert.deepEqual(parsedBad.skipped, ['glass-style']);
});
