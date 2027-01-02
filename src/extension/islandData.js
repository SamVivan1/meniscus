// Pure state, deduplication, queue, and formatting helpers for Dynamic Island.
// Free of any gi:// imports so Node can unit-test it directly.

export const COMPACT_DURATION_MS = 3800;
export const DISCONNECT_DURATION_MS = 2000;
export const SHORT_DURATION_MS = 3000;
export const OSD_DURATION_MS = 1400;
export const FACE_ID_SCAN_TIMEOUT_MS = 8000;
export const FACE_ID_MATCHED_DURATION_MS = 1100;
export const FACE_ID_FAILED_DURATION_MS = 1800;
export const NOTIFICATION_DURATION_MS = 4500;
export const DEDUP_WINDOW_MS = 2500;
export const BT_AUDIO_SUPPRESS_MS = 4000;
export const SLEEP_GRACE_MS = 3000;
export const MAX_QUEUE = 4;
export const MAX_LIVE_ACTIVITIES = 4;
export const MAX_SHELF_ITEMS = 8;
export const MAX_TEXT_CHARS = 8192;

const LIVE_PRIORITY = {
	'live-screencast': 3,
	'live-timer': 2,
	'live-progress': 1,
};

const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp|gif|svg|avif|bmp|heic|tiff?)$/i;

const MAC_PATTERN = /([0-9A-Fa-f]{2})[:_-]([0-9A-Fa-f]{2})[:_-]([0-9A-Fa-f]{2})[:_-]([0-9A-Fa-f]{2})[:_-]([0-9A-Fa-f]{2})[:_-]([0-9A-Fa-f]{2})/;

const BLUETOOTH_ICONS = {
	'audio-headset': 'audio-headset-symbolic',
	'audio-headphones': 'audio-headphones-symbolic',
	'audio-speakers': 'audio-speakers-symbolic',
	'audio-card': 'audio-headphones-symbolic',
	'input-mouse': 'input-mouse-symbolic',
	'input-keyboard': 'input-keyboard-symbolic',
	'input-gaming': 'input-gaming-symbolic',
	'input-tablet': 'input-tablet-symbolic',
	'phone': 'phone-symbolic',
	'computer': 'computer-symbolic',
	'camera-photo': 'camera-photo-symbolic',
	'multimedia-player': 'multimedia-player-symbolic',
};

// Matches UPowerGlib.DeviceKind enum values.
const UPOWER_ICONS = {
	5: 'input-mouse-symbolic',
	6: 'input-keyboard-symbolic',
	8: 'phone-symbolic',
	10: 'input-tablet-symbolic',
	12: 'input-gaming-symbolic',
	13: 'input-tablet-symbolic',
	14: 'input-touchpad-symbolic',
	17: 'audio-headset-symbolic',
	18: 'audio-speakers-symbolic',
	19: 'audio-headphones-symbolic',
	21: 'audio-headphones-symbolic',
	26: 'bluetooth-active-symbolic',
	28: 'bluetooth-active-symbolic',
};

/** Extracts and normalizes any MAC address into uppercase AA:BB:CC:DD:EE:FF form. */
export function normalizeMac(text) {
	if (typeof text !== 'string' || !text) {
		return null;
	}

	const match = text.match(MAC_PATTERN);

	if (!match) {
		return null;
	}

	return match.slice(1).map(part => part.toUpperCase()).join(':');
}

/** Normalizes a device name for fuzzy deduplication across BlueZ and UPower. */
export function normalizeName(name) {
	if (typeof name !== 'string') {
		return '';
	}

	return name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

/** Maps a battery percentage to a visual tone class. */
export function batteryTone(percentage) {
	if (!Number.isFinite(percentage)) {
		return null;
	}

	const pct = Math.max(0, Math.min(100, percentage));

	if (pct < 20) {
		return 'hot';
	}

	if (pct < 40) {
		return 'warm';
	}

	return 'good';
}

/** Maps a BlueZ Device1.Icon value to a GNOME symbolic icon name. */
export function bluetoothIcon(bluezIcon) {
	if (typeof bluezIcon !== 'string' || !bluezIcon) {
		return 'bluetooth-active-symbolic';
	}

	const clean = bluezIcon.replace(/-symbolic$/, '');

	return BLUETOOTH_ICONS[clean] ?? 'bluetooth-active-symbolic';
}

/** Maps a UPower DeviceKind value to a GNOME symbolic icon name. */
export function upowerIcon(deviceType, online = true, percentage = null) {
	if (deviceType === 1) {
		if (!online) {
			return 'battery-good-symbolic';
		}

		if (Number.isFinite(percentage) && percentage >= 100) {
			return 'battery-full-charged-symbolic';
		}

		return 'ac-adapter-symbolic';
	}

	return UPOWER_ICONS[deviceType] ?? 'battery-good-symbolic';
}

/** Maps an audio sink or port description to a GNOME symbolic icon name. */
export function audioIcon(iconName = '', portName = '', description = '') {
	const haystack = `${iconName} ${portName} ${description}`.toLowerCase();

	if (haystack.includes('headset') || haystack.includes('handsfree')) {
		return 'audio-headset-symbolic';
	}

	if (haystack.includes('headphone')) {
		return 'audio-headphones-symbolic';
	}

	if (haystack.includes('hdmi') || haystack.includes('displayport') || haystack.includes('monitor')) {
		return 'video-display-symbolic';
	}

	if (haystack.includes('usb') || haystack.includes('dac') || haystack.includes('audio-card')) {
		return 'audio-card-symbolic';
	}

	return 'audio-speakers-symbolic';
}

/** Returns true when a mixer stream belongs to Bluetooth audio (handled by BlueZ watcher). */
export function isBluetoothAudioStream(name = '', iconName = '', description = '') {
	const haystack = `${name} ${iconName} ${description}`.toLowerCase();

	return haystack.includes('bluez') || haystack.includes('bluetooth');
}

/** Formats non-negative seconds as M:SS or H:MM:SS. */
export function formatDuration(seconds) {
	const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
	const hrs = Math.floor(safe / 3600);
	const mins = Math.floor((safe % 3600) / 60);
	const secs = safe % 60;
	const pad = n => String(n).padStart(2, '0');

	return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

/** Parses RFC 2483 text/uri-list payloads into a clean array of URI strings. */
export function parseUriList(raw) {
	if (typeof raw !== 'string' || !raw) {
		return [];
	}

	const uris = [];

	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();

		if (!trimmed || trimmed.startsWith('#')) {
			continue;
		}

		if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
			uris.push(trimmed);
		}
	}

	return uris;
}

/** Classifies a GNOME OSD icon/label pair into a stable Dynamic Island key and display copy. */
export function osdCategory(iconName = '', label = '') {
	const icon = String(iconName || '');
	const lower = `${icon} ${label || ''}`.toLowerCase();

	if (lower.includes('microphone') || lower.includes('audio-input')) {
		return {
			key: 'osd:mic',
			title: label || 'Microphone',
			subtitle: 'Audio Input',
			iconName: icon || 'audio-input-microphone-symbolic',
		};
	}

	if (lower.includes('volume') || lower.includes('speaker') || lower.includes('audio') || lower.includes('mute')) {
		return {
			key: 'osd:volume',
			title: label || (lower.includes('muted') ? 'Muted' : 'Volume'),
			subtitle: 'Audio Output',
			iconName: icon || 'audio-volume-high-symbolic',
		};
	}

	if (lower.includes('keyboard-brightness') || (lower.includes('keyboard') && lower.includes('backlight'))) {
		return {
			key: 'osd:kbd',
			title: label || 'Keyboard Light',
			subtitle: 'Backlight',
			iconName: icon || 'keyboard-brightness-symbolic',
		};
	}

	if (lower.includes('brightness') || lower.includes('display')) {
		return {
			key: 'osd:brightness',
			title: label || 'Brightness',
			subtitle: 'Display',
			iconName: icon || 'display-brightness-symbolic',
		};
	}

	return {
		key: 'osd:system',
		title: label || 'System',
		subtitle: 'Status',
		iconName: icon || 'preferences-system-symbolic',
	};
}

/** Maps an ir-hello daemon StateChanged event into a Dynamic Island alert payload. */
export function faceIdEvent(state, { user = '', detail = '', similarity = 0, elapsedMs = 0 } = {}) {
	if (state === 'scanning') {
		return {
			key: 'face-id',
			category: 'face-id',
			faceIdState: 'scanning',
			state: 'connected',
			title: 'Face ID',
			subtitle: user ? `Verifying ${user}` : 'Looking for face…',
			iconName: 'face-smile-symbolic',
			badgeText: '',
			tone: null,
			durationMs: FACE_ID_SCAN_TIMEOUT_MS,
			actions: [],
			bypassGrace: true,
		};
	}

	if (state === 'matched') {
		const badgeText = Number.isFinite(elapsedMs) && elapsedMs > 0 && elapsedMs < 10000
			? `${Math.round(elapsedMs)}ms`
			: '';

		return {
			key: 'face-id',
			category: 'face-id',
			faceIdState: 'matched',
			state: 'connected',
			title: 'Unlocked',
			subtitle: user ? `Face ID · ${user}` : 'Face ID · Verified',
			iconName: 'emblem-ok-symbolic',
			badgeText,
			tone: 'good',
			durationMs: FACE_ID_MATCHED_DURATION_MS,
			actions: [],
			bypassGrace: true,
		};
	}

	if (state === 'failed') {
		const title = detail === 'no_face'
			? 'Look at camera'
			: detail === 'camera_error'
				? 'Camera busy'
				: 'Use password';

		return {
			key: 'face-id',
			category: 'face-id',
			faceIdState: 'failed',
			state: 'connected',
			title,
			subtitle: 'Face ID · Try again',
			iconName: 'dialog-warning-symbolic',
			badgeText: '',
			tone: 'hot',
			durationMs: FACE_ID_FAILED_DURATION_MS,
			actions: [],
			bypassGrace: true,
		};
	}

	return null;
}

function uriBasename(uri) {
	try {
		const clean = uri.split(/[?#]/)[0].replace(/\/+$/, '');
		const last = clean.slice(clean.lastIndexOf('/') + 1);

		return decodeURIComponent(last) || uri;
	} catch {
		return uri;
	}
}

/** Normalizes a dropped URI or text snippet into a bounded Drop Shelf entry. */
export function classifyShelfItem(raw = {}, nextId = 1) {
	const uri = typeof raw.uri === 'string' && raw.uri.trim() ? raw.uri.trim() : null;

	if (uri) {
		const isHttp = /^https?:\/\//i.test(uri);
		const isFile = /^file:\/\//i.test(uri);
		const label = uriBasename(uri);
		const isImage = IMAGE_EXTENSIONS.test(label);
		const kind = isHttp ? 'link' : isImage ? 'image' : 'file';
		const iconName = kind === 'link'
			? 'web-browser-symbolic'
			: kind === 'image'
				? 'image-x-generic-symbolic'
				: 'text-x-generic-symbolic';

		return {
			id: String(raw.id ?? `shelf:${nextId}`),
			kind,
			label: label.slice(0, 120),
			detail: isFile ? 'File' : isHttp ? 'Link' : 'URI',
			uri,
			text: null,
			iconName,
		};
	}

	const textRaw = String(raw.text ?? '').trim();

	if (!textRaw) {
		return null;
	}

	const text = textRaw.slice(0, MAX_TEXT_CHARS);
	const singleLine = text.replace(/\s+/g, ' ').trim();
	const isLink = /^https?:\/\/\S+$/i.test(singleLine);

	return {
		id: String(raw.id ?? `shelf:${nextId}`),
		kind: isLink ? 'link' : 'text',
		label: singleLine.slice(0, 80),
		detail: isLink ? 'Link' : `${text.length} chars`,
		uri: isLink ? singleLine : null,
		text,
		iconName: isLink ? 'web-browser-symbolic' : 'edit-paste-symbolic',
	};
}

/** Tracks active camera, microphone, and screen recording/sharing privacy indicators. */
export class PrivacyState {
	constructor() {
		this.camera = false;
		this.micActive = false;
		this.micMuted = false;
		this.micApps = [];
		this.screenRecording = false;
		this.screenSharing = false;
	}

	update(patch = {}) {
		const prev = JSON.stringify({
			c: this.camera,
			m: this.micActive,
			mm: this.micMuted,
			ma: this.micApps,
			sr: this.screenRecording,
			ss: this.screenSharing,
		});

		if (typeof patch.camera === 'boolean') {
			this.camera = patch.camera;
		}

		if (typeof patch.micActive === 'boolean') {
			this.micActive = patch.micActive;
		}

		if (typeof patch.micMuted === 'boolean') {
			this.micMuted = patch.micMuted;
		}

		if (Array.isArray(patch.micApps)) {
			this.micApps = patch.micApps
				.map(app => String(app ?? '').trim())
				.filter(Boolean)
				.slice(0, 4);
		}

		if (typeof patch.screenRecording === 'boolean') {
			this.screenRecording = patch.screenRecording;
		}

		if (typeof patch.screenSharing === 'boolean') {
			this.screenSharing = patch.screenSharing;
		}

		const next = JSON.stringify({
			c: this.camera,
			m: this.micActive,
			mm: this.micMuted,
			ma: this.micApps,
			sr: this.screenRecording,
			ss: this.screenSharing,
		});

		return prev !== next;
	}

	dots() {
		const list = [];

		if (this.camera) {
			list.push('camera');
		}

		if (this.micActive) {
			list.push('mic');
		}

		if (this.screenRecording || this.screenSharing) {
			list.push('screen');
		}

		return list;
	}

	summary() {
		const active = [];
		const allThree = this.camera && this.micActive && (this.screenRecording || this.screenSharing);

		if (this.camera) {
			active.push(allThree ? 'Cam' : 'Camera');
		}

		if (this.micActive) {
			active.push(this.micMuted ? 'Mic (Muted)' : (allThree ? 'Mic' : 'Microphone'));
		}

		if (this.screenRecording) {
			active.push(allThree ? 'Rec' : 'Recording');
		} else if (this.screenSharing) {
			active.push(allThree ? 'Share' : 'Screen Share');
		}

		const iconName = this.screenRecording || this.screenSharing
			? 'media-record-symbolic'
			: this.camera
				? 'camera-web-symbolic'
				: 'audio-input-microphone-symbolic';

		const appList = this.micApps.length > 0 ? this.micApps.join(', ') : '';

		return {
			active: active.length > 0,
			title: active.length > 0 ? active.join(' · ') : 'Privacy',
			subtitle: appList || (active.length > 0 ? 'In use right now' : 'No active sensors'),
			iconName,
		};
	}
}

/** Monotonic-clock countdown timer/Pomodoro state free of any GLib timers. */
export class TimerState {
	constructor() {
		this._active = false;
		this._running = false;
		this._label = 'Timer';
		this._totalSec = 0;
		this._remainingMs = 0;
		this._endMs = 0;
	}

	get running() {
		return this._running;
	}

	start(durationSec, label = 'Timer', nowMs = 0) {
		const total = Math.max(1, Math.round(Number(durationSec) || 60));

		this._active = true;
		this._running = true;
		this._label = String(label || 'Timer').trim() || 'Timer';
		this._totalSec = total;
		this._remainingMs = total * 1000;
		this._endMs = nowMs + this._remainingMs;
		return this.snapshot(nowMs);
	}

	pause(nowMs = 0) {
		if (!this._active || !this._running) {
			return this.snapshot(nowMs);
		}

		this._remainingMs = Math.max(0, this._endMs - nowMs);
		this._running = false;
		return this.snapshot(nowMs);
	}

	resume(nowMs = 0) {
		if (!this._active || this._running) {
			return this.snapshot(nowMs);
		}

		this._running = true;
		this._endMs = nowMs + this._remainingMs;
		return this.snapshot(nowMs);
	}

	addSeconds(deltaSec, nowMs = 0) {
		if (!this._active) {
			return this.snapshot(nowMs);
		}

		const deltaMs = Math.round((Number(deltaSec) || 0) * 1000);

		if (this._running) {
			this._remainingMs = Math.max(1000, this._endMs - nowMs + deltaMs);
			this._endMs = nowMs + this._remainingMs;
		} else {
			this._remainingMs = Math.max(1000, this._remainingMs + deltaMs);
		}

		this._totalSec = Math.max(this._totalSec, Math.ceil(this._remainingMs / 1000));
		return this.snapshot(nowMs);
	}

	stop() {
		this._active = false;
		this._running = false;
		this._totalSec = 0;
		this._remainingMs = 0;
		this._endMs = 0;
	}

	snapshot(nowMs = 0) {
		if (!this._active) {
			return {
				active: false,
				running: false,
				paused: false,
				finished: false,
				label: this._label,
				remainingSec: 0,
				totalSec: 0,
				progress: 0,
				formatted: '0:00',
			};
		}

		const remMs = this._running ? Math.max(0, this._endMs - nowMs) : Math.max(0, this._remainingMs);
		const finished = this._running && remMs <= 0;
		const remainingSec = Math.ceil(remMs / 1000);
		const elapsed = Math.max(0, this._totalSec * 1000 - remMs);
		const progress = this._totalSec > 0
			? Math.max(0, Math.min(100, Math.round((elapsed / (this._totalSec * 1000)) * 100)))
			: 100;

		return {
			active: true,
			running: this._running && !finished,
			paused: !this._running,
			finished,
			label: this._label,
			remainingSec,
			totalSec: this._totalSec,
			progress,
			formatted: formatDuration(remainingSec),
		};
	}
}

/** Bounded holding tray storing only file URIs and capped UTF-8 text snippets (never raw blobs). */
export class ShelfStore {
	constructor(maxItems = MAX_SHELF_ITEMS) {
		this._max = maxItems;
		this._nextId = 1;
		this._items = [];
	}

	get items() {
		return this._items.slice();
	}

	get count() {
		return this._items.length;
	}

	add(rawItem) {
		const item = classifyShelfItem(rawItem, this._nextId++);

		if (!item) {
			return null;
		}

		const dupIndex = this._items.findIndex(existing =>
			(item.uri && existing.uri === item.uri)
			|| (!item.uri && !existing.uri && existing.text === item.text));

		if (dupIndex !== -1) {
			this._items.splice(dupIndex, 1);
		}

		this._items.unshift(item);

		while (this._items.length > this._max) {
			this._items.pop();
		}

		return item;
	}

	remove(id) {
		const index = this._items.findIndex(item => item.id === id);

		if (index === -1) {
			return false;
		}

		this._items.splice(index, 1);
		return true;
	}

	clear() {
		this._items = [];
	}

	toUriList() {
		return this._items
			.map(item => item.uri)
			.filter(Boolean)
			.join('\r\n');
	}

	toPlainText() {
		return this._items
			.map(item => item.text ?? item.uri)
			.filter(Boolean)
			.join('\n');
	}
}

function sanitizeBattery(value) {
	if (!Number.isFinite(value)) {
		return null;
	}

	return Math.max(0, Math.min(100, Math.round(value)));
}

function sameIdentity(a, b) {
	if (a.key && b.key && a.key === b.key) {
		return true;
	}

	if (a.mac && b.mac && a.mac === b.mac) {
		return true;
	}

	return false;
}

function matchesBatteryTarget(item, { key, mac, normName }) {
	if (key && item.key === key) {
		return true;
	}

	if (mac && item.mac === mac) {
		return true;
	}

	if (normName && item.normName && item.normName === normName) {
		return true;
	}

	return false;
}

/** Coordinates active alert state, FIFO queueing, live activities, OSD preemption, and deduplication. */
export class IslandQueue {
	constructor() {
		this._nextId = 1;
		this.active = null;
		this.pending = [];
		this.liveActivities = new Map();
		this._recentBluetooth = new Map();
		this.suppressUntilMs = 0;
	}

	noteWake(nowMs) {
		this.suppressUntilMs = Math.max(this.suppressUntilMs, nowMs + SLEEP_GRACE_MS);
	}

	shouldSuppress(event, nowMs) {
		return !event.bypassGrace && nowMs < this.suppressUntilMs;
	}

	_pruneRecent(nowMs) {
		const cutoff = nowMs - Math.max(DEDUP_WINDOW_MS, BT_AUDIO_SUPPRESS_MS);

		for (const [token, time] of this._recentBluetooth) {
			if (time < cutoff) {
				this._recentBluetooth.delete(token);
			}
		}
	}

	_recordBluetooth(item, nowMs) {
		if (item.mac) {
			this._recentBluetooth.set(`mac:${item.mac}`, nowMs);
		}

		if (item.normName) {
			this._recentBluetooth.set(`name:${item.normName}`, nowMs);
		}
	}

	_hasRecentBluetooth(mac, normName, windowMs, nowMs) {
		const minTime = nowMs - windowMs;

		if (mac) {
			const seen = this._recentBluetooth.get(`mac:${mac}`);

			if (seen !== undefined && seen >= minTime) {
				return true;
			}
		}

		if (normName) {
			const seen = this._recentBluetooth.get(`name:${normName}`);

			if (seen !== undefined && seen >= minTime) {
				return true;
			}
		}

		return false;
	}

	_normalize(raw) {
		const state = raw.state === 'disconnected' ? 'disconnected' : 'connected';
		const category = String(raw.category ?? 'device');
		const defaultDuration = state === 'disconnected'
			? DISCONNECT_DURATION_MS
			: category === 'osd'
				? OSD_DURATION_MS
				: category === 'notification'
					? NOTIFICATION_DURATION_MS
					: category === 'audio' ? SHORT_DURATION_MS : COMPACT_DURATION_MS;
		const title = String(raw.title ?? 'Device').trim() || 'Device';
		const mac = normalizeMac(raw.mac) ?? normalizeMac(raw.key);
		const progress = Number.isFinite(raw.progress)
			? Math.max(0, Math.min(100, Math.round(raw.progress)))
			: undefined;

		return {
			id: this._nextId++,
			key: String(raw.key ?? `${category}:${mac ?? title}`),
			mac,
			normName: normalizeName(title),
			category,
			faceIdState: typeof raw.faceIdState === 'string' ? raw.faceIdState : null,
			state,
			title,
			subtitle: String(raw.subtitle ?? (state === 'disconnected' ? 'Disconnected' : 'Connected')),
			body: typeof raw.body === 'string' ? raw.body.trim().slice(0, 320) : '',
			iconName: String(raw.iconName ?? 'bluetooth-active-symbolic'),
			gicon: raw.gicon ?? null,
			battery: state === 'disconnected' ? null : sanitizeBattery(raw.battery),
			level: Number.isFinite(raw.level) ? raw.level : undefined,
			maxLevel: Number.isFinite(raw.maxLevel) && raw.maxLevel > 0 ? raw.maxLevel : 1,
			progress,
			badgeText: typeof raw.badgeText === 'string' ? raw.badgeText : '',
			tone: typeof raw.tone === 'string' ? raw.tone : null,
			persistent: Boolean(raw.persistent),
			durationMs: Number.isFinite(raw.durationMs) && raw.durationMs > 0 ? raw.durationMs : defaultDuration,
			actions: Array.isArray(raw.actions) ? raw.actions : [],
			bypassGrace: Boolean(raw.bypassGrace || category === 'osd' || category === 'face-id'),
			isBluetoothAudio: Boolean(raw.isBluetoothAudio),
		};
	}

	upsertLive(rawActivity) {
		const item = this._normalize({
			...rawActivity,
			persistent: true,
			bypassGrace: true,
		});

		if (!this.liveActivities.has(item.key) && this.liveActivities.size >= MAX_LIVE_ACTIVITIES) {
			const oldestKey = this.liveActivities.keys().next().value;

			this.liveActivities.delete(oldestKey);
		}

		this.liveActivities.set(item.key, item);
		return item;
	}

	removeLive(key) {
		return this.liveActivities.delete(key);
	}

	currentLive() {
		let best = null;
		let bestPrio = -1;

		for (const item of this.liveActivities.values()) {
			const prio = LIVE_PRIORITY[item.category] ?? 0;

			if (prio >= bestPrio) {
				best = item;
				bestPrio = prio;
			}
		}

		return best;
	}

	displayItem() {
		return this.active ?? this.currentLive();
	}

	push(rawEvent, nowMs) {
		this._pruneRecent(nowMs);

		const item = this._normalize(rawEvent);

		if (this.shouldSuppress(item, nowMs)) {
			return { action: 'suppressed', item };
		}

		// Face ID updates preempt active transient alerts and update in place without queuing lag.
		if (item.category === 'face-id') {
			if (this.active?.category === 'face-id') {
				Object.assign(this.active, {
					faceIdState: item.faceIdState,
					title: item.title,
					subtitle: item.subtitle,
					iconName: item.iconName,
					badgeText: item.badgeText,
					tone: item.tone,
					durationMs: item.durationMs,
					actions: item.actions,
				});
				return { action: 'update', item: this.active };
			}

			if (this.active && !this.active.persistent && this.active.category !== 'osd') {
				this.pending.unshift(this.active);

				if (this.pending.length > MAX_QUEUE) {
					this.pending.pop();
				}
			}

			this.active = item;
			return { action: 'show', item };
		}

		// OSD updates always preempt cleanly and replace each other in place so key repeats never lag.
		if (item.category === 'osd') {
			if (this.active?.category === 'osd') {
				Object.assign(this.active, {
					key: item.key,
					title: item.title,
					subtitle: item.subtitle,
					iconName: item.iconName,
					gicon: item.gicon,
					level: item.level,
					maxLevel: item.maxLevel,
					badgeText: item.badgeText,
					durationMs: item.durationMs,
					actions: item.actions,
				});
				return { action: 'update', item: this.active };
			}

			if (this.active && !this.active.persistent) {
				this.pending.unshift(this.active);

				if (this.pending.length > MAX_QUEUE) {
					this.pending.pop();
				}
			}

			this.active = item;
			return { action: 'show', item };
		}

		if (item.category === 'bluetooth' && item.state === 'connected') {
			this._recordBluetooth(item, nowMs);
		}

		// Bluetooth audio sink switching right after BlueZ connects should not trigger a second popup.
		if (item.category === 'audio' && !item.bypassGrace) {
			if (item.isBluetoothAudio
				|| this._hasRecentBluetooth(item.mac, item.normName, BT_AUDIO_SUPPRESS_MS, nowMs)) {
				return { action: 'suppressed', item };
			}
		}

		// UPower often reports a freshly connected Bluetooth device moments after BlueZ does.
		if (item.category === 'power' && item.state === 'connected' && !item.bypassGrace
			&& this._hasRecentBluetooth(item.mac, item.normName, DEDUP_WINDOW_MS, nowMs)) {
			if (item.battery !== null) {
				const merged = this.updateBattery({
					mac: item.mac,
					name: item.title,
					battery: item.battery,
				});

				if (merged.matched) {
					return { action: merged.isActive ? 'update' : 'merged', item: merged.item };
				}
			}

			return { action: 'suppressed', item };
		}

		if (this.active && sameIdentity(this.active, item)) {
			if (this.active.state === item.state) {
				const keptBattery = item.battery !== null ? item.battery : this.active.battery;

				Object.assign(this.active, {
					title: item.title,
					subtitle: item.subtitle,
					iconName: item.iconName,
					battery: keptBattery,
					durationMs: item.durationMs,
					actions: item.actions.length > 0 ? item.actions : this.active.actions,
				});
				return { action: 'update', item: this.active };
			}

			// Opposite state (e.g. connected -> disconnected) replaces the active alert right away.
			this.active = item;
			return { action: 'show', item };
		}

		const pendingIndex = this.pending.findIndex(queued => sameIdentity(queued, item));

		if (pendingIndex !== -1) {
			const existing = this.pending[pendingIndex];
			const keptBattery = item.battery !== null ? item.battery : existing.battery;

			this.pending[pendingIndex] = {
				...item,
				battery: keptBattery,
				actions: item.actions.length > 0 ? item.actions : existing.actions,
			};
			return { action: 'coalesced', item: this.pending[pendingIndex] };
		}

		if (!this.active) {
			this.active = item;
			return { action: 'show', item };
		}

		if (this.pending.length >= MAX_QUEUE) {
			this.pending.shift();
		}

		this.pending.push(item);
		return { action: 'queued', item };
	}

	updateBattery({ key = null, mac = null, name = '', battery }) {
		const sanitized = sanitizeBattery(battery);

		if (sanitized === null) {
			return { matched: false, isActive: false, item: null };
		}

		const target = {
			key,
			mac: normalizeMac(mac),
			normName: normalizeName(name),
		};

		if (this.active && this.active.state === 'connected' && matchesBatteryTarget(this.active, target)) {
			this.active.battery = sanitized;
			return { matched: true, isActive: true, item: this.active };
		}

		const queued = this.pending.find(item => item.state === 'connected' && matchesBatteryTarget(item, target));

		if (queued) {
			queued.battery = sanitized;
			return { matched: true, isActive: false, item: queued };
		}

		return { matched: false, isActive: false, item: null };
	}

	advance() {
		this.active = this.pending.shift() ?? null;
		return this.active;
	}

	clear() {
		this.active = null;
		this.pending = [];
	}
}
