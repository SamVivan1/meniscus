import assert from 'node:assert/strict';
import test from 'node:test';

import {
	MAX_COMMANDS,
	PROTOCOL_PORT_DEFAULT,
	SPECIAL_KEY_TO_KEYVAL,
	batteryIconName,
	deviceIconName,
	extractMatchingKnownHostPorts,
	findSingleUrl,
	formatBytes,
	formatVerificationKey,
	isPinnedCertValid,
	isSafeAutoOpenUrl,
	networkTypeLabel,
	normalizeLocalPath,
	packetHasPayload,
	parseAddress,
	parseCommandsJson,
	parsePacket,
	parseTrustedStore,
	sanitizeDeviceName,
	sanitizeFilename,
	serializeCommandsJson,
	serializePacket,
	serializeTrustedStore,
	signalIconName,
	uniqueFilePath,
	validateDeviceId,
} from '../src/extension/linkData.js';

test('validateDeviceId accepts valid KDE Connect IDs and rejects invalid ones', () => {
	assert.equal(validateDeviceId('a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4'), true);
	assert.equal(validateDeviceId('12345678-1234-1234-1234-1234567890ab'), true);
	assert.equal(validateDeviceId('android_device_12345'), true);
	assert.equal(validateDeviceId('short'), false);
	assert.equal(validateDeviceId('bad chars! ' + 'a'.repeat(30)), false);
	assert.equal(validateDeviceId('a'.repeat(65)), false);
	assert.equal(validateDeviceId(null), false);
});

test('sanitizeDeviceName strips forbidden chars and enforces 1..32 length', () => {
	assert.equal(sanitizeDeviceName('Pixel 9 Pro: (Work)!'), 'Pixel 9 Pro Work');
	assert.equal(sanitizeDeviceName('   [My/Phone\\Name]   '), 'MyPhoneName');
	assert.equal(sanitizeDeviceName('!!!???'), 'Phone');
	assert.equal(sanitizeDeviceName(''), 'Phone');
	assert.equal(sanitizeDeviceName('A'.repeat(60)).length, 32);
});

test('serializePacket and parsePacket round-trip cleanly and reject garbage', () => {
	const line = serializePacket({
		id: 123456,
		type: 'kdeconnect.share.request',
		body: { filename: 'photo.jpg' },
		payloadSize: 2048,
		payloadTransferInfo: { port: 1739 },
	});

	assert.ok(line.endsWith('\n'));
	const parsed = parsePacket(line);

	assert.equal(parsed.id, 123456);
	assert.equal(parsed.type, 'kdeconnect.share.request');
	assert.equal(parsed.body.filename, 'photo.jpg');
	assert.equal(packetHasPayload(parsed), true);

	assert.equal(parsePacket(''), null);
	assert.equal(parsePacket('{broken'), null);
	assert.equal(parsePacket('{"id":1}'), null);
	assert.equal(parsePacket('[]'), null);
});

test('sanitizeFilename prevents path traversal and handles collisions', () => {
	assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd');
	assert.equal(sanitizeFilename('C:\\Users\\test\\secret.pdf'), 'secret.pdf');
	assert.equal(sanitizeFilename('..'), 'unnamed-file');
	assert.equal(sanitizeFilename('   '), 'unnamed-file');
	assert.equal(sanitizeFilename('report\0.txt'), 'report.txt');

	const existing = new Set(['/dl/photo.jpg', '/dl/photo (1).jpg']);

	assert.equal(uniqueFilePath('/dl', '../../photo.jpg', p => existing.has(p)), '/dl/photo (2).jpg');
	assert.equal(uniqueFilePath('/dl/', 'note.txt', () => false), '/dl/note.txt');
});

test('parseAddress handles IPv4, IPv4:port, bracketed IPv6, bare IPv6, and %zone', () => {
	assert.deepEqual(parseAddress('192.168.1.42'), {
		host: '192.168.1.42',
		port: PROTOCOL_PORT_DEFAULT,
		zone: '',
		isIpv6: false,
	});
	assert.deepEqual(parseAddress('lan://192.168.1.42:1718'), {
		host: '192.168.1.42',
		port: 1718,
		zone: '',
		isIpv6: false,
	});
	assert.deepEqual(parseAddress('[fe80::1%wlan0]:1720'), {
		host: 'fe80::1',
		port: 1720,
		zone: 'wlan0',
		isIpv6: true,
	});
	assert.deepEqual(parseAddress('2001:db8::1'), {
		host: '2001:db8::1',
		port: PROTOCOL_PORT_DEFAULT,
		zone: '',
		isIpv6: true,
	});
	assert.equal(parseAddress('bad host/path'), null);
	assert.equal(parseAddress('192.168.1.1:99999'), null);
});

test('verification key, icons, network labels, URL, path, and size helpers', () => {
	assert.equal(formatVerificationKey('abcdef0123456789'), 'ABCDEF01');
	assert.equal(batteryIconName(85, true), 'battery-full-charging-symbolic');
	assert.equal(batteryIconName(12, false), 'battery-low-symbolic');
	assert.equal(batteryIconName(-1, false), 'battery-missing-symbolic');
	assert.equal(signalIconName(4), 'network-cellular-signal-excellent-symbolic');
	assert.equal(signalIconName(-1), 'network-cellular-offline-symbolic');
	assert.equal(networkTypeLabel('LTE'), '4G');
	assert.equal(networkTypeLabel('NR'), '5G');
	assert.equal(deviceIconName('phone'), 'smartphone-symbolic');

	assert.equal(findSingleUrl('  https://example.com/path?a=1  '), 'https://example.com/path?a=1');
	assert.equal(findSingleUrl('check https://example.com now'), null);
	assert.equal(findSingleUrl('https://a.com\nhttps://b.com'), null);

	assert.equal(normalizeLocalPath('file:///home/user/my%20file.pdf'), '/home/user/my file.pdf');
	assert.equal(normalizeLocalPath('/tmp/test.bin'), '/tmp/test.bin');
	assert.equal(normalizeLocalPath('https://example.com'), null);

	assert.equal(formatBytes(512), '512 B');
	assert.equal(formatBytes(1536), '1.5 KB');
	assert.equal(SPECIAL_KEY_TO_KEYVAL[12], 0xff0d);
});

test('parseCommandsJson validates entries and enforces MAX_COMMANDS cap', () => {
	const big = {};

	for (let i = 0; i < MAX_COMMANDS + 10; i++) {
		big[`k${i}`] = { name: `Cmd ${i}`, command: `echo ${i}` };
	}

	big.bad = { name: '', command: 'ls' };

	const serialized = serializeCommandsJson(big);
	const parsed = parseCommandsJson(serialized);

	assert.equal(Object.keys(parsed).length, MAX_COMMANDS);
	assert.equal(parsed.bad, undefined);
	assert.deepEqual(parseCommandsJson('not json'), {});
});

test('parseTrustedStore and serializeTrustedStore persist only valid paired entries', () => {
	const id = '1234567890abcdef1234567890abcdef';
	const fakePem = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';
	const store = parseTrustedStore(serializeTrustedStore({
		[id]: {
			id,
			name: 'Pixel 9',
			type: 'phone',
			certPem: fakePem,
			paired: true,
			lastHost: '192.168.1.10',
			lastPort: 1716,
			lastSeen: 1700000000,
		},
		invalid: { name: 'Bad' },
	}));

	assert.equal(Object.keys(store).length, 1);
	assert.equal(store[id].paired, true);
	assert.equal(store[id].certPem, fakePem);
});

test('isSafeAutoOpenUrl permits only clean http/https URLs', () => {
	assert.equal(isSafeAutoOpenUrl('https://example.com/path?a=1'), true);
	assert.equal(isSafeAutoOpenUrl('  http://localhost:8080/test  '), true);
	assert.equal(isSafeAutoOpenUrl('HTTPS://github.com/SamVivan1/meniscus'), true);
	assert.equal(isSafeAutoOpenUrl('file:///etc/passwd'), false);
	assert.equal(isSafeAutoOpenUrl('javascript:alert(1)'), false);
	assert.equal(isSafeAutoOpenUrl('mailto:user@example.com'), false);
	assert.equal(isSafeAutoOpenUrl('steam://run/440'), false);
	assert.equal(isSafeAutoOpenUrl('https://example.com/bad path'), false);
	assert.equal(isSafeAutoOpenUrl('https://example.com\nfoo'), false);
	assert.equal(isSafeAutoOpenUrl(''), false);
	assert.equal(isSafeAutoOpenUrl(null), false);
});

test('isPinnedCertValid enforces pinned certificate and rejects null peerCert', () => {
	const paired = { paired: true, certPem: 'PINNED_PEM' };

	assert.equal(isPinnedCertValid(paired, null, () => true), false);
	assert.equal(isPinnedCertValid(paired, undefined, () => true), false);
	assert.equal(isPinnedCertValid(paired, 'OTHER_PEM', (a, b) => a === b), false);
	assert.equal(isPinnedCertValid(paired, 'PINNED_PEM', (a, b) => a === b), true);
	assert.equal(isPinnedCertValid(paired, 'PINNED_PEM', () => {
		throw new Error('boom');
	}), false);
	assert.equal(isPinnedCertValid({ paired: false, certPem: '' }, null, () => false), true);
	assert.equal(isPinnedCertValid({ paired: true, certPem: '' }, null, () => false), true);
});

test('extractMatchingKnownHostPorts returns only matching ports for target host', () => {
	const knownHosts = [
		'# comment line',
		'[192.168.1.10]:1739 ssh-ed25519 AAAA',
		'[192.168.1.10]:1742,[192.168.1.10]:1742 ssh-rsa BBBB',
		'[192.168.1.10]:1800 ssh-ed25519 CCCC',
		'[192.168.1.10]:2222 ssh-ed25519 DDDD',
		'[192.168.1.99]:1740 ssh-ed25519 EEEE',
		'|1|hashed|value ssh-ed25519 FFFF',
	].join('\n');

	assert.deepEqual(extractMatchingKnownHostPorts(knownHosts, '192.168.1.10', 1739, 1764, 2222), [1739, 1742, 2222]);
	assert.deepEqual(extractMatchingKnownHostPorts(knownHosts, '192.168.1.10', 1739, 1764, 0), [1739, 1742]);
	assert.deepEqual(extractMatchingKnownHostPorts(knownHosts, '10.0.0.1'), []);
	assert.deepEqual(extractMatchingKnownHostPorts('', '192.168.1.10'), []);
});
