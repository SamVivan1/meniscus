// Pure state, deduplication, queue, and formatting helpers for Dynamic Island.
// Free of any gi:// imports so Node can unit-test it directly.

export const COMPACT_DURATION_MS = 3800;
export const DISCONNECT_DURATION_MS = 2000;
export const SHORT_DURATION_MS = 3000;
export const DEDUP_WINDOW_MS = 2500;
export const BT_AUDIO_SUPPRESS_MS = 4000;
export const SLEEP_GRACE_MS = 3000;
export const MAX_QUEUE = 4;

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

/** Coordinates active alert state, FIFO queueing, sleep grace, and cross-watcher deduplication. */
export class IslandQueue {
	constructor() {
		this._nextId = 1;
		this.active = null;
		this.pending = [];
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
		const defaultDuration = state === 'disconnected'
			? DISCONNECT_DURATION_MS
			: raw.category === 'audio' ? SHORT_DURATION_MS : COMPACT_DURATION_MS;
		const title = String(raw.title ?? 'Device').trim() || 'Device';
		const mac = normalizeMac(raw.mac) ?? normalizeMac(raw.key);

		return {
			id: this._nextId++,
			key: String(raw.key ?? `${raw.category ?? 'device'}:${mac ?? title}`),
			mac,
			normName: normalizeName(title),
			category: String(raw.category ?? 'device'),
			state,
			title,
			subtitle: String(raw.subtitle ?? (state === 'disconnected' ? 'Disconnected' : 'Connected')),
			iconName: String(raw.iconName ?? 'bluetooth-active-symbolic'),
			battery: state === 'disconnected' ? null : sanitizeBattery(raw.battery),
			durationMs: Number.isFinite(raw.durationMs) && raw.durationMs > 0 ? raw.durationMs : defaultDuration,
			actions: Array.isArray(raw.actions) ? raw.actions : [],
			bypassGrace: Boolean(raw.bypassGrace),
			isBluetoothAudio: Boolean(raw.isBluetoothAudio),
		};
	}

	push(rawEvent, nowMs) {
		this._pruneRecent(nowMs);

		const item = this._normalize(rawEvent);

		if (this.shouldSuppress(item, nowMs)) {
			return { action: 'suppressed', item };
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
