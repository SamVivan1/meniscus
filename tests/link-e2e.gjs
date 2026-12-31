// Real GJS end-to-end loopback test for Meniscus Link (KDE Connect v8).
// Simulates GNOME Shell's conflicting global Gio._promisify overrides to prove immunity.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// Intentionally mimic GNOME Shell's conflicting read_line_finish (returns Uint8Array)
// and leave DtlsConnection.handshake_async untouched.
Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async', 'read_line_finish');
Gio._promisify(Gio.TlsConnection.prototype, 'handshake_async');

import { LinkEngine } from '../src/extension/linkProtocol.js';

function assert(cond, msg) {
	if (!cond) {
		throw new Error(`ASSERTION FAILED: ${msg}`);
	}
}

function sha256File(path) {
	const [ok, bytes] = GLib.file_get_contents(path);

	assert(ok, `Could not read ${path}`);
	const ck = new GLib.Checksum(GLib.ChecksumType.SHA256);

	ck.update(bytes);
	return ck.get_string();
}

function rmRf(path) {
	try {
		const f = Gio.File.new_for_path(path);

		if (f.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY) {
			const it = f.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
			let info;

			while ((info = it.next_file(null))) {
				rmRf(it.get_child(info).get_path());
			}
			it.close(null);
		}
		f.delete(null);
	} catch {}
}

const tmpRoot = GLib.dir_make_tmp('meniscus-link-e2e-XXXXXX');
const desktopDir = GLib.build_filenamev([tmpRoot, 'desktop']);
const phoneDir = GLib.build_filenamev([tmpRoot, 'phone']);
const srcFilePath = GLib.build_filenamev([tmpRoot, 'payload.bin']);
const dstFilePath = GLib.build_filenamev([tmpRoot, 'received.bin']);

// Create ~150 KB deterministic test payload (spans multiple 64 KiB chunks).
const payload = new Uint8Array(150 * 1024);

for (let i = 0; i < payload.length; i++) {
	payload[i] = (i * 31 + 17) & 0xff;
}
GLib.file_set_contents(srcFilePath, payload);

const loop = new GLib.MainLoop(null, false);
let exitCode = 1;
let desktop = null;
let phone = null;

const timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15, () => {
	printerr('E2E TIMEOUT');
	loop.quit();
	return GLib.SOURCE_REMOVE;
});

async function run() {
	let desktopConnected;
	let phoneConnected;
	let resolveDesktopConn;
	let resolvePhoneConn;
	let resolvePairReq;
	let resolvePhonePaired;
	let resolveDesktopPaired;
	let resolvePing;
	let resolveFileRecv;

	desktopConnected = new Promise(r => (resolveDesktopConn = r));
	phoneConnected = new Promise(r => (resolvePhoneConn = r));
	const pairReqP = new Promise(r => (resolvePairReq = r));
	const phonePairedP = new Promise(r => (resolvePhonePaired = r));
	const desktopPairedP = new Promise(r => (resolveDesktopPaired = r));
	const pingP = new Promise(r => (resolvePing = r));
	const fileRecvP = new Promise(r => (resolveFileRecv = r));

	const errors = [];

	desktop = new LinkEngine({
		getDeviceName: () => 'TestDesktop',
		deviceType: 'laptop',
		configDir: desktopDir,
		tcpPortMin: 27160,
		tcpPortMax: 27170,
		udpPort: 27160,
		transferPortMin: 27390,
		transferPortMax: 27400,
		onConnectionChanged: (dev, conn) => {
			if (conn) {
				resolveDesktopConn(dev);
			}
		},
		onPairChanged: (dev, paired) => {
			if (paired) {
				resolveDesktopPaired(dev);
			}
		},
		onPacket: () => {},
		onError: msg => errors.push(`desktop: ${msg}`),
	});

	phone = new LinkEngine({
		getDeviceName: () => 'TestPhone',
		deviceType: 'phone',
		configDir: phoneDir,
		tcpPortMin: 27180,
		tcpPortMax: 27190,
		udpPort: 27180,
		transferPortMin: 27410,
		transferPortMax: 27420,
		onConnectionChanged: (dev, conn) => {
			if (conn) {
				resolvePhoneConn(dev);
			}
		},
		onPairRequest: (dev, code) => resolvePairReq({ dev, code }),
		onPairChanged: (dev, paired) => {
			if (paired) {
				resolvePhonePaired(dev);
			}
		},
		onPacket: (dev, packet) => {
			if (packet.type === 'kdeconnect.ping') {
				resolvePing(packet);
			} else if (packet.type === 'kdeconnect.share.request' && packet.body.filename) {
				phone.receivePayload(dev, packet, Gio.File.new_for_path(dstFilePath))
					.then(resolveFileRecv)
					.catch(err => errors.push(`recv: ${err.message}`));
			}
		},
		onError: msg => errors.push(`phone: ${msg}`),
	});

	await desktop.start();
	await phone.start();
	print('1. Started both LinkEngines');

	// Connect Desktop -> Phone over UDP discovery (triggers real TCP + TLS role-reversed + v8 post-TLS identity exchange).
	assert(desktop.connectHost(`127.0.0.1:${phone.localInfo.tcpPort}`), 'connectHost returned false');
	await Promise.all([desktopConnected, phoneConnected]);
	print('2. UDP/TCP/TLS v8 handshake & post-TLS identity exchange OK');

	const phoneId = phone.localInfo.deviceId;
	const desktopId = desktop.localInfo.deviceId;

	// Pair request & SHA-256 verification key parity check.
	await desktop.pair(phoneId);
	const { code: phoneCode } = await pairReqP;
	const desktopCode = desktop.getDevice(phoneId).verificationKey;

	assert(phoneCode && phoneCode.length === 8, `Bad phone verification key: ${phoneCode}`);
	assert(desktopCode === phoneCode, `Verification key mismatch: desktop=${desktopCode} phone=${phoneCode}`);
	print(`3. Verification key match OK (${desktopCode})`);

	assert(phone.acceptPair(desktopId), 'acceptPair failed');
	await Promise.all([desktopPairedP, phonePairedP]);
	print('4. Pairing & TOFU certificate pinning OK');

	// Encrypted Ping packet.
	assert(await desktop.sendPacket(phoneId, {
		type: 'kdeconnect.ping',
		body: { message: 'Meniscus E2E!' },
	}), 'sendPacket ping failed');
	const pingPkt = await pingP;

	assert(pingPkt.body.message === 'Meniscus E2E!', `Unexpected ping body: ${JSON.stringify(pingPkt.body)}`);
	print('5. Encrypted ping packet OK');

	// Multi-chunk streaming TLS file transfer.
	const [sendOk, recvPath] = await Promise.all([
		desktop.sendFiles(phoneId, [srcFilePath]),
		fileRecvP,
	]);

	assert(sendOk, 'sendFiles returned false');
	assert(recvPath === dstFilePath, `Unexpected recvPath: ${recvPath}`);
	const srcHash = sha256File(srcFilePath);
	const dstHash = sha256File(dstFilePath);

	assert(srcHash === dstHash, `SHA-256 mismatch: ${srcHash} !== ${dstHash}`);
	print(`6. Streaming TLS file transfer OK (150 KB, sha256=${srcHash.slice(0, 12)}…)`);

	assert(errors.length === 0, `Unexpected engine errors: ${errors.join(' | ')}`);
	exitCode = 0;
	print('E2E PASS');
}

run()
	.catch(err => {
		printerr(`E2E FAIL: ${err.message}\n${err.stack ?? ''}`);
		exitCode = 1;
	})
	.finally(() => {
		GLib.source_remove(timerId);
		desktop?.stop();
		phone?.stop();
		rmRf(tmpRoot);
		loop.quit();
	});

loop.run();
imports.system.exit(exitCode);
