import assert from 'node:assert/strict';
import test from 'node:test';

import { FOCUS_ORDER, FOCUS_PROFILES, getFocusProfile } from '../src/extension/focusData.js';
import {
	MAX_MIXER_STREAMS,
	normalizeStreamVolume,
	shouldIncludeStream,
	sortStreams,
	streamDisplayName,
} from '../src/extension/mixerData.js';
import {
	MAX_PRESET_BYTES,
	PRESET_FORMAT,
	parsePreset,
	serializePreset,
} from '../src/extension/presetData.js';

test('mixerData filters event and utility streams and normalizes volume', () => {
	assert.equal(shouldIncludeStream({ appId: 'firefox', name: 'Firefox' }), true);
	assert.equal(shouldIncludeStream({ appId: 'org.gnome.VolumeControl', name: 'Settings' }), false);
	assert.equal(shouldIncludeStream({ appId: '', name: 'pw-record' }), false);
	assert.equal(shouldIncludeStream({ appId: 'app', name: 'Beep', isEvent: true }), false);
	assert.equal(shouldIncludeStream({ appId: 'meniscus', name: 'Visualizer' }), false);
	assert.equal(shouldIncludeStream({}), false);

	assert.equal(streamDisplayName({ appId: 'org.mozilla.firefox' }), 'firefox');
	assert.equal(streamDisplayName({ name: 'Spotify' }), 'Spotify');

	assert.equal(normalizeStreamVolume(32768, 65536), 0.5);
	assert.equal(normalizeStreamVolume(99999, 65536), 1);
	assert.equal(normalizeStreamVolume(-5, 65536), 0);
	assert.equal(normalizeStreamVolume(100, 0), 0);

	const many = Array.from({ length: MAX_MIXER_STREAMS + 5 }, (_, i) => ({
		label: `App ${String(i).padStart(2, '0')}`,
		muted: i < 2,
	}));
	const sorted = sortStreams(many);

	assert.equal(sorted.length, MAX_MIXER_STREAMS);
	assert.equal(sorted[0].muted, false);
	assert.equal(sorted[0].label, 'App 02');
});

test('focusData defines all profiles and falls back cleanly to off', () => {
	assert.deepEqual(FOCUS_ORDER, ['work', 'gaming', 'deep', 'off']);
	assert.equal(FOCUS_PROFILES.gaming.forceFrugal, true);
	assert.equal(FOCUS_PROFILES.deep.timerSec, 1500);
	assert.equal(FOCUS_PROFILES.work.hideBadges, true);
	assert.equal(getFocusProfile('unknown').id, 'off');
	assert.equal(getFocusProfile('gaming').id, 'gaming');
});

test('presetData round-trips valid presets and rejects malformed inputs', () => {
	const spec = {
		'show-dock': { type: 'b' },
		'icon-size': { type: 'i', min: 24, max: 64 },
		'dock-position': { type: 's', choices: ['bottom', 'left', 'right'] },
		'vitals-pinned': { type: 'as' },
	};

	const json = serializePreset({
		'vitals-pinned': ['processor/usage'],
		'show-dock': true,
		'icon-size': 44,
		'dock-position': 'left',
	}, '0.17.0');

	const ok = parsePreset(json, spec);

	assert.equal(ok.ok, true);
	assert.deepEqual(ok.applied, {
		'dock-position': 'left',
		'icon-size': 44,
		'show-dock': true,
		'vitals-pinned': ['processor/usage'],
	});
	assert.deepEqual(ok.skipped, []);

	const partial = parsePreset(JSON.stringify({
		format: PRESET_FORMAT,
		settings: {
			'show-dock': 'yes',
			'icon-size': 999,
			'dock-position': 'top',
			'unknown-key': true,
			'vitals-pinned': ['memory/usage'],
		},
	}), spec);

	assert.equal(partial.ok, true);
	assert.deepEqual(partial.applied, { 'vitals-pinned': ['memory/usage'] });
	assert.equal(partial.skipped.length, 4);

	assert.equal(parsePreset('{bad json', spec).ok, false);
	assert.equal(parsePreset(JSON.stringify({ format: 'other', settings: {} }), spec).ok, false);
	assert.equal(parsePreset('x'.repeat(MAX_PRESET_BYTES + 10), spec).ok, false);
});
