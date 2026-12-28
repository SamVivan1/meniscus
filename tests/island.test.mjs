import assert from 'node:assert/strict';
import test from 'node:test';

import {
	DISCONNECT_DURATION_MS,
	MAX_QUEUE,
	SLEEP_GRACE_MS,
	IslandQueue,
	audioIcon,
	batteryTone,
	bluetoothIcon,
	isBluetoothAudioStream,
	normalizeMac,
	normalizeName,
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
