// Pure KDE Connect v7/v8 protocol helpers for Meniscus Link.
// Zero GI imports so Node unit tests can import this module directly.

export const PROTOCOL_VERSION = 8;
export const PROTOCOL_PORT_DEFAULT = 1716;
export const PROTOCOL_PORT_MIN = 1716;
export const PROTOCOL_PORT_MAX = 1764;
export const TRANSFER_MIN = 1739;
export const TRANSFER_MAX = 1764;
export const ALLOWED_CLOCK_SKEW_SEC = 1800;
export const PAIR_TIMEOUT_SEC = 30;
export const MAX_COMMANDS = 32;
export const MAX_PACKET_BYTES = 2 * 1024 * 1024;
export const TRANSFER_CHUNK_BYTES = 64 * 1024;

export const INCOMING_CAPABILITIES = Object.freeze([
	'kdeconnect.battery',
	'kdeconnect.battery.request',
	'kdeconnect.clipboard',
	'kdeconnect.clipboard.connect',
	'kdeconnect.connectivity_report',
	'kdeconnect.findmyphone.request',
	'kdeconnect.mousepad.echo',
	'kdeconnect.mousepad.keyboardstate',
	'kdeconnect.mousepad.request',
	'kdeconnect.mpris',
	'kdeconnect.mpris.request',
	'kdeconnect.notification',
	'kdeconnect.notification.request',
	'kdeconnect.ping',
	'kdeconnect.presenter',
	'kdeconnect.runcommand',
	'kdeconnect.runcommand.request',
	'kdeconnect.sftp',
	'kdeconnect.share.request',
	'kdeconnect.systemvolume.request',
	'kdeconnect.telephony',
]);

export const OUTGOING_CAPABILITIES = Object.freeze([
	'kdeconnect.battery',
	'kdeconnect.battery.request',
	'kdeconnect.clipboard',
	'kdeconnect.clipboard.connect',
	'kdeconnect.connectivity_report.request',
	'kdeconnect.findmyphone.request',
	'kdeconnect.mousepad.echo',
	'kdeconnect.mousepad.keyboardstate',
	'kdeconnect.mousepad.request',
	'kdeconnect.mpris',
	'kdeconnect.mpris.request',
	'kdeconnect.notification',
	'kdeconnect.notification.action',
	'kdeconnect.notification.reply',
	'kdeconnect.notification.request',
	'kdeconnect.ping',
	'kdeconnect.runcommand',
	'kdeconnect.runcommand.request',
	'kdeconnect.sftp.request',
	'kdeconnect.share.request',
	'kdeconnect.systemvolume',
	'kdeconnect.telephony.request',
	'kdeconnect.telephony.request_mute',
]);

// Matches KDE Connect's specialKey IDs (1..32) to numeric X11/Clutter keysyms.
export const SPECIAL_KEY_TO_KEYVAL = Object.freeze({
	1: 0xff08, // BackSpace
	2: 0xff09, // Tab
	3: 0x000a, // Linefeed
	4: 0xff51, // Left
	5: 0xff52, // Up
	6: 0xff53, // Right
	7: 0xff54, // Down
	8: 0xff55, // Page_Up
	9: 0xff56, // Page_Down
	10: 0xff50, // Home
	11: 0xff57, // End
	12: 0xff0d, // Return
	13: 0xffff, // Delete
	14: 0xff1b, // Escape
	15: 0xff15, // Sys_Req
	16: 0xff14, // Scroll_Lock
	17: 0,
	18: 0,
	19: 0,
	20: 0,
	21: 0xffbe, // F1
	22: 0xffbf, // F2
	23: 0xffc0, // F3
	24: 0xffc1, // F4
	25: 0xffc2, // F5
	26: 0xffc3, // F6
	27: 0xffc4, // F7
	28: 0xffc5, // F8
	29: 0xffc6, // F9
	30: 0xffc7, // F10
	31: 0xffc8, // F11
	32: 0xffc9, // F12
});

const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{16,64}$/;
// Forbidden KDE Connect device name characters + ASCII control chars.
const FORBIDDEN_NAME_RE = /["';:!$&*<>?[\](){}|\\/\u0000-\u001f\u007f]/g;
const SINGLE_URL_RE = /^https?:\/\/[^\s<>"'`]+$/i;

/** @param {unknown} id */
export function validateDeviceId(id) {
	return typeof id === 'string' && DEVICE_ID_RE.test(id);
}

/**
 * Sanitizes a device display name according to KDE Connect protocol rules.
 * @param {unknown} name
 * @returns {string}
 */
export function sanitizeDeviceName(name) {
	if (typeof name !== 'string') {
		return 'Phone';
	}

	const cleaned = name
		.replace(FORBIDDEN_NAME_RE, '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 32)
		.trim();

	return cleaned.length > 0 ? cleaned : 'Phone';
}

/**
 * Serializes a KDE Connect packet to a single newline-terminated JSON line.
 * @param {{ id?: number, type: string, body?: object, payloadSize?: number, payloadTransferInfo?: object }} packet
 * @returns {string}
 */
export function serializePacket(packet) {
	if (!packet || typeof packet.type !== 'string' || packet.type.length === 0) {
		throw new TypeError('Packet must include a non-empty type string');
	}

	const out = {
		id: Number.isFinite(packet.id) && packet.id > 0 ? Math.floor(packet.id) : Date.now(),
		type: packet.type,
		body: packet.body && typeof packet.body === 'object' ? packet.body : {},
	};

	if (packet.payloadSize !== undefined) {
		out.payloadSize = packet.payloadSize;
	}

	if (packet.payloadTransferInfo !== undefined) {
		out.payloadTransferInfo = packet.payloadTransferInfo;
	}

	return `${JSON.stringify(out)}\n`;
}

/**
 * Parses a single JSON-line KDE Connect packet. Returns null for empty or invalid input.
 * @param {unknown} line
 * @returns {?object}
 */
export function parsePacket(line) {
	if (typeof line !== 'string') {
		return null;
	}

	const trimmed = line.trim();

	if (!trimmed || trimmed.length > MAX_PACKET_BYTES) {
		return null;
	}

	try {
		const obj = JSON.parse(trimmed);

		if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
			return null;
		}

		if (typeof obj.type !== 'string' || obj.type.length === 0) {
			return null;
		}

		if (obj.body !== undefined && (typeof obj.body !== 'object' || obj.body === null || Array.isArray(obj.body))) {
			obj.body = {};
		} else if (obj.body === undefined) {
			obj.body = {};
		}

		return obj;
	} catch {
		return null;
	}
}

/**
 * Safely checks whether a parsed packet carries a payload descriptor.
 * @param {?object} packet
 */
export function packetHasPayload(packet) {
	return Boolean(
		packet
		&& typeof packet.payloadSize === 'number'
		&& packet.payloadSize >= 0
		&& packet.payloadTransferInfo
		&& typeof packet.payloadTransferInfo === 'object'
		&& typeof packet.payloadTransferInfo.port === 'number'
		&& packet.payloadTransferInfo.port > 0
		&& packet.payloadTransferInfo.port <= 65535
	);
}

/**
 * Collapses a remote-supplied filename to a safe basename preventing path traversal.
 * @param {unknown} name
 * @returns {string}
 */
export function sanitizeFilename(name) {
	if (typeof name !== 'string') {
		return 'unnamed-file';
	}

	const stripped = name.replace(/\0/g, '').replace(/\\/g, '/').trim();
	const parts = stripped.split('/').filter(Boolean);
	let base = parts.length > 0 ? parts[parts.length - 1].trim() : '';

	if (!base || base === '.' || base === '..') {
		return 'unnamed-file';
	}

	// Avoid excessively long filenames on ext4/btrfs (255 byte limit).
	if (base.length > 200) {
		const dot = base.lastIndexOf('.');

		if (dot > 0 && base.length - dot <= 16) {
			base = `${base.slice(0, 200 - (base.length - dot))}${base.slice(dot)}`;
		} else {
			base = base.slice(0, 200);
		}
	}

	return base;
}

/**
 * Picks a non-colliding file path inside `dir`, inserting ` (1)`, ` (2)` before extension.
 * @param {string} dir
 * @param {string} filename
 * @param {(path: string) => boolean} existsFn
 * @returns {string}
 */
export function uniqueFilePath(dir, filename, existsFn) {
	const cleanDir = (dir || '').replace(/\/+$/, '') || '.';
	const safeName = sanitizeFilename(filename);
	const dot = safeName.lastIndexOf('.');
	const hasExt = dot > 0 && dot < safeName.length - 1;
	const stem = hasExt ? safeName.slice(0, dot) : safeName;
	const ext = hasExt ? safeName.slice(dot) : '';

	let candidate = `${cleanDir}/${safeName}`;
	let count = 1;

	while (existsFn(candidate) && count < 10000) {
		candidate = `${cleanDir}/${stem} (${count})${ext}`;
		count++;
	}

	return candidate;
}

/**
 * Checks whether a string looks like a valid IPv4 dotted-quad literal.
 * @param {string} str
 */
function isIpv4(str) {
	const parts = str.split('.');

	if (parts.length !== 4) {
		return false;
	}

	return parts.every(p => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

/**
 * Parses IPv4, IPv4:port, [IPv6]:port, bare IPv6, and optional `%zone` suffix.
 * @param {unknown} address
 * @param {number} [defaultPort=1716]
 * @returns {?{ host: string, port: number, zone: string, isIpv6: boolean }}
 */
export function parseAddress(address, defaultPort = PROTOCOL_PORT_DEFAULT) {
	if (typeof address !== 'string') {
		return null;
	}

	let raw = address.trim();

	if (!raw) {
		return null;
	}

	// Strip optional lan:// prefix.
	raw = raw.replace(/^lan:\/\//i, '');

	let host = raw;
	let portStr = '';
	let zone = '';
	let isIpv6 = false;

	const bracketMatch = raw.match(/^\[([^\]]+)\](?::(\d+))?$/);

	if (bracketMatch) {
		host = bracketMatch[1];
		portStr = bracketMatch[2] ?? '';
		isIpv6 = true;
	} else {
		const firstColon = raw.indexOf(':');
		const lastColon = raw.lastIndexOf(':');

		if (firstColon !== -1 && firstColon !== lastColon) {
			// Multiple colons: bare IPv6 literal (no unambiguous port without brackets).
			host = raw;
			isIpv6 = true;
		} else if (firstColon !== -1) {
			host = raw.slice(0, firstColon);
			portStr = raw.slice(firstColon + 1);
		}
	}

	if (!host) {
		return null;
	}

	const zoneIdx = host.indexOf('%');

	if (zoneIdx !== -1) {
		zone = host.slice(zoneIdx + 1);
		host = host.slice(0, zoneIdx);
	}

	if (!host) {
		return null;
	}

	if (!isIpv6 && !isIpv4(host)) {
		// Reject clearly invalid hostnames (spaces, slashes, etc.).
		if (!/^[a-zA-Z0-9._-]+$/.test(host)) {
			return null;
		}
	} else if (isIpv6) {
		if (!/^[0-9a-fA-F:.]+$/.test(host) || !host.includes(':')) {
			return null;
		}
	}

	let port = defaultPort;

	if (portStr !== '') {
		if (!/^\d{1,5}$/.test(portStr)) {
			return null;
		}

		port = Number(portStr);

		if (port < 1 || port > 65535) {
			return null;
		}
	}

	return { host, port, zone, isIpv6 };
}

/**
 * Formats the first 8 uppercase hex chars of a SHA-256 verification digest
 * (matches KDE Connect Android pairing dialog).
 * @param {unknown} sha256Hex
 * @returns {string}
 */
export function formatVerificationKey(sha256Hex) {
	if (typeof sha256Hex !== 'string') {
		return '';
	}

	const clean = sha256Hex.replace(/[^0-9a-fA-F]/g, '');

	return clean.slice(0, 8).toUpperCase();
}

/**
 * @param {number} level 0..100 or -1 when unknown
 * @param {boolean} charging
 */
export function batteryIconName(level, charging) {
	if (!Number.isFinite(level) || level < 0) {
		return 'battery-missing-symbolic';
	}

	if (level >= 100) {
		return charging ? 'battery-full-charged-symbolic' : 'battery-full-symbolic';
	}

	let base = 'battery-full';

	if (level < 3) {
		base = 'battery-empty';
	} else if (level < 10) {
		base = 'battery-caution';
	} else if (level < 30) {
		base = 'battery-low';
	} else if (level < 60) {
		base = 'battery-good';
	}

	return charging ? `${base}-charging-symbolic` : `${base}-symbolic`;
}

/**
 * @param {number} strength -1..4
 */
export function signalIconName(strength) {
	if (!Number.isFinite(strength) || strength < 0) {
		return 'network-cellular-offline-symbolic';
	}

	if (strength === 0) {
		return 'network-cellular-signal-none-symbolic';
	}

	if (strength === 1) {
		return 'network-cellular-signal-weak-symbolic';
	}

	if (strength === 2) {
		return 'network-cellular-signal-ok-symbolic';
	}

	if (strength === 3) {
		return 'network-cellular-signal-good-symbolic';
	}

	return 'network-cellular-signal-excellent-symbolic';
}

/** @param {unknown} type */
export function networkTypeLabel(type) {
	if (typeof type !== 'string') {
		return '';
	}

	const upper = type.trim().toUpperCase();

	if (upper === 'LTE') {
		return '4G';
	}

	if (upper === 'UMTS' || upper === 'HSPA' || upper === 'CDMA2000') {
		return '3G';
	}

	if (upper === 'GSM' || upper === 'GPRS' || upper === 'EDGE' || upper === 'CDMA' || upper === 'IDEN') {
		return '2G';
	}

	if (upper === '5G' || upper === 'NR') {
		return '5G';
	}

	return upper.slice(0, 8);
}

/** @param {unknown} type */
export function deviceIconName(type) {
	switch (type) {
	case 'phone':
		return 'smartphone-symbolic';
	case 'tablet':
		return 'tablet-symbolic';
	case 'laptop':
		return 'laptop-symbolic';
	case 'tv':
		return 'tv-symbolic';
	default:
		return 'computer-symbolic';
	}
}

/**
 * Parses and validates a custom commands JSON map `{ [uuid]: { name, command } }`.
 * Caps entries at MAX_COMMANDS.
 * @param {unknown} raw
 * @returns {Record<string, { name: string, command: string }>}
 */
export function parseCommandsJson(raw) {
	let parsed = raw;

	if (typeof raw === 'string') {
		if (!raw.trim()) {
			return {};
		}

		try {
			parsed = JSON.parse(raw);
		} catch {
			return {};
		}
	}

	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return {};
	}

	const result = {};
	let count = 0;

	for (const [key, entry] of Object.entries(parsed)) {
		if (count >= MAX_COMMANDS) {
			break;
		}

		if (!key || typeof key !== 'string' || !entry || typeof entry !== 'object') {
			continue;
		}

		const name = typeof entry.name === 'string' ? entry.name.trim().slice(0, 64) : '';
		const command = typeof entry.command === 'string' ? entry.command.trim() : '';

		if (!name || !command) {
			continue;
		}

		result[key] = { name, command };
		count++;
	}

	return result;
}

/**
 * Serializes a validated custom commands map to JSON string.
 * @param {Record<string, { name: string, command: string }>} map
 * @returns {string}
 */
export function serializeCommandsJson(map) {
	return JSON.stringify(parseCommandsJson(map));
}

/**
 * Parses persisted trusted/known devices JSON store.
 * @param {unknown} raw
 * @returns {Record<string, { id: string, name: string, type: string, certPem: string, paired: boolean, lastHost: string, lastPort: number, lastSeen: number }>}
 */
export function parseTrustedStore(raw) {
	let parsed = raw;

	if (typeof raw === 'string') {
		if (!raw.trim()) {
			return {};
		}

		try {
			parsed = JSON.parse(raw);
		} catch {
			return {};
		}
	}

	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return {};
	}

	const result = {};

	for (const [id, entry] of Object.entries(parsed)) {
		if (!validateDeviceId(id) || !entry || typeof entry !== 'object') {
			continue;
		}

		const certPem = typeof entry.certPem === 'string' ? entry.certPem : '';
		const paired = Boolean(entry.paired && certPem.includes('BEGIN CERTIFICATE'));
		const lastPort = Number.isInteger(entry.lastPort) && entry.lastPort > 0 && entry.lastPort <= 65535
			? entry.lastPort
			: PROTOCOL_PORT_DEFAULT;

		result[id] = {
			id,
			name: sanitizeDeviceName(entry.name),
			type: typeof entry.type === 'string' && entry.type ? entry.type : 'phone',
			certPem: paired ? certPem : '',
			paired,
			lastHost: typeof entry.lastHost === 'string' ? entry.lastHost : '',
			lastPort,
			lastSeen: Number.isFinite(entry.lastSeen) ? Math.floor(entry.lastSeen) : 0,
		};
	}

	return result;
}

/**
 * Serializes the trusted device store to pretty JSON.
 * @param {Record<string, object>} devicesObj
 * @returns {string}
 */
export function serializeTrustedStore(devicesObj) {
	return JSON.stringify(parseTrustedStore(devicesObj), null, 2);
}

/**
 * Returns the trimmed URL if `text` contains solely a single http(s) URL, else null.
 * @param {unknown} text
 * @returns {?string}
 */
export function findSingleUrl(text) {
	if (typeof text !== 'string') {
		return null;
	}

	const trimmed = text.trim();

	if (!trimmed || trimmed.includes('\n') || trimmed.includes('\r')) {
		return null;
	}

	return SINGLE_URL_RE.test(trimmed) ? trimmed : null;
}

/**
 * Normalizes a local filesystem path or file:// URI into a plain path string.
 * @param {unknown} value
 * @returns {?string}
 */
export function normalizeLocalPath(value) {
	if (typeof value !== 'string') {
		return null;
	}

	const trimmed = value.trim();

	if (!trimmed) {
		return null;
	}

	if (trimmed.startsWith('file://')) {
		try {
			const url = new URL(trimmed);

			if (url.protocol !== 'file:') {
				return null;
			}

			return decodeURIComponent(url.pathname);
		} catch {
			return null;
		}
	}

	return trimmed.startsWith('/') ? trimmed : null;
}

/**
 * Formats byte count into a short human-readable string (e.g., "4.2 MB").
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
	if (!Number.isFinite(bytes) || bytes <= 0) {
		return '0 B';
	}

	const units = ['B', 'KB', 'MB', 'GB', 'TB'];
	let idx = 0;
	let value = bytes;

	while (value >= 1024 && idx < units.length - 1) {
		value /= 1024;
		idx++;
	}

	return idx === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${units[idx]}`;
}

/**
 * Allows automatic launching only for safe web URLs (http/https) without control or whitespace characters.
 * @param {unknown} raw
 * @returns {boolean}
 */
export function isSafeAutoOpenUrl(raw) {
	if (typeof raw !== 'string') {
		return false;
	}

	const trimmed = raw.trim();

	if (!trimmed || /[\s\u0000-\u001f\u007f]/.test(trimmed)) {
		return false;
	}

	if (!/^https?:\/\//i.test(trimmed)) {
		return false;
	}

	try {
		const url = new URL(trimmed);

		return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname);
	} catch {
		return false;
	}
}

/**
 * Validates a peer TLS certificate against a paired device's pinned PEM certificate.
 * Rejects missing certificates when paired with a pinned PEM.
 * @param {?{ paired?: boolean, certPem?: string }} dev
 * @param {unknown} peerCert
 * @param {(pinnedPem: string, cert: unknown) => boolean} compareFn
 * @returns {boolean}
 */
export function isPinnedCertValid(dev, peerCert, compareFn) {
	if (!dev || !dev.paired || !dev.certPem) {
		return true;
	}

	if (!peerCert) {
		return false;
	}

	try {
		return Boolean(compareFn(dev.certPem, peerCert));
	} catch {
		return false;
	}
}

/**
 * Returns deduplicated ports in known_hosts matching `[host]:port` within [minPort, maxPort]
 * (or matching `preferredPort`).
 * @param {unknown} knownHostsText
 * @param {string} host
 * @param {number} [minPort=1739]
 * @param {number} [maxPort=1764]
 * @param {number} [preferredPort=0]
 * @returns {number[]}
 */
export function extractMatchingKnownHostPorts(knownHostsText, host, minPort = 1739, maxPort = 1764, preferredPort = 0) {
	if (typeof knownHostsText !== 'string' || !knownHostsText || !host) {
		return [];
	}

	const prefix = `[${host}]:`;
	const ports = new Set();

	for (const rawLine of knownHostsText.split(/\r?\n/)) {
		const line = rawLine.trim();

		if (!line || line.startsWith('#') || line.startsWith('@')) {
			continue;
		}

		const firstField = line.split(/\s+/, 1)[0];

		if (!firstField) {
			continue;
		}

		for (const token of firstField.split(',')) {
			if (!token.startsWith(prefix)) {
				continue;
			}

			const portStr = token.slice(prefix.length);

			if (!/^\d+$/.test(portStr)) {
				continue;
			}

			const port = Number(portStr);

			if ((port >= minPort && port <= maxPort) || (preferredPort > 0 && port === preferredPort)) {
				ports.add(port);
			}
		}
	}

	return [...ports];
}
