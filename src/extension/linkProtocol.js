// Pure async GLib/Gio KDE Connect v7/v8 LAN + TLS (TOFU) transport engine for Meniscus Link.
// Zero GTK imports, zero Gio._promisify prototype mutations, and zero blocking I/O on the Shell main thread.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
	ALLOWED_CLOCK_SKEW_SEC,
	INCOMING_CAPABILITIES,
	OUTGOING_CAPABILITIES,
	PAIR_TIMEOUT_SEC,
	PROTOCOL_PORT_DEFAULT,
	PROTOCOL_PORT_MAX,
	PROTOCOL_PORT_MIN,
	PROTOCOL_VERSION,
	TRANSFER_CHUNK_BYTES,
	TRANSFER_MAX,
	TRANSFER_MIN,
	formatVerificationKey,
	isPinnedCertValid,
	normalizeLocalPath,
	packetHasPayload,
	parseAddress,
	parsePacket,
	parseTrustedStore,
	sanitizeDeviceName,
	sanitizeFilename,
	serializePacket,
	serializeTrustedStore,
	validateDeviceId,
} from './linkData.js';

const DECODER = new TextDecoder('utf-8', { fatal: false });
const ENCODER = new TextEncoder();

// ---- Explicit callback-to-Promise helpers (immune to Shell/GLib _promisify overrides) ----

export function readLineUtf8(dataIn, cancellable = null) {
	return new Promise((resolve, reject) => {
		dataIn.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (stream, res) => {
			try {
				const [line] = stream.read_line_finish_utf8(res);

				resolve(line);
			} catch (err) {
				reject(err);
			}
		});
	});
}

export async function writeAll(outStream, data, cancellable = null) {
	// Use GLib.Bytes + write_bytes_async so C holds a strong ref for the entire async I/O
	// (GJS write_all_async on raw Uint8Array can read freed/moved memory).
	const gbytes = data instanceof GLib.Bytes ? data : new GLib.Bytes(data);
	const total = gbytes.get_size();
	let offset = 0;

	while (offset < total) {
		const slice = offset === 0 ? gbytes : gbytes.toArray().slice(offset);
		const sliceBytes = slice instanceof GLib.Bytes ? slice : new GLib.Bytes(slice);
		const written = await new Promise((resolve, reject) => {
			outStream.write_bytes_async(sliceBytes, GLib.PRIORITY_DEFAULT, cancellable, (stream, res) => {
				try {
					resolve(stream.write_bytes_finish(res));
				} catch (err) {
					reject(err);
				}
			});
		});

		if (written <= 0) {
			throw new Error('Short write on stream');
		}

		offset += written;
	}

	return { ok: true, written: offset };
}

export function readBytes(inStream, size, cancellable = null) {
	return new Promise((resolve, reject) => {
		inStream.read_bytes_async(size, GLib.PRIORITY_DEFAULT, cancellable, (stream, res) => {
			try {
				resolve(stream.read_bytes_finish(res));
			} catch (err) {
				reject(err);
			}
		});
	});
}

export function closeStream(stream) {
	if (!stream) {
		return Promise.resolve();
	}

	return new Promise(resolve => {
		try {
			stream.close_async(GLib.PRIORITY_DEFAULT, null, (s, res) => {
				try {
					s.close_finish(res);
				} catch {}
				resolve();
			});
		} catch {
			resolve();
		}
	});
}

export function tlsHandshake(tls, cancellable = null) {
	return new Promise((resolve, reject) => {
		tls.handshake_async(GLib.PRIORITY_DEFAULT, cancellable, (conn, res) => {
			try {
				resolve(conn.handshake_finish(res));
			} catch (err) {
				reject(err);
			}
		});
	});
}

export function socketConnect(client, addr, cancellable = null) {
	return new Promise((resolve, reject) => {
		client.connect_async(addr, cancellable, (c, res) => {
			try {
				resolve(c.connect_finish(res));
			} catch (err) {
				reject(err);
			}
		});
	});
}

export function listenerAccept(listener, cancellable = null) {
	return new Promise((resolve, reject) => {
		listener.accept_async(cancellable, (l, res) => {
			try {
				const [conn, sourceObj] = l.accept_finish(res);

				resolve([conn, sourceObj]);
			} catch (err) {
				reject(err);
			}
		});
	});
}

export function subprocessCommunicate(proc, stdinBytes = null, cancellable = null) {
	return new Promise((resolve, reject) => {
		proc.communicate_async(
			stdinBytes ? new GLib.Bytes(stdinBytes) : null,
			cancellable,
			(p, res) => {
				try {
					const [, stdout, stderr] = p.communicate_finish(res);

					resolve({
						ok: p.get_successful(),
						status: p.get_exit_status(),
						stdout,
						stderr,
					});
				} catch (err) {
					reject(err);
				}
			}
		);
	});
}

export function subprocessWaitCheck(proc, cancellable = null) {
	return new Promise((resolve, reject) => {
		proc.wait_check_async(cancellable, (p, res) => {
			try {
				resolve(p.wait_check_finish(res));
			} catch (err) {
				reject(err);
			}
		});
	});
}

export function fileLoadContents(file, cancellable = null) {
	return new Promise((resolve, reject) => {
		file.load_contents_async(cancellable, (f, res) => {
			try {
				resolve(f.load_contents_finish(res));
			} catch (err) {
				reject(err);
			}
		});
	});
}

export function fileReplace(file, flags, cancellable = null) {
	return new Promise((resolve, reject) => {
		file.replace_async(null, false, flags, GLib.PRIORITY_DEFAULT, cancellable, (f, res) => {
			try {
				resolve(f.replace_finish(res));
			} catch (err) {
				reject(err);
			}
		});
	});
}

export function fileRead(file, cancellable = null) {
	return new Promise((resolve, reject) => {
		file.read_async(GLib.PRIORITY_DEFAULT, cancellable, (f, res) => {
			try {
				resolve(f.read_finish(res));
			} catch (err) {
				reject(err);
			}
		});
	});
}

export function fileQueryInfo(file, attrs, cancellable = null) {
	return new Promise((resolve, reject) => {
		file.query_info_async(attrs, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable, (f, res) => {
			try {
				resolve(f.query_info_finish(res));
			} catch (err) {
				reject(err);
			}
		});
	});
}

export function mountEnclosingVolume(file, op, cancellable = null) {
	return new Promise((resolve, reject) => {
		file.mount_enclosing_volume(Gio.MountMountFlags.NONE, op, cancellable, (f, res) => {
			try {
				resolve(f.mount_enclosing_volume_finish(res));
			} catch (err) {
				reject(err);
			}
		});
	});
}

export function unmountMount(mount, cancellable = null) {
	return new Promise((resolve, reject) => {
		mount.unmount_with_operation(Gio.MountUnmountFlags.NONE, null, cancellable, (m, res) => {
			try {
				resolve(m.unmount_with_operation_finish(res));
			} catch (err) {
				reject(err);
			}
		});
	});
}

// ---- Low-level socket & system helpers ----

function stripIpv4Mapped(host) {
	if (typeof host === 'string' && host.startsWith('::ffff:')) {
		return host.slice(7);
	}

	return host || '';
}

function configureKeepalive(connection) {
	try {
		const sock = connection.get_socket?.() ?? connection.socket;

		if (!sock) {
			return;
		}

		// Linux TCP keepalive constants (IPPROTO_TCP=6).
		sock.set_option(6, 4, 10); // TCP_KEEPIDLE
		sock.set_option(6, 5, 5);  // TCP_KEEPINTVL
		sock.set_option(6, 6, 3);  // TCP_KEEPCNT
		sock.set_keepalive(true);
	} catch {
		// Non-fatal on platforms lacking these socket options.
	}
}

function detectDeviceType() {
	try {
		const [ok, bytes] = GLib.file_get_contents('/sys/class/dmi/id/chassis_type');

		if (ok) {
			const code = Number(DECODER.decode(bytes).trim());

			if (code === 30 || code === 32) {
				return 'tablet';
			}

			if ([8, 9, 10, 14, 31].includes(code)) {
				return 'laptop';
			}
		}
	} catch {
		// Default below.
	}

	return 'desktop';
}

function interfaceIndex(zone) {
	if (!zone) {
		return 0;
	}

	try {
		const [ok, bytes] = GLib.file_get_contents(`/sys/class/net/${zone}/ifindex`);

		if (ok) {
			return parseInt(DECODER.decode(bytes).trim(), 10) || 0;
		}
	} catch {
		// Unknown interface.
	}

	return 0;
}

async function runSubprocess(argv, stdinBytes = null, cancellable = null) {
	const flags = (stdinBytes ? Gio.SubprocessFlags.STDIN_PIPE : Gio.SubprocessFlags.NONE)
		| Gio.SubprocessFlags.STDOUT_PIPE
		| Gio.SubprocessFlags.STDERR_PIPE;

	const proc = new Gio.Subprocess({ argv, flags });

	proc.init(cancellable);
	return subprocessCommunicate(proc, stdinBytes, cancellable);
}

function bindFirstFreePort(listener, minPort, maxPort) {
	let port = minPort;

	while (port <= maxPort) {
		try {
			listener.add_inet_port(port, null);
			return port;
		} catch (error) {
			if (port < maxPort) {
				port++;
				continue;
			}

			throw error;
		}
	}

	throw new Error(`No free port in range ${minPort}-${maxPort}`);
}

export class LinkEngine {
	/**
	 * @param {object} opts
	 * @param {() => string} opts.getDeviceName
	 * @param {(device: object, packet: object) => void} opts.onPacket
	 * @param {(devices: object[]) => void} opts.onDevicesChanged
	 * @param {(device: object, verificationKey: string) => void} opts.onPairRequest
	 * @param {(device: object, paired: boolean) => void} opts.onPairChanged
	 * @param {(device: object, connected: boolean) => void} opts.onConnectionChanged
	 * @param {(info: object) => void} opts.onTransferProgress
	 * @param {(message: string) => void} [opts.onError]
	 * @param {string} [opts.configDir]
	 * @param {string} [opts.deviceType]
	 * @param {number} [opts.tcpPortMin]
	 * @param {number} [opts.tcpPortMax]
	 * @param {number} [opts.udpPort]
	 * @param {number} [opts.transferPortMin]
	 * @param {number} [opts.transferPortMax]
	 */
	constructor(opts) {
		this._getDeviceName = opts.getDeviceName;
		this._onPacket = opts.onPacket ?? (() => {});
		this._onDevicesChanged = opts.onDevicesChanged ?? (() => {});
		this._onPairRequest = opts.onPairRequest ?? (() => {});
		this._onPairChanged = opts.onPairChanged ?? (() => {});
		this._onConnectionChanged = opts.onConnectionChanged ?? (() => {});
		this._onTransferProgress = opts.onTransferProgress ?? (() => {});
		this._onError = opts.onError ?? (msg => console.warn(`meniscus-link: ${msg}`));

		this._configDir = opts.configDir || GLib.build_filenamev([GLib.get_user_config_dir(), 'meniscus-link']);
		this._certPath = GLib.build_filenamev([this._configDir, 'certificate.pem']);
		this._keyPath = GLib.build_filenamev([this._configDir, 'private.pem']);
		this._storePath = GLib.build_filenamev([this._configDir, 'devices.json']);

		this._tcpPortMin = opts.tcpPortMin ?? PROTOCOL_PORT_MIN;
		this._tcpPortMax = opts.tcpPortMax ?? PROTOCOL_PORT_MAX;
		this._udpPort = opts.udpPort ?? PROTOCOL_PORT_DEFAULT;
		this._transferPortMin = opts.transferPortMin ?? TRANSFER_MIN;
		this._transferPortMax = opts.transferPortMax ?? TRANSFER_MAX;

		this._deviceType = opts.deviceType || detectDeviceType();
		this._identity = null; // { deviceId, cert, pubkeyBytes }
		this._devices = new Map(); // id -> DeviceRecord
		this._connectingHosts = new Set();
		this._allowedHosts = new Set();
		this._activeTransfers = new Map(); // transferId -> { cancellable }

		this._tcp = null;
		this._tcpPort = this._tcpPortMin;
		this._udp6 = null;
		this._udp4 = null;
		this._udp6Source = null;
		this._udp4Source = null;
		this._netMonitor = null;
		this._netChangedId = 0;
		this._netAvailable = true;
		this._cancellable = null;
		this._started = false;
		this._starting = null;
		this._saveTimerId = 0;
		this._emitTimerId = 0;
	}

	get started() {
		return this._started;
	}

	get keyPath() {
		return this._keyPath;
	}

	get localInfo() {
		return {
			deviceId: this._identity?.deviceId ?? '',
			deviceName: this.localDeviceName(),
			deviceType: this._deviceType,
			protocolVersion: PROTOCOL_VERSION,
			tcpPort: this._tcpPort,
			started: this._started,
		};
	}

	localDeviceName() {
		const configured = this._getDeviceName?.();

		return sanitizeDeviceName(configured || GLib.get_host_name());
	}

	_buildIdentityPacket() {
		return {
			id: Date.now(),
			type: 'kdeconnect.identity',
			body: {
				deviceId: this._identity?.deviceId ?? '',
				deviceName: this.localDeviceName(),
				deviceType: this._deviceType,
				protocolVersion: PROTOCOL_VERSION,
				tcpPort: this._tcpPort,
				incomingCapabilities: [...INCOMING_CAPABILITIES],
				outgoingCapabilities: [...OUTGOING_CAPABILITIES],
			},
		};
	}

	async start() {
		if (this._started) {
			return;
		}

		if (this._starting) {
			return this._starting;
		}

		this._starting = this._startImpl();
		try {
			await this._starting;
		} finally {
			this._starting = null;
		}
	}

	async _startImpl() {
		GLib.mkdir_with_parents(this._configDir, 0o700);
		this._cancellable = new Gio.Cancellable();

		await this._loadOrCreateIdentity();
		await this._loadStore();
		this._initTcpListener();
		this._initUdpListener();

		this._netMonitor = Gio.NetworkMonitor.get_default();
		this._netAvailable = this._netMonitor.network_available;
		this._netChangedId = this._netMonitor.connect('network-changed', (_m, avail) => {
			if (this._netAvailable === avail) {
				return;
			}

			this._netAvailable = avail;

			if (avail) {
				GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 800, () => {
					if (this._started) {
						this.scan();
					}
				});
			}
		});

		this._started = true;
		this._scheduleEmit();

		// Initial discovery sweep.
		this.scan();
	}

	stop() {
		if (!this._started && !this._cancellable) {
			return;
		}

		this._started = false;

		if (this._emitTimerId) {
			GLib.source_remove(this._emitTimerId);
			this._emitTimerId = 0;
		}

		if (this._saveTimerId) {
			GLib.source_remove(this._saveTimerId);
			this._saveTimerId = 0;
			this._saveStoreSync();
		}

		if (this._netChangedId && this._netMonitor) {
			this._netMonitor.disconnect(this._netChangedId);
			this._netChangedId = 0;
		}

		this._netMonitor = null;

		for (const transfer of this._activeTransfers.values()) {
			transfer.cancellable.cancel();
		}

		this._activeTransfers.clear();

		this._cancellable?.cancel();
		this._cancellable = null;

		for (const dev of this._devices.values()) {
			this._clearPairTimers(dev);
			this._detachConnection(dev, false);
		}

		this._connectingHosts.clear();

		if (this._udp6Source) {
			this._udp6Source.destroy();
			this._udp6Source = null;
		}

		if (this._udp4Source) {
			this._udp4Source.destroy();
			this._udp4Source = null;
		}

		if (this._udp6) {
			try {
				this._udp6.close();
			} catch {}
			this._udp6 = null;
		}

		if (this._udp4) {
			try {
				this._udp4.close();
			} catch {}
			this._udp4 = null;
		}

		if (this._tcp) {
			try {
				this._tcp.stop();
				this._tcp.close();
			} catch {}
			this._tcp = null;
		}
	}

	async _loadOrCreateIdentity() {
		const certExists = GLib.file_test(this._certPath, GLib.FileTest.EXISTS);
		const keyExists = GLib.file_test(this._keyPath, GLib.FileTest.EXISTS);

		if (!certExists || !keyExists) {
			await this._generateCert();
		}

		let cert = Gio.TlsCertificate.new_from_files(this._certPath, this._keyPath);
		let deviceId = await this._extractCommonName(cert.certificate_pem);

		if (!validateDeviceId(deviceId)) {
			// Regenerate if existing cert has an invalid CN.
			await this._generateCert();
			cert = Gio.TlsCertificate.new_from_files(this._certPath, this._keyPath);
			deviceId = await this._extractCommonName(cert.certificate_pem);
		}

		const pubkeyBytes = await this._extractPubkeyDer(cert.certificate_pem);

		this._identity = { deviceId, cert, pubkeyBytes };
	}

	async _generateCert() {
		const deviceId = GLib.uuid_string_random().replaceAll('-', '');
		const openssl = GLib.find_program_in_path('openssl');

		if (!openssl) {
			throw new Error('openssl is required to generate Meniscus Link TLS certificates');
		}

		const res = await runSubprocess([
			openssl, 'req',
			'-newkey', 'ec',
			'-pkeyopt', 'ec_paramgen_curve:prime256v1',
			'-keyout', this._keyPath,
			'-new', '-x509', '-nodes',
			'-days', '3650',
			'-subj', `/O=meniscus/OU=MeniscusLink/CN=${deviceId}`,
			'-out', this._certPath,
		], null, this._cancellable);

		if (!res.ok) {
			throw new Error(`openssl failed: ${DECODER.decode(res.stderr?.get_data() ?? new Uint8Array()).trim()}`);
		}

		try {
			GLib.chmod(this._keyPath, 0o600);
		} catch {}
	}

	async _extractCommonName(certPem) {
		const openssl = GLib.find_program_in_path('openssl');

		if (!openssl || !certPem) {
			return '';
		}

		const res = await runSubprocess(
			[openssl, 'x509', '-noout', '-subject', '-inform', 'pem'],
			ENCODER.encode(certPem),
			this._cancellable
		);

		if (!res.ok || !res.stdout) {
			return '';
		}

		const text = DECODER.decode(res.stdout.get_data() ?? new Uint8Array());
		const match = /(?:cn|CN)\s*=\s*([^,\n/]+)/.exec(text);

		return match ? match[1].trim() : '';
	}

	async _extractPubkeyDer(certPem) {
		const openssl = GLib.find_program_in_path('openssl');

		if (!openssl || !certPem) {
			return null;
		}

		const pubRes = await runSubprocess(
			[openssl, 'x509', '-noout', '-pubkey', '-inform', 'pem'],
			ENCODER.encode(certPem),
			this._cancellable
		);

		if (!pubRes.ok || !pubRes.stdout) {
			return null;
		}

		const derRes = await runSubprocess(
			[openssl, 'pkey', '-pubin', '-inform', 'pem', '-outform', 'der'],
			pubRes.stdout.get_data(),
			this._cancellable
		);

		return derRes.ok ? derRes.stdout : null;
	}

	async _loadStore() {
		try {
			const file = Gio.File.new_for_path(this._storePath);

			if (!file.query_exists(null)) {
				return;
			}

			const [ok, bytes] = await fileLoadContents(file, this._cancellable);

			if (!ok || !bytes) {
				return;
			}

			const parsed = parseTrustedStore(DECODER.decode(bytes));

			for (const [id, entry] of Object.entries(parsed)) {
				this._devices.set(id, this._createDeviceRecord(entry));
			}
		} catch (error) {
			this._onError(`Failed to load trusted device store: ${error.message}`);
		}
	}

	_createDeviceRecord(entry) {
		return {
			id: entry.id,
			name: entry.name ?? 'Phone',
			type: entry.type ?? 'phone',
			certPem: entry.certPem ?? '',
			paired: Boolean(entry.paired),
			lastHost: entry.lastHost ?? '',
			lastPort: entry.lastPort ?? PROTOCOL_PORT_DEFAULT,
			lastSeen: entry.lastSeen ?? 0,
			protocolVersion: entry.protocolVersion ?? PROTOCOL_VERSION,
			incomingCapabilities: entry.incomingCapabilities ?? [],
			outgoingCapabilities: entry.outgoingCapabilities ?? [],
			// Live connection state (never persisted).
			connected: false,
			host: entry.lastHost ?? '',
			port: entry.lastPort ?? PROTOCOL_PORT_DEFAULT,
			connection: null,
			peerCert: null,
			dataIn: null,
			connCancellable: null,
			writeQueue: Promise.resolve(),
			pairState: 'idle', // 'idle' | 'incoming' | 'outgoing'
			pairTimestamp: 0,
			pairTimerId: 0,
			verificationKey: '',
			// Plugin-populated state surfaced via D-Bus and UI.
			battery: -1,
			charging: false,
			networkType: '',
			signalStrength: -1,
			sftpMounted: false,
			sftpUri: '',
			remoteCommands: {},
			remotePlayers: {},
		};
	}

	_serializeStoreData() {
		const out = {};

		for (const [id, dev] of this._devices) {
			if (!dev.paired && !dev.lastHost) {
				continue;
			}

			out[id] = {
				id: dev.id,
				name: dev.name,
				type: dev.type,
				certPem: dev.paired ? dev.certPem : '',
				paired: dev.paired,
				lastHost: dev.lastHost,
				lastPort: dev.lastPort,
				lastSeen: dev.lastSeen,
			};
		}

		return serializeTrustedStore(out);
	}

	_scheduleSaveStore() {
		if (this._saveTimerId) {
			return;
		}

		this._saveTimerId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 250, () => {
			this._saveTimerId = 0;
			this._saveStoreAsync();
		});
	}

	async _saveStoreAsync() {
		try {
			const data = ENCODER.encode(this._serializeStoreData());
			const file = Gio.File.new_for_path(this._storePath);
			const stream = await fileReplace(
				file,
				Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
				null
			);

			await writeAll(stream, data, null);
			await closeStream(stream);
		} catch (error) {
			this._onError(`Failed to save device store: ${error.message}`);
		}
	}

	_saveStoreSync() {
		try {
			const file = Gio.File.new_for_path(this._storePath);

			file.replace_contents(
				ENCODER.encode(this._serializeStoreData()),
				null,
				false,
				Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION,
				null
			);
		} catch {}
	}

	_scheduleEmit() {
		if (this._emitTimerId) {
			return;
		}

		this._emitTimerId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 80, () => {
			this._emitTimerId = 0;
			this._onDevicesChanged(this.listDevices());
		});
	}

	notifyStateChanged() {
		this._scheduleEmit();
	}

	getDevice(deviceId) {
		return this._devices.get(deviceId) ?? null;
	}

	listDevices() {
		return [...this._devices.values()]
			.sort((a, b) => {
				if (a.connected !== b.connected) {
					return a.connected ? -1 : 1;
				}

				if (a.paired !== b.paired) {
					return a.paired ? -1 : 1;
				}

				return a.name.localeCompare(b.name);
			})
			.map(dev => ({
				id: dev.id,
				name: dev.name,
				type: dev.type,
				paired: dev.paired,
				connected: dev.connected,
				host: dev.connected ? dev.host : dev.lastHost,
				port: dev.connected ? dev.port : dev.lastPort,
				pairState: dev.pairState,
				verificationKey: dev.verificationKey,
				battery: dev.battery,
				charging: dev.charging,
				networkType: dev.networkType,
				signalStrength: dev.signalStrength,
				sftpMounted: dev.sftpMounted,
				sftpUri: dev.sftpUri,
				remoteCommands: dev.remoteCommands,
				remotePlayers: dev.remotePlayers,
			}));
	}

	_initTcpListener() {
		this._tcp = new Gio.SocketService();
		try {
			this._tcpPort = bindFirstFreePort(this._tcp, this._tcpPortMin, this._tcpPortMax);
			this._tcp.connect('incoming', (_service, connection) => {
				this._acceptIncoming(connection).catch(err => {
					this._onError(`Incoming connection failed: ${err.message}`);
				});
			});
		} catch (error) {
			try {
				this._tcp.stop();
				this._tcp.close();
			} catch {}
			this._tcp = null;
			throw error;
		}
	}

	_initUdpListener() {
		if (this._udpPort === 0) {
			return;
		}

		try {
			this._udp6 = Gio.Socket.new(
				Gio.SocketFamily.IPV6,
				Gio.SocketType.DATAGRAM,
				Gio.SocketProtocol.UDP
			);
			this._udp6.set_broadcast(true);
			this._udp6.set_blocking(false);

			const addr6 = Gio.InetSocketAddress.new(
				Gio.InetAddress.new_any(Gio.SocketFamily.IPV6),
				this._udpPort
			);

			this._udp6.bind(addr6, true);
			this._udp6Source = this._udp6.create_source(GLib.IOCondition.IN, null);
			this._udp6Source.set_callback(() => {
				this._handleUdpReadable(this._udp6);
				return GLib.SOURCE_CONTINUE;
			});
			this._udp6Source.attach(null);
		} catch {
			if (this._udp6) {
				try {
					this._udp6.close();
				} catch {}
			}
			this._udp6 = null;
		}

		if (this._udp6?.speaks_ipv4?.()) {
			return;
		}

		this._udp4 = Gio.Socket.new(
			Gio.SocketFamily.IPV4,
			Gio.SocketType.DATAGRAM,
			Gio.SocketProtocol.UDP
		);
		this._udp4.set_broadcast(true);
		this._udp4.set_blocking(false);

		const addr4 = Gio.InetSocketAddress.new(
			Gio.InetAddress.new_any(Gio.SocketFamily.IPV4),
			this._udpPort
		);

		this._udp4.bind(addr4, true);
		this._udp4Source = this._udp4.create_source(GLib.IOCondition.IN, null);
		this._udp4Source.set_callback(() => {
			this._handleUdpReadable(this._udp4);
			return GLib.SOURCE_CONTINUE;
		});
		this._udp4Source.attach(null);
	}

	_handleUdpReadable(socket) {
		try {
			let senderAddr = null;

			try {
				[, senderAddr] = socket.receive_message([], Gio.SocketMsgFlags.PEEK, null);
			} catch {
				// Still drain the datagram below.
			}

			const bytes = socket.receive_bytes(65536, 0, null);

			if (!bytes || bytes.get_size() === 0 || !senderAddr) {
				return;
			}

			const host = stripIpv4Mapped(senderAddr.address?.to_string?.() ?? '');

			if (!host) {
				return;
			}

			const packet = parsePacket(DECODER.decode(bytes.get_data() ?? new Uint8Array()));

			if (!packet || packet.type !== 'kdeconnect.identity') {
				return;
			}

			this._handleUdpIdentity(packet, host).catch(err => {
				this._onError(`UDP connect failed (${host}): ${err.message}`);
			});
		} catch (error) {
			if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.WOULD_BLOCK)) {
				this._onError(`UDP receive error: ${error.message}`);
			}
		}
	}

	_sendUdpPacket(sockAddr, serialized) {
		const data = ENCODER.encode(serialized);

		if (sockAddr.address.family === Gio.SocketFamily.IPV6) {
			if (this._udp6) {
				this._udp6.send_to(sockAddr, data, null);
			}
		} else if (this._udp4) {
			this._udp4.send_to(sockAddr, data, null);
		} else if (this._udp6) {
			this._udp6.send_to(sockAddr, data, null);
		}
	}

	/**
	 * Broadcasts a UDP identity packet and also unicasts directly to paired devices'
	 * last known IP so restrictive Wi-Fi networks still reconnect immediately.
	 */
	scan() {
		if (!this._started || !this._identity || (!this._udp6 && !this._udp4)) {
			return;
		}

		const serialized = serializePacket(this._buildIdentityPacket());

		try {
			const broadcastAddr = Gio.InetSocketAddress.new_from_string('255.255.255.255', this._udpPort);

			this._sendUdpPacket(broadcastAddr, serialized);
		} catch {
			// Broadcast may fail when offline; unicast attempts below still run safely.
		}

		for (const dev of this._devices.values()) {
			if (dev.paired && !dev.connected && dev.lastHost) {
				this._unicastIdentity(dev.lastHost, this._udpPort, serialized);
			}
		}
	}

	connectHost(address) {
		const parsed = parseAddress(address, this._udpPort || PROTOCOL_PORT_DEFAULT);

		if (!parsed || !this._started || !this._identity) {
			return false;
		}

		this._allowedHosts.add(parsed.host);
		this._unicastIdentity(
			parsed.host,
			parsed.port,
			serializePacket(this._buildIdentityPacket()),
			parsed.zone
		);

		return true;
	}

	_unicastIdentity(host, port, serialized, zone = '') {
		try {
			const inet = Gio.InetAddress.new_from_string(host);

			if (!inet) {
				return;
			}

			const sockAddr = new Gio.InetSocketAddress({
				address: inet,
				port: port || PROTOCOL_PORT_DEFAULT,
				scope_id: interfaceIndex(zone),
			});

			this._allowedHosts.add(host);
			this._sendUdpPacket(sockAddr, serialized);
		} catch {
			// Ignore unreachable addresses.
		}
	}

	_verifyPinnedCert(dev, peerCert) {
		return isPinnedCertValid(dev, peerCert, (pem, cert) => {
			const pinned = Gio.TlsCertificate.new_from_pem(pem, -1);

			return pinned.is_same(cert);
		});
	}

	async _wrapTlsClient(connection, cancellable) {
		configureKeepalive(connection);

		const remoteAddr = connection.get_socket?.().get_remote_address?.() ?? null;
		const tls = Gio.TlsClientConnection.new(connection, remoteAddr);

		tls.set_certificate(this._identity.cert);
		tls.validation_flags = 0;
		tls.connect('accept-certificate', () => true);

		await tlsHandshake(tls, cancellable);
		return tls;
	}

	async _wrapTlsServer(connection, cancellable) {
		configureKeepalive(connection);

		const tls = Gio.TlsServerConnection.new(connection, this._identity.cert);

		tls.authentication_mode = Gio.TlsAuthenticationMode.REQUIRED;
		tls.connect('accept-certificate', () => true);

		await tlsHandshake(tls, cancellable);
		return tls;
	}

	async _exchangePostTlsIdentity(tls, dataIn, initialIdentity, cancellable) {
		const outBytes = ENCODER.encode(serializePacket(this._buildIdentityPacket()));

		// Exchange simultaneously so neither peer can deadlock waiting on the other.
		const [, line] = await Promise.all([
			writeAll(tls.get_output_stream(), outBytes, cancellable),
			readLineUtf8(dataIn, cancellable),
		]);
		const nextIdentity = parsePacket(line);

		if (!nextIdentity || nextIdentity.type !== 'kdeconnect.identity') {
			throw new Error('Missing post-TLS identity packet');
		}

		if (nextIdentity.body.deviceId !== initialIdentity.body.deviceId) {
			throw new Error('Post-TLS deviceId mismatch');
		}

		if (nextIdentity.body.protocolVersion !== initialIdentity.body.protocolVersion) {
			throw new Error('Post-TLS protocolVersion mismatch');
		}

		return nextIdentity;
	}

	/**
	 * Incoming TCP connection -> KDE Connect role reversal: upgrade as TLS CLIENT.
	 */
	async _acceptIncoming(rawConnection) {
		const remoteAddr = rawConnection.get_socket?.().get_remote_address?.();
		const host = stripIpv4Mapped(remoteAddr?.address?.to_string?.() ?? '');
		const connCancellable = new Gio.Cancellable();

		try {
			const preStream = new Gio.DataInputStream({
				base_stream: rawConnection.get_input_stream(),
				close_base_stream: false,
			});
			const line = await readLineUtf8(preStream, connCancellable);

			await closeStream(preStream);

			const identity = parsePacket(line);

			if (!identity || identity.type !== 'kdeconnect.identity') {
				throw new Error(`Invalid incoming identity packet: ${typeof line}`);
			}

			const deviceId = identity.body.deviceId;

			if (!validateDeviceId(deviceId) || deviceId === this._identity.deviceId) {
				closeStream(rawConnection);
				return;
			}

			const tls = await this._wrapTlsClient(rawConnection, connCancellable);
			const dataIn = new Gio.DataInputStream({
				base_stream: tls.get_input_stream(),
				close_base_stream: false,
			});

			let finalIdentity = identity;

			if ((identity.body.protocolVersion ?? 7) >= 8) {
				finalIdentity = await this._exchangePostTlsIdentity(tls, dataIn, identity, connCancellable);
			}

			this._attachChannel(finalIdentity, host, this._tcpPort, tls, dataIn, connCancellable);
		} catch (error) {
			connCancellable.cancel();
			closeStream(rawConnection);
			if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
				this._onError(`Accept incoming failed (${host}): ${error.message}`);
			}
		}
	}

	/**
	 * Outgoing TCP connection from UDP discovery -> KDE Connect role reversal: upgrade as TLS SERVER.
	 */
	async _handleUdpIdentity(identity, host) {
		const deviceId = identity.body.deviceId;

		if (!validateDeviceId(deviceId) || deviceId === this._identity.deviceId) {
			return;
		}

		const tcpPort = Number(identity.body.tcpPort) || PROTOCOL_PORT_DEFAULT;
		const existing = this._devices.get(deviceId);

		if (existing?.connected) {
			return;
		}

		const key = `${host}:${tcpPort}`;

		if (this._connectingHosts.has(key)) {
			return;
		}

		this._connectingHosts.add(key);
		const connCancellable = new Gio.Cancellable();
		let rawConnection = null;

		try {
			const addr = Gio.InetSocketAddress.new_from_string(host, tcpPort);
			const client = new Gio.SocketClient({ enable_proxy: false, timeout: 8 });

			rawConnection = await socketConnect(client, addr, connCancellable);

			const idBytes = ENCODER.encode(serializePacket(this._buildIdentityPacket()));

			await writeAll(rawConnection.get_output_stream(), idBytes, connCancellable);

			const tls = await this._wrapTlsServer(rawConnection, connCancellable);
			const dataIn = new Gio.DataInputStream({
				base_stream: tls.get_input_stream(),
				close_base_stream: false,
			});

			let finalIdentity = identity;

			if ((identity.body.protocolVersion ?? 7) >= 8) {
				finalIdentity = await this._exchangePostTlsIdentity(tls, dataIn, identity, connCancellable);
			}

			this._attachChannel(finalIdentity, host, tcpPort, tls, dataIn, connCancellable);
		} catch (error) {
			connCancellable.cancel();
			closeStream(rawConnection);
			if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
				this._onError(`Connect to ${host}:${tcpPort} failed: ${error.message}`);
			}
		} finally {
			this._connectingHosts.delete(key);
		}
	}

	_attachChannel(identity, host, port, tls, dataIn, connCancellable) {
		const deviceId = identity.body.deviceId;
		let dev = this._devices.get(deviceId);

		if (!dev) {
			dev = this._createDeviceRecord({
				id: deviceId,
				name: sanitizeDeviceName(identity.body.deviceName),
				type: identity.body.deviceType || 'phone',
				lastHost: host,
				lastPort: port,
			});
			this._devices.set(deviceId, dev);
		}

		const peerCert = tls.get_peer_certificate?.() ?? null;

		if (dev.paired && (!peerCert || !this._verifyPinnedCert(dev, peerCert))) {
			this._onError(`Certificate verification failed for ${dev.name}; rejecting connection and resetting pairing`);
			this._setPaired(dev, false, null);
			connCancellable?.cancel();
			closeStream(tls);
			return;
		}

		// Replace any stale connection cleanly.
		if (dev.connection) {
			this._detachConnection(dev, false);
		}

		dev.name = sanitizeDeviceName(identity.body.deviceName);
		dev.type = identity.body.deviceType || dev.type || 'phone';
		dev.protocolVersion = Number(identity.body.protocolVersion) || 7;
		dev.incomingCapabilities = Array.isArray(identity.body.incomingCapabilities)
			? identity.body.incomingCapabilities
			: [];
		dev.outgoingCapabilities = Array.isArray(identity.body.outgoingCapabilities)
			? identity.body.outgoingCapabilities
			: [];
		dev.host = host;
		dev.port = port;
		dev.lastHost = host;
		dev.lastPort = port;
		dev.lastSeen = Math.floor(Date.now() / 1000);
		dev.connection = tls;
		dev.peerCert = peerCert;
		dev.dataIn = dataIn;
		dev.connCancellable = connCancellable;
		dev.writeQueue = Promise.resolve();
		dev.connected = true;

		this._scheduleSaveStore();
		this._scheduleEmit();
		this._onConnectionChanged(dev, true);
		this._readLoop(dev, tls, dataIn, connCancellable);
	}

	_detachConnection(dev, emit = true) {
		const wasConnected = dev.connected;

		dev.connected = false;
		const oldConn = dev.connection;
		const oldCancel = dev.connCancellable;

		dev.connection = null;
		dev.dataIn = null;
		dev.connCancellable = null;
		dev.peerCert = null;
		dev.writeQueue = Promise.resolve();

		oldCancel?.cancel();
		if (oldConn) {
			closeStream(oldConn);
		}

		if (emit && wasConnected) {
			this._scheduleEmit();
			this._onConnectionChanged(dev, false);
		}
	}

	async _readLoop(dev, tls, dataIn, cancellable) {
		try {
			while (dev.connection === tls && !cancellable.is_cancelled()) {
				const line = await readLineUtf8(dataIn, cancellable);

				if (line === null) {
					break;
				}

				const packet = parsePacket(line);

				if (!packet) {
					continue;
				}

				if (packet.type === 'kdeconnect.pair') {
					await this._handlePairPacket(dev, packet);
				} else if (dev.paired) {
					this._onPacket(dev, packet);
				} else {
					// Remote thinks we're paired while we're not.
					this.sendPacket(dev.id, { type: 'kdeconnect.pair', body: { pair: false } });
				}
			}
		} catch (error) {
			if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
				// Normal peer disconnect or reset.
			}
		} finally {
			if (dev.connection === tls) {
				this._detachConnection(dev, true);
			}
		}
	}

	/**
	 * Serialized async packet send over TLS stream (prevents concurrent write interleaving).
	 */
	sendPacket(deviceId, packet) {
		const dev = this._devices.get(deviceId);

		if (!dev || !dev.connected || !dev.connection) {
			return Promise.resolve(false);
		}

		const tls = dev.connection;
		const cancel = dev.connCancellable;
		const payload = ENCODER.encode(serializePacket(packet));

		const task = dev.writeQueue.then(async () => {
			if (dev.connection !== tls || !dev.connected) {
				return false;
			}

			await writeAll(tls.get_output_stream(), payload, cancel);
			return true;
		}).catch(() => false);

		dev.writeQueue = task.then(() => undefined);
		return task;
	}

	async _computeVerificationKey(remoteCert, timestamp = 0, protocolVersion = PROTOCOL_VERSION) {
		if (!this._identity?.pubkeyBytes || !remoteCert) {
			return '';
		}

		const remotePub = await this._extractPubkeyDer(remoteCert.certificate_pem);

		if (!remotePub) {
			return '';
		}

		// Match KDE Connect / GSConnect byte ordering: larger DER key is hashed FIRST (descending).
		let a = this._identity.pubkeyBytes;
		let b = remotePub;

		if (a.compare(b) < 0) {
			[a, b] = [b, a];
		}

		const checksum = new GLib.Checksum(GLib.ChecksumType.SHA256);

		checksum.update(a.get_data());
		checksum.update(b.get_data());

		if (protocolVersion >= 8 && timestamp > 0) {
			checksum.update(ENCODER.encode(String(timestamp)));
		}

		return formatVerificationKey(checksum.get_string());
	}

	_clearPairTimers(dev) {
		if (dev.pairTimerId) {
			GLib.source_remove(dev.pairTimerId);
			dev.pairTimerId = 0;
		}

		dev.pairState = 'idle';
		dev.pairTimestamp = 0;
		dev.verificationKey = '';
	}

	_setPaired(dev, paired, peerCert = null) {
		this._clearPairTimers(dev);
		dev.paired = paired;
		dev.certPem = paired && peerCert ? peerCert.certificate_pem : '';

		if (!paired) {
			dev.sftpMounted = false;
			dev.sftpUri = '';
			dev.battery = -1;
			dev.charging = false;
			dev.networkType = '';
			dev.signalStrength = -1;
			dev.remoteCommands = {};
			dev.remotePlayers = {};
		}

		this._scheduleSaveStore();
		this._scheduleEmit();
		this._onPairChanged(dev, paired);
	}

	async _handlePairPacket(dev, packet) {
		if (packet.body.pair) {
			if (dev.pairState === 'outgoing') {
				this._setPaired(dev, true, dev.peerCert);
			} else if (dev.paired) {
				// Peer lost pairing state while we still have it pinned; re-confirm.
				const ts = Math.floor(Date.now() / 1000);

				this._setPaired(dev, true, dev.peerCert);
				this.sendPacket(dev.id, {
					type: 'kdeconnect.pair',
					body: { pair: true, timestamp: ts },
				});
			} else {
				this._clearPairTimers(dev);
				const ts = Number(packet.body.timestamp) || Math.floor(Date.now() / 1000);

				dev.pairState = 'incoming';
				dev.pairTimestamp = ts;
				dev.verificationKey = await this._computeVerificationKey(
					dev.peerCert,
					ts,
					dev.protocolVersion
				);
				dev.pairTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, PAIR_TIMEOUT_SEC, () => {
					dev.pairTimerId = 0;
					if (dev.pairState === 'incoming') {
						this._setPaired(dev, false);
					}
					return GLib.SOURCE_REMOVE;
				});

				this._scheduleEmit();
				this._onPairRequest(dev, dev.verificationKey);
			}
		} else {
			this._setPaired(dev, false);
		}
	}

	async pair(deviceId) {
		const dev = this._devices.get(deviceId);

		if (!dev || !dev.connected) {
			return false;
		}

		if (dev.pairState === 'incoming') {
			return this.acceptPair(deviceId);
		}

		if (dev.paired) {
			return true;
		}

		this._clearPairTimers(dev);
		const ts = Math.floor(Date.now() / 1000);

		dev.pairState = 'outgoing';
		dev.pairTimestamp = ts;
		dev.verificationKey = await this._computeVerificationKey(
			dev.peerCert,
			ts,
			dev.protocolVersion
		);
		dev.pairTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, PAIR_TIMEOUT_SEC, () => {
			dev.pairTimerId = 0;
			if (dev.pairState === 'outgoing') {
				this._clearPairTimers(dev);
				this._scheduleEmit();
			}
			return GLib.SOURCE_REMOVE;
		});

		this._scheduleEmit();
		return this.sendPacket(dev.id, {
			type: 'kdeconnect.pair',
			body: { pair: true, timestamp: ts },
		});
	}

	acceptPair(deviceId) {
		const dev = this._devices.get(deviceId);

		if (!dev || !dev.connected || dev.pairState !== 'incoming') {
			return false;
		}

		if (dev.protocolVersion >= 8 && dev.pairTimestamp > 0) {
			const skew = Math.abs(Math.floor(Date.now() / 1000) - dev.pairTimestamp);

			if (skew > ALLOWED_CLOCK_SKEW_SEC) {
				this._onError(`Cannot pair with ${dev.name}: device clocks differ by ${skew}s`);
				this.rejectPair(deviceId);
				return false;
			}
		}

		this._setPaired(dev, true, dev.peerCert);
		this.sendPacket(dev.id, { type: 'kdeconnect.pair', body: { pair: true } });
		return true;
	}

	rejectPair(deviceId) {
		const dev = this._devices.get(deviceId);

		if (!dev) {
			return false;
		}

		if (dev.connected) {
			this.sendPacket(dev.id, { type: 'kdeconnect.pair', body: { pair: false } });
		}

		this._setPaired(dev, false);
		return true;
	}

	unpair(deviceId) {
		const dev = this._devices.get(deviceId);

		if (!dev) {
			return false;
		}

		if (dev.connected) {
			this.sendPacket(dev.id, { type: 'kdeconnect.pair', body: { pair: false } });
		}

		this._setPaired(dev, false);
		return true;
	}

	async _zipDirectory(dirPath, cancellable) {
		const zipBin = GLib.find_program_in_path('zip');

		if (!zipBin) {
			throw new Error('zip is required to send folders');
		}

		const parent = GLib.path_get_dirname(dirPath);
		const base = GLib.path_get_basename(dirPath);
		const tmpDir = GLib.dir_make_tmp('meniscus-link-XXXXXX');
		const outZip = GLib.build_filenamev([tmpDir, `${sanitizeFilename(base)}.zip`]);

		const launcher = new Gio.SubprocessLauncher({
			flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_PIPE,
		});

		launcher.set_cwd(parent);
		const launched = launcher.spawnv([zipBin, '-rq', outZip, base]);

		await subprocessWaitCheck(launched, cancellable);

		return { tmpDir, zipPath: outZip, filename: `${sanitizeFilename(base)}.zip` };
	}

	_cleanupTmpDir(tmpDir) {
		try {
			const dir = Gio.File.new_for_path(tmpDir);
			const iter = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
			let info;

			while ((info = iter.next_file(null))) {
				iter.get_child(info).delete(null);
			}

			iter.close(null);
			dir.delete(null);
		} catch {}
	}

	/**
	 * Streams one or more local files (or folders, auto-zipped) to a paired connected device.
	 */
	async sendFiles(deviceId, pathsOrUris) {
		const dev = this._devices.get(deviceId);

		if (!dev || !dev.connected || !dev.paired) {
			throw new Error('Device is not connected and paired');
		}

		const resolved = [];

		for (const raw of pathsOrUris) {
			const path = normalizeLocalPath(raw);

			if (!path || !GLib.file_test(path, GLib.FileTest.EXISTS)) {
				continue;
			}

			resolved.push(path);
		}

		if (resolved.length === 0) {
			return false;
		}

		const numberOfFiles = resolved.length;
		let sentCount = 0;

		for (const itemPath of resolved) {
			let uploadPath = itemPath;
			let filename = sanitizeFilename(GLib.path_get_basename(itemPath));
			let tmpDir = null;
			const cancellable = new Gio.Cancellable();
			const transferId = `${deviceId}:${Date.now()}:${sentCount}`;

			this._activeTransfers.set(transferId, { cancellable });

			try {
				if (GLib.file_test(itemPath, GLib.FileTest.IS_DIR)) {
					const zipped = await this._zipDirectory(itemPath, cancellable);

					tmpDir = zipped.tmpDir;
					uploadPath = zipped.zipPath;
					filename = zipped.filename;
				}

				const file = Gio.File.new_for_path(uploadPath);
				const info = await fileQueryInfo(file, Gio.FILE_ATTRIBUTE_STANDARD_SIZE, cancellable);
				const totalBytes = info.get_size();

				await this._uploadFileStream(dev, file, filename, totalBytes, numberOfFiles, transferId, cancellable);
				sentCount++;
			} finally {
				this._activeTransfers.delete(transferId);

				if (tmpDir) {
					this._cleanupTmpDir(tmpDir);
				}
			}
		}

		return sentCount > 0;
	}

	async _uploadFileStream(dev, file, filename, totalBytes, numberOfFiles, transferId, cancellable) {
		const listener = new Gio.SocketListener();
		const port = bindFirstFreePort(listener, this._transferPortMin, this._transferPortMax);
		let tls = null;
		let inStream = null;

		try {
			const acceptPromise = listenerAccept(listener, cancellable);

			await this.sendPacket(dev.id, {
				type: 'kdeconnect.share.request',
				body: {
					filename,
					numberOfFiles,
					totalPayloadSize: totalBytes,
				},
				payloadSize: totalBytes,
				payloadTransferInfo: { port },
			});

			const [rawConn] = await acceptPromise;

			tls = await this._wrapTlsServer(rawConn, cancellable);
			const peerCert = tls.get_peer_certificate?.() ?? null;

			if (!this._verifyPinnedCert(dev, peerCert)) {
				throw new Error('Transfer peer certificate mismatch');
			}

			inStream = await fileRead(file, cancellable);
			const outStream = tls.get_output_stream();
			let sent = 0;
			let lastEmit = 0;

			this._onTransferProgress({
				id: transferId,
				deviceId: dev.id,
				deviceName: dev.name,
				direction: 'send',
				filename,
				transferred: 0,
				total: totalBytes,
				progress: 0,
				done: false,
			});

			while (true) {
				const chunk = await readBytes(inStream, TRANSFER_CHUNK_BYTES, cancellable);

				if (!chunk || chunk.get_size() === 0) {
					break;
				}

				await writeAll(outStream, chunk, cancellable);
				sent += chunk.get_size();

				const now = GLib.get_monotonic_time() / 1000;

				if (now - lastEmit >= 120 || sent >= totalBytes) {
					lastEmit = now;
					this._onTransferProgress({
						id: transferId,
						deviceId: dev.id,
						deviceName: dev.name,
						direction: 'send',
						filename,
						transferred: sent,
						total: totalBytes,
						progress: totalBytes > 0 ? Math.min(1, sent / totalBytes) : 1,
						done: false,
					});
				}
			}

			this._onTransferProgress({
				id: transferId,
				deviceId: dev.id,
				deviceName: dev.name,
				direction: 'send',
				filename,
				transferred: sent,
				total: totalBytes,
				progress: 1,
				done: true,
			});
		} finally {
			await closeStream(inStream);
			await closeStream(tls);
			try {
				listener.close();
			} catch {}
		}
	}

	/**
	 * Streams an incoming file payload from a paired device over TLS into `destFile`.
	 */
	async receivePayload(dev, packet, destFile) {
		if (!packetHasPayload(packet)) {
			throw new Error('Packet has no valid payload transfer descriptor');
		}

		const transferId = `recv:${dev.id}:${Date.now()}`;
		const cancellable = new Gio.Cancellable();
		const totalBytes = packet.payloadSize;
		const filename = sanitizeFilename(packet.body.filename);
		let tls = null;
		let outStream = null;

		this._activeTransfers.set(transferId, { cancellable });

		try {
			const addr = Gio.InetSocketAddress.new_from_string(dev.host, packet.payloadTransferInfo.port);
			const client = new Gio.SocketClient({ enable_proxy: false, timeout: 15 });
			const rawConn = await socketConnect(client, addr, cancellable);

			tls = await this._wrapTlsClient(rawConn, cancellable);
			const peerCert = tls.get_peer_certificate?.() ?? null;

			if (!this._verifyPinnedCert(dev, peerCert)) {
				throw new Error('Incoming transfer peer certificate mismatch');
			}

			outStream = await fileReplace(destFile, Gio.FileCreateFlags.NONE, cancellable);

			const inStream = tls.get_input_stream();
			let received = 0;
			let lastEmit = 0;

			this._onTransferProgress({
				id: transferId,
				deviceId: dev.id,
				deviceName: dev.name,
				direction: 'receive',
				filename,
				transferred: 0,
				total: totalBytes,
				progress: 0,
				done: false,
			});

			while (true) {
				const chunk = await readBytes(inStream, TRANSFER_CHUNK_BYTES, cancellable);

				if (!chunk || chunk.get_size() === 0) {
					break;
				}

				await writeAll(outStream, chunk, cancellable);
				received += chunk.get_size();

				const now = GLib.get_monotonic_time() / 1000;

				if (now - lastEmit >= 120 || received >= totalBytes) {
					lastEmit = now;
					this._onTransferProgress({
						id: transferId,
						deviceId: dev.id,
						deviceName: dev.name,
						direction: 'receive',
						filename,
						transferred: received,
						total: totalBytes,
						progress: totalBytes > 0 ? Math.min(1, received / totalBytes) : 1,
						done: false,
					});
				}
			}

			await closeStream(outStream);
			outStream = null;

			this._onTransferProgress({
				id: transferId,
				deviceId: dev.id,
				deviceName: dev.name,
				direction: 'receive',
				filename,
				path: destFile.get_path(),
				transferred: received,
				total: totalBytes,
				progress: 1,
				done: true,
			});

			return destFile.get_path();
		} catch (error) {
			try {
				destFile.delete(null);
			} catch {}
			this._onTransferProgress({
				id: transferId,
				deviceId: dev.id,
				deviceName: dev.name,
				direction: 'receive',
				filename,
				error: error.message,
				done: true,
			});
			throw error;
		} finally {
			this._activeTransfers.delete(transferId);
			await closeStream(outStream);
			await closeStream(tls);
		}
	}

	async rejectTransfer(dev, packet) {
		if (!packetHasPayload(packet) || !dev?.host) {
			return;
		}

		try {
			const addr = Gio.InetSocketAddress.new_from_string(dev.host, packet.payloadTransferInfo.port);
			const client = new Gio.SocketClient({ enable_proxy: false, timeout: 5 });
			const rawConn = await socketConnect(client, addr, null);
			const tls = await this._wrapTlsClient(rawConn, null);

			await closeStream(tls);
		} catch {}
	}
}
