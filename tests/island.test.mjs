import assert from 'node:assert/strict';
import test from 'node:test';

import {
	DISCONNECT_DURATION_MS,
	FACE_ID_FAILED_DURATION_MS,
	FACE_ID_MATCHED_DURATION_MS,
	FACE_ID_SCAN_TIMEOUT_MS,
	MAX_LIVE_ACTIVITIES,
	MAX_QUEUE,
	MAX_SHELF_ITEMS,
	MAX_TEXT_CHARS,
	OSD_DURATION_MS,
	SLEEP_GRACE_MS,
	IslandQueue,
	PrivacyState,
	ShelfStore,
	TimerState,
	audioIcon,
	batteryTone,
	bluetoothIcon,
	faceIdEvent,
	formatDuration,
	isBluetoothAudioStream,
	normalizeMac,
	normalizeName,
	osdCategory,
	parseUriList,
	upowerIcon,
} from '../src/extension/islandData.js';

test('normalizeMac handles BlueZ, colon, dash, and PipeWire formats', () => {
	assert.equal(normalizeMac('aa:bb:cc:dd:ee:ff'), 'AA:BB:CC:DD:EE:FF');
	assert.equal(normalizeMac('12-34-56-78-9a-bc'), '12:34:56:78:9A:BC');
	assert.equal(normalizeMac('/org/bluez/hci0/dev_DE_AD_BE_EF_00_01'), 'DE:AD:BE:EF:00:01');
	assert.equal(normalizeMac('bluez_output.11_22_33_44_55_66.1'), '11:22:33:44:55:66');
	assert.equal(normalizeMac('not-a-mac'), null);
	assert.equal(normalizeMac(''), null);
});

test('normalizeName and batteryTone work as expected', () => {
	assert.equal(normalizeName('  AirPods  Pro (2nd Gen) '), 'airpods pro 2nd gen');
	assert.equal(batteryTone(10), 'hot');
	assert.equal(batteryTone(19), 'hot');
	assert.equal(batteryTone(20), 'warm');
	assert.equal(batteryTone(39), 'warm');
	assert.equal(batteryTone(40), 'good');
	assert.equal(batteryTone(100), 'good');
	assert.equal(batteryTone(null), null);
});

test('icon helpers map BlueZ, UPower, and audio streams accurately', () => {
	assert.equal(bluetoothIcon('audio-headset'), 'audio-headset-symbolic');
	assert.equal(bluetoothIcon('input-mouse-symbolic'), 'input-mouse-symbolic');
	assert.equal(bluetoothIcon('unknown-kind'), 'bluetooth-active-symbolic');

	assert.equal(upowerIcon(1, true, 80), 'ac-adapter-symbolic');
	assert.equal(upowerIcon(1, true, 100), 'battery-full-charged-symbolic');
	assert.equal(upowerIcon(5, true, 70), 'input-mouse-symbolic');
	assert.equal(upowerIcon(6, true, 90), 'input-keyboard-symbolic');
	assert.equal(upowerIcon(12, true, 50), 'input-gaming-symbolic');
	assert.equal(upowerIcon(17, true, 65), 'audio-headset-symbolic');
	assert.equal(upowerIcon(19, true, 65), 'audio-headphones-symbolic');

	assert.equal(audioIcon('audio-headphones', '', ''), 'audio-headphones-symbolic');
	assert.equal(audioIcon('', 'analog-output-lineout', 'HDMI Audio'), 'video-display-symbolic');
	assert.equal(audioIcon('', '', 'USB DAC'), 'audio-card-symbolic');
	assert.equal(isBluetoothAudioStream('bluez_output.AA_BB_CC_DD_EE_FF.1', '', ''), true);
	assert.equal(isBluetoothAudioStream('alsa_output.pci-0000_00_1f.3', '', 'Speakers'), false);
});

test('BlueZ connect followed by delayed battery updates active item in place', () => {
	const queue = new IslandQueue();

	const first = queue.push({
		key: 'bt:AA:BB:CC:DD:EE:01',
		category: 'bluetooth',
		state: 'connected',
		title: 'AirPods Pro',
		battery: null,
	}, 1000);

	assert.equal(first.action, 'show');
	assert.equal(first.item.battery, null);

	const batteryUpdate = queue.updateBattery({
		key: 'bt:AA:BB:CC:DD:EE:01',
		battery: 84.6,
	});

	assert.equal(batteryUpdate.matched, true);
	assert.equal(batteryUpdate.isActive, true);
	assert.equal(queue.active.battery, 85);
	assert.equal(queue.pending.length, 0);
});

test('UPower device matching recent BlueZ connect merges battery instead of duplicating', () => {
	const queue = new IslandQueue();

	queue.push({
		key: 'bt:AA:BB:CC:DD:EE:02',
		category: 'bluetooth',
		state: 'connected',
		title: 'MX Master 3S',
		battery: null,
	}, 1000);

	const dup = queue.push({
		key: 'upower:/org/freedesktop/UPower/devices/mouse_dev_AA_BB_CC_DD_EE_02',
		category: 'power',
		state: 'connected',
		title: 'Logitech MX Master 3S',
		battery: 72,
	}, 1800);

	assert.equal(dup.action, 'update');
	assert.equal(queue.active.battery, 72);
	assert.equal(queue.pending.length, 0);

	// Fuzzy name match fallback when MAC is absent on UPower entry.
	const fuzzy = queue.push({
		key: 'upower:/org/freedesktop/UPower/devices/hidpp_battery_0',
		category: 'power',
		state: 'connected',
		title: 'MX Master 3S',
		battery: 71,
	}, 2200);

	assert.equal(fuzzy.action, 'update');
	assert.equal(queue.active.battery, 71);
});

test('Bluetooth audio stream switches right after BlueZ connect are suppressed', () => {
	const queue = new IslandQueue();

	queue.push({
		key: 'bt:11:22:33:44:55:66',
		category: 'bluetooth',
		state: 'connected',
		title: 'Sony WH-1000XM5',
	}, 1000);

	const btSink = queue.push({
		key: 'audio:42',
		category: 'audio',
		state: 'connected',
		title: 'Sony WH-1000XM5',
		isBluetoothAudio: true,
	}, 1500);

	assert.equal(btSink.action, 'suppressed');

	const nameMatchedSink = queue.push({
		key: 'audio:43',
		category: 'audio',
		state: 'connected',
		title: 'Sony WH-1000XM5',
		isBluetoothAudio: false,
	}, 2000);

	assert.equal(nameMatchedSink.action, 'suppressed');

	const wiredSink = queue.push({
		key: 'audio:44',
		category: 'audio',
		state: 'connected',
		title: 'Wired Headphones',
		isBluetoothAudio: false,
	}, 2100);

	assert.equal(wiredSink.action, 'queued');
});

test('disconnect uses shorter duration and replaces active connect of same device', () => {
	const queue = new IslandQueue();

	queue.push({
		key: 'bt:AA:BB:CC:DD:EE:03',
		category: 'bluetooth',
		state: 'connected',
		title: 'AirPods Pro',
		battery: 90,
	}, 1000);

	const off = queue.push({
		key: 'bt:AA:BB:CC:DD:EE:03',
		category: 'bluetooth',
		state: 'disconnected',
		title: 'AirPods Pro',
	}, 1500);

	assert.equal(off.action, 'show');
	assert.equal(off.item.state, 'disconnected');
	assert.equal(off.item.durationMs, DISCONNECT_DURATION_MS);
	assert.equal(off.item.battery, null);
});

test('sleep grace suppresses bursts while bypassGrace test events pass through', () => {
	const queue = new IslandQueue();

	queue.noteWake(5000);

	const blocked = queue.push({
		key: 'bt:AA:BB:CC:DD:EE:04',
		category: 'bluetooth',
		state: 'connected',
		title: 'Burst Device',
	}, 5000 + SLEEP_GRACE_MS - 100);

	assert.equal(blocked.action, 'suppressed');

	const manual = queue.push({
		key: 'bt:TEST:00:00:00:00:01',
		category: 'bluetooth',
		state: 'connected',
		title: 'AirPods Pro',
		bypassGrace: true,
	}, 5000 + 200);

	assert.equal(manual.action, 'show');

	const afterGrace = queue.push({
		key: 'drive:usb1',
		category: 'drive',
		state: 'connected',
		title: 'USB Drive',
	}, 5000 + SLEEP_GRACE_MS);

	assert.equal(afterGrace.action, 'queued');
});

test('queue coalesces duplicate keys and evicts oldest when full', () => {
	const queue = new IslandQueue();

	queue.push({ key: 'active', category: 'drive', state: 'connected', title: 'Active' }, 0);

	for (let i = 1; i <= MAX_QUEUE + 1; i++) {
		queue.push({ key: `d${i}`, category: 'drive', state: 'connected', title: `Drive ${i}` }, i * 10);
	}

	assert.equal(queue.pending.length, MAX_QUEUE);
	assert.equal(queue.pending[0].key, 'd2');

	const coalesced = queue.push({
		key: 'd3',
		category: 'drive',
		state: 'connected',
		title: 'Drive 3 Renamed',
	}, 200);

	assert.equal(coalesced.action, 'coalesced');
	assert.equal(queue.pending.length, MAX_QUEUE);
	assert.equal(queue.pending.find(item => item.key === 'd3').title, 'Drive 3 Renamed');
});

test('formatDuration, parseUriList, and osdCategory handle edge cases cleanly', () => {
	assert.equal(formatDuration(0), '0:00');
	assert.equal(formatDuration(65), '1:05');
	assert.equal(formatDuration(3661), '1:01:01');
	assert.equal(formatDuration(-10), '0:00');

	const parsed = parseUriList('# comment\r\nfile:///tmp/a.png\r\n\nhttps://example.com\r\nnot-a-uri');

	assert.deepEqual(parsed, ['file:///tmp/a.png', 'https://example.com']);
	assert.equal(osdCategory('audio-volume-high-symbolic', '').key, 'osd:volume');
	assert.equal(osdCategory('display-brightness-symbolic', '').key, 'osd:brightness');
	assert.equal(osdCategory('keyboard-brightness-symbolic', '').key, 'osd:kbd');
	assert.equal(osdCategory('audio-input-microphone-symbolic', '').key, 'osd:mic');
});

test('PrivacyState tracks changes, dot order, and summary', () => {
	const privacy = new PrivacyState();

	assert.equal(privacy.update({ camera: false }), false);
	assert.equal(privacy.update({ camera: true, micActive: true, micApps: ['Meet'] }), true);
	assert.equal(privacy.update({ camera: true, micActive: true, micApps: ['Meet'] }), false);
	assert.deepEqual(privacy.dots(), ['camera', 'mic']);
	assert.equal(privacy.summary().subtitle, 'Meet');

	privacy.update({ screenRecording: true });
	assert.deepEqual(privacy.dots(), ['camera', 'mic', 'screen']);
});

test('TimerState handles start, pause, resume, +60s, and completion accurately', () => {
	const timer = new TimerState();

	const started = timer.start(120, 'Focus', 1000);

	assert.equal(started.formatted, '2:00');
	assert.equal(started.running, true);

	const paused = timer.pause(31000);

	assert.equal(paused.paused, true);
	assert.equal(paused.remainingSec, 90);
	assert.equal(timer.snapshot(999999).remainingSec, 90);

	timer.resume(50000);
	timer.addSeconds(60, 50000);
	assert.equal(timer.snapshot(50000).remainingSec, 150);

	const done = timer.snapshot(200000);

	assert.equal(done.finished, true);
	assert.equal(done.progress, 100);
});

test('ShelfStore deduplicates, evicts past MAX_SHELF_ITEMS, and caps text length', () => {
	const shelf = new ShelfStore();

	shelf.add({ uri: 'file:///home/user/photo.png' });
	assert.equal(shelf.items[0].kind, 'image');
	shelf.add({ uri: 'file:///home/user/photo.png' });
	assert.equal(shelf.count, 1);

	const longText = 'x'.repeat(MAX_TEXT_CHARS + 500);

	shelf.add({ text: longText });
	assert.equal(shelf.items[0].text.length, MAX_TEXT_CHARS);

	for (let i = 0; i < MAX_SHELF_ITEMS + 3; i++) {
		shelf.add({ uri: `file:///tmp/file-${i}.txt` });
	}

	assert.equal(shelf.count, MAX_SHELF_ITEMS);
	assert.equal(shelf.items[0].label, `file-${MAX_SHELF_ITEMS + 2}.txt`);
});

test('IslandQueue handles OSD preemption in-place and live activity priority fallback', () => {
	const queue = new IslandQueue();

	queue.upsertLive({ key: 'live:progress:nautilus', category: 'live-progress', title: 'Files', progress: 40, badgeText: '40%' });
	queue.upsertLive({ key: 'live:timer', category: 'live-timer', title: 'Focus', progress: 20, badgeText: '20:00' });
	assert.equal(queue.currentLive().key, 'live:timer');

	queue.upsertLive({ key: 'live:screencast', category: 'live-screencast', title: 'Recording', badgeText: '0:05' });
	assert.equal(queue.currentLive().key, 'live:screencast');

	for (let i = 0; i < MAX_LIVE_ACTIVITIES + 2; i++) {
		queue.upsertLive({ key: `live:progress:app${i}`, category: 'live-progress', title: `App ${i}` });
	}

	assert.equal(queue.liveActivities.size, MAX_LIVE_ACTIVITIES);

	queue.push({ key: 'bt:1', category: 'bluetooth', state: 'connected', title: 'AirPods' }, 1000);
	const osd1 = queue.push({ key: 'osd:volume', category: 'osd', title: 'Volume', level: 0.5 }, 1200);

	assert.equal(osd1.action, 'show');
	assert.equal(osd1.item.durationMs, OSD_DURATION_MS);
	assert.equal(queue.pending[0].key, 'bt:1');

	const osd2 = queue.push({ key: 'osd:volume', category: 'osd', title: 'Volume', level: 0.7 }, 1300);

	assert.equal(osd2.action, 'update');
	assert.equal(queue.active.level, 0.7);
	assert.equal(queue.advance().key, 'bt:1');
	assert.equal(queue.advance(), null);
	assert.ok(queue.displayItem().persistent);
});

test('faceIdEvent maps scanning, matched, failed, prewarm, and idle accurately', () => {
	assert.equal(faceIdEvent('prewarm'), null);
	assert.equal(faceIdEvent('idle'), null);

	const scan = faceIdEvent('scanning', { user: 'alice' });

	assert.equal(scan.category, 'face-id');
	assert.equal(scan.faceIdState, 'scanning');
	assert.equal(scan.state, 'connected');
	assert.equal(scan.title, 'Face ID');
	assert.equal(scan.subtitle, 'Verifying alice');
	assert.equal(scan.tone, null);
	assert.equal(scan.durationMs, FACE_ID_SCAN_TIMEOUT_MS);
	assert.equal(scan.bypassGrace, true);

	const matched = faceIdEvent('matched', { user: 'alice', elapsedMs: 284.6 });

	assert.equal(matched.faceIdState, 'matched');
	assert.equal(matched.state, 'connected');
	assert.equal(matched.title, 'Unlocked');
	assert.equal(matched.badgeText, '285ms');
	assert.equal(matched.tone, 'good');
	assert.equal(matched.durationMs, FACE_ID_MATCHED_DURATION_MS);

	const matchedNoElapsed = faceIdEvent('matched', { elapsedMs: 0 });

	assert.equal(matchedNoElapsed.badgeText, '');

	const noFace = faceIdEvent('failed', { detail: 'no_face' });

	assert.equal(noFace.faceIdState, 'failed');
	assert.equal(noFace.state, 'connected');
	assert.equal(noFace.title, 'Look at camera');
	assert.equal(noFace.tone, 'hot');
	assert.equal(noFace.durationMs, FACE_ID_FAILED_DURATION_MS);

	assert.equal(faceIdEvent('failed', { detail: 'camera_error' }).title, 'Camera busy');
	assert.equal(faceIdEvent('failed', { detail: 'no_match' }).title, 'Use password');
});

test('IslandQueue handles Face ID preemption, in-place transitions, and sleep grace bypass', () => {
	const queue = new IslandQueue();

	queue.noteWake(5000);
	queue.push({ key: 'bt:1', category: 'bluetooth', state: 'connected', title: 'AirPods', bypassGrace: true }, 5100);

	const scan = queue.push(faceIdEvent('scanning', { user: 'sam' }), 5200);

	assert.equal(scan.action, 'show');
	assert.equal(queue.active.category, 'face-id');
	assert.equal(queue.active.faceIdState, 'scanning');
	assert.equal(queue.pending[0].key, 'bt:1');

	const matched = queue.push(faceIdEvent('matched', { user: 'sam', elapsedMs: 310 }), 5500);

	assert.equal(matched.action, 'update');
	assert.equal(queue.active.faceIdState, 'matched');
	assert.equal(queue.active.title, 'Unlocked');
	assert.equal(queue.active.badgeText, '310ms');
	assert.equal(queue.active.tone, 'good');

	assert.equal(queue.advance().key, 'bt:1');
	assert.equal(queue.advance(), null);
});
