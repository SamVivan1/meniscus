// Event-driven watchers & Shell bridges for Dynamic Island upgrades:
// PrivacyWatcher, UnifiedOsdBridge, NotificationMorphBridge, LiveActivityWatcher, DropShelfController.
// Zero polling (only a conditional 1 Hz GLib timer while a countdown timer or screencast runs),
// strictly bounded memory, and complete teardown in destroy().
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gvc from 'gi://Gvc';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import { getMixerControl } from 'resource:///org/gnome/shell/ui/status/volume.js';

import {
	NOTIFICATION_DURATION_MS,
	PrivacyState,
	ShelfStore,
	TimerState,
	formatDuration,
	osdCategory,
	parseUriList,
} from './islandData.js';

const SKIPPED_MIC_APPS = new Set([
	'org.gnome.VolumeControl',
	'org.PulseAudio.pavucontrol',
	'pw-record',
	'PipeWire',
]);

const MAX_DROP_BYTES = 16384;
const PROGRESS_STALE_MS = 60000;
const PROGRESS_CLEANUP_SEC = 15;
const MAX_NOTIF_ACTIONS = 3;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });

function nowMs() {
	return GLib.get_monotonic_time() / 1000;
}

function cleanAppLabel(appUri = '') {
	const base = String(appUri)
		.replace(/^application:\/\//, '')
		.replace(/\.desktop$/, '')
		.split('.')
		.pop();

	if (!base) {
		return 'Download';
	}

	return base.charAt(0).toUpperCase() + base.slice(1);
}

function unpackVariant(dict, key) {
	const val = dict?.[key];

	return val?.deepUnpack ? val.deepUnpack() : val;
}

function iconNameFromGIcon(gicon, fallback = 'preferences-system-notifications-symbolic') {
	if (!gicon) {
		return fallback;
	}

	if (gicon instanceof Gio.ThemedIcon) {
		return gicon.get_names?.()?.[0] ?? fallback;
	}

	return gicon.to_string?.() || fallback;
}

/** Tracks camera, microphone (excluding own equalizer), and screen recording/sharing state. */
export class PrivacyWatcher {
	constructor({ onChange }) {
		this._onChange = onChange;
		this._state = new PrivacyState();
		this._override = null;
		this._remoteHandles = new Set();
		this._source = null;
		this._control = null;
		this._cameraMonitor = null;
		this._remoteController = null;

		try {
			this._cameraMonitor = new Shell.CameraMonitor();
			this._cameraMonitor.connectObject('notify::cameras-in-use', () => this._sync(), this);
		} catch (error) {
			console.warn(`glass-surfaces: CameraMonitor unavailable: ${error.message}`);
			this._cameraMonitor = null;
		}

		try {
			this._remoteController = global.backend?.get_remote_access_controller?.() ?? null;
			this._remoteController?.connectObject('new-handle', (_ctrl, handle) => {
				if (!handle) {
					return;
				}

				this._remoteHandles.add(handle);
				handle.connectObject('stopped', () => {
					handle.disconnectObject(this);
					this._remoteHandles.delete(handle);
					this._sync();
				}, this);
				this._sync();
			}, this);
		} catch (error) {
			console.warn(`glass-surfaces: RemoteAccessController unavailable: ${error.message}`);
			this._remoteController = null;
		}

		Main.screenshotUI?.connectObject('notify::screencast-in-progress', () => this._sync(), this);

		this._control = getMixerControl();
		this._control?.connectObject(
			'state-changed', () => this._sync(),
			'stream-added', () => this._sync(),
			'stream-removed', () => this._sync(),
			'stream-changed', () => this._sync(),
			'default-source-changed', () => this._sync(),
			this
		);

		this._sync();
	}

	get state() {
		return this._state;
	}

	setOverride(override) {
		this._override = override;
		this._sync();
	}

	_micInfo() {
		if (!this._control || this._control.get_state() !== Gvc.MixerControlState.READY) {
			return { active: false, muted: false, apps: [] };
		}

		const source = this._control.get_default_source();

		if (source !== this._source) {
			this._source?.disconnectObject(this);
			this._source = source ?? null;
			this._source?.connectObject('notify::is-muted', () => this._sync(), this);
		}

		const running = this._control.get_sources().some(s => s.state === Gvc.MixerStreamState.RUNNING);

		if (!running) {
			return { active: false, muted: Boolean(this._source?.is_muted), apps: [] };
		}

		const apps = [];

		for (const output of this._control.get_source_outputs()) {
			const appId = output.get_application_id?.() ?? '';
			const name = String(output.get_name?.() ?? '').trim();

			if (SKIPPED_MIC_APPS.has(appId) || name === 'pw-record' || name.toLowerCase().includes('meniscus')) {
				continue;
			}

			apps.push(name || appId || 'App');
		}

		return {
			active: apps.length > 0,
			muted: Boolean(this._source?.is_muted),
			apps: [...new Set(apps)].slice(0, 4),
		};
	}

	_sync() {
		if (this._override) {
			if (this._state.update(this._override)) {
				this._onChange?.(this._state);
			}

			return;
		}

		const mic = this._micInfo();
		const screenRecording = Boolean(Main.screenshotUI?.screencast_in_progress);
		const extraHandles = screenRecording
			? [...this._remoteHandles].filter(h => !h.is_recording).length
			: this._remoteHandles.size;
		const screenSharing = extraHandles > 0
			|| (screenRecording && this._remoteHandles.size > 1);

		const changed = this._state.update({
			camera: Boolean(this._cameraMonitor?.cameras_in_use),
			micActive: mic.active,
			micMuted: mic.muted,
			micApps: mic.apps,
			screenRecording,
			screenSharing,
		});

		if (changed) {
			this._onChange?.(this._state);
		}
	}

	toggleMicMute() {
		const source = this._control?.get_default_source?.();

		if (source) {
			source.change_is_muted?.(!source.is_muted);
		} else if (this._override) {
			this._override = { ...this._override, micMuted: !this._override.micMuted };
			this._sync();
		}
	}

	stopScreen() {
		if (Main.screenshotUI?.screencast_in_progress) {
			Main.screenshotUI.stopScreencast?.();
		}

		for (const handle of [...this._remoteHandles]) {
			try {
				handle.stop?.();
			} catch {
				// Handle may already be closing.
			}
		}

		if (this._override && (this._override.screenRecording || this._override.screenSharing)) {
			this._override = { ...this._override, screenRecording: false, screenSharing: false };
			this._sync();
		}
	}

	destroy() {
		this._cameraMonitor?.disconnectObject(this);
		this._cameraMonitor = null;

		this._remoteController?.disconnectObject(this);
		this._remoteController = null;

		for (const handle of this._remoteHandles) {
			handle.disconnectObject(this);
		}

		this._remoteHandles.clear();

		Main.screenshotUI?.disconnectObject(this);

		this._source?.disconnectObject(this);
		this._source = null;
		this._control?.disconnectObject(this);
		this._control = null;
	}
}

/** Routes GNOME's native OSD (volume, brightness, kbd light) into Dynamic Island. */
export class UnifiedOsdBridge {
	constructor({ onOsd, onHide, isEnabled }) {
		this._onOsd = onOsd;
		this._onHide = onHide;
		this._isEnabled = isEnabled;
		this._injections = new InjectionManager();

		const manager = Main.osdWindowManager;

		if (!manager) {
			return;
		}

		const proto = Object.getPrototypeOf(manager);
		const bridge = this;

		this._injections.overrideMethod(proto, 'show', original => function (icon, label, levels) {
			if (!bridge._isEnabled() || Main.sessionMode.isLocked) {
				return original.call(this, icon, label, levels);
			}

			const primary = levels?.[Main.layoutManager.primaryIndex];
			const entry = primary ?? Object.values(levels ?? {}).find(Boolean);

			for (const win of this._osdWindows ?? []) {
				win?.cancel?.();
			}

			const info = osdCategory(iconNameFromGIcon(icon, ''), label ?? '');

			bridge._onOsd?.({
				...info,
				gicon: icon ?? null,
				level: Number.isFinite(entry?.level) ? entry.level : null,
				maxLevel: Number.isFinite(entry?.maxLevel) && entry.maxLevel > 0 ? entry.maxLevel : 1,
			});
			return undefined;
		});

		this._injections.overrideMethod(proto, 'showAll', original => function (icon, label, level, maxLevel) {
			if (!bridge._isEnabled() || Main.sessionMode.isLocked) {
				return original.call(this, icon, label, level, maxLevel);
			}

			for (const win of this._osdWindows ?? []) {
				win?.cancel?.();
			}

			const info = osdCategory(iconNameFromGIcon(icon, ''), label ?? '');

			bridge._onOsd?.({
				...info,
				gicon: icon ?? null,
				level: Number.isFinite(level) ? level : null,
				maxLevel: Number.isFinite(maxLevel) && maxLevel > 0 ? maxLevel : 1,
			});
			return undefined;
		});

		this._injections.overrideMethod(proto, 'hideAll', original => function () {
			original.call(this);
			bridge._onHide?.();
		});
	}

	destroy() {
		this._injections?.clear();
		this._injections = null;
	}
}

/** Morphs non-critical incoming notifications through Dynamic Island before Notification Center. */
export class NotificationMorphBridge {
	constructor({ onNotification, isEnabled, isDateMenuOpen }) {
		this._onNotification = onNotification;
		this._isEnabled = isEnabled;
		this._isDateMenuOpen = isDateMenuOpen;
		this._idleId = 0;
		this._injections = new InjectionManager();

		const bridge = this;

		this._injections.overrideMethod(
			MessageTray.MessageTray.prototype,
			'_showNotification',
			original => function () {
				if (!bridge._isEnabled() || Main.sessionMode.isLocked || bridge._isDateMenuOpen()) {
					return original.apply(this, arguments);
				}

				const next = this._notificationQueue?.[0];

				if (!next || next.urgency === MessageTray.Urgency.CRITICAL) {
					return original.apply(this, arguments);
				}

				const notification = this._notificationQueue.shift();

				this.emit('queue-changed');
				notification.acknowledged = true;
				notification.playSound?.();

				const appName = notification.source?.title || 'Notification';
				const title = notification.title || appName;
				const body = notification.body || '';
				const gicon = notification.gicon ?? notification.source?.icon ?? null;
				const iconName = iconNameFromGIcon(gicon, 'preferences-system-notifications-symbolic');
				const actions = [];

				for (const act of notification.actions ?? []) {
					if (actions.length >= MAX_NOTIF_ACTIONS - 1) {
						break;
					}

					actions.push({
						id: `notif-act:${actions.length}`,
						label: String(act.label || 'Open'),
						iconName: 'emblem-ok-symbolic',
						run: () => act.callback?.(),
					});
				}

				if (actions.length === 0) {
					actions.push({
						id: 'open',
						label: 'Open',
						iconName: 'folder-open-symbolic',
						run: () => notification.activate?.(),
					});
				}

				actions.push({
					id: 'dismiss',
					label: 'Dismiss',
					iconName: 'window-close-symbolic',
					run: () => notification.destroy?.(MessageTray.NotificationDestroyedReason.DISMISSED),
				});

				bridge._onNotification?.({
					key: `notif:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
					category: 'notification',
					state: 'connected',
					title,
					subtitle: appName,
					body,
					iconName,
					gicon,
					durationMs: NOTIFICATION_DURATION_MS,
					actions,
					bypassGrace: true,
				});

				if (this._notificationQueue.length > 0 && !bridge._idleId) {
					bridge._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
						bridge._idleId = 0;
						this._updateState?.();
						return GLib.SOURCE_REMOVE;
					});
				}

				return undefined;
			}
		);
	}

	destroy() {
		if (this._idleId) {
			GLib.source_remove(this._idleId);
			this._idleId = 0;
		}

		this._injections?.clear();
		this._injections = null;
	}
}

/** Tracks screencast elapsed time, Pomodoro/countdown timers, and Unity LauncherEntry progress. */
export class LiveActivityWatcher {
	constructor({ onUpsert, onRemove, onAlert }) {
		this._onUpsert = onUpsert;
		this._onRemove = onRemove;
		this._onAlert = onAlert;
		this._timer = new TimerState();
		this._screencastStartMs = null;
		this._tickId = 0;
		this._staleTimerId = 0;
		this._progressMap = new Map(); // appUri -> lastSeenMs
		this._conn = Gio.DBus.session;

		this._progressSub = this._conn.signal_subscribe(
			null,
			'com.canonical.Unity.LauncherEntry',
			'Update',
			null,
			null,
			Gio.DBusSignalFlags.NONE,
			(_conn, _sender, _path, _iface, _signal, params) => this._onLauncherUpdate(params)
		);

		Main.screenshotUI?.connectObject('notify::screencast-in-progress', () => this._syncScreencast(), this);
		this._syncScreencast();
	}

	get hasTimer() {
		return this._timer.snapshot(nowMs()).active;
	}

	_syncScreencast() {
		if (Main.screenshotUI?.screencast_in_progress) {
			this._screencastStartMs = nowMs();
			this._emitScreencast();
			this._ensureTick();
		} else if (this._screencastStartMs !== null) {
			this._screencastStartMs = null;
			this._onRemove?.('live:screencast');
			this._maybeStopTick();
		}
	}

	_emitScreencast() {
		const elapsedSec = Math.max(0, Math.floor((nowMs() - this._screencastStartMs) / 1000));

		this._onUpsert?.({
			key: 'live:screencast',
			category: 'live-screencast',
			state: 'connected',
			title: 'Recording',
			subtitle: 'Screen Recording',
			iconName: 'media-record-symbolic',
			badgeText: formatDuration(elapsedSec),
			tone: 'hot',
			actions: [{
				id: 'stop-cast',
				label: 'Stop',
				iconName: 'media-playback-stop-symbolic',
				run: () => Main.screenshotUI?.stopScreencast?.(),
			}],
		});
	}

	startTimer(seconds = 1500, label = 'Focus') {
		this._timer.start(seconds, label, nowMs());
		this._emitTimer();
		this._ensureTick();
	}

	pauseTimer() {
		const snap = this._timer.snapshot(nowMs());

		if (!snap.active) {
			return;
		}

		if (snap.running) {
			this._timer.pause(nowMs());
		} else {
			this._timer.resume(nowMs());
		}

		this._emitTimer();
		this._ensureTick();
		this._maybeStopTick();
	}

	addTimerSeconds(deltaSec = 60) {
		if (!this.hasTimer) {
			return;
		}

		this._timer.addSeconds(deltaSec, nowMs());
		this._emitTimer();
	}

	stopTimer() {
		this._timer.stop();
		this._onRemove?.('live:timer');
		this._maybeStopTick();
	}

	_emitTimer() {
		const snap = this._timer.snapshot(nowMs());

		if (!snap.active) {
			return;
		}

		if (snap.finished) {
			const label = snap.label;

			this._timer.stop();
			this._onRemove?.('live:timer');
			this._maybeStopTick();
			this._onAlert?.({
				key: `timer-done:${Date.now()}`,
				category: 'device',
				state: 'connected',
				title: `${label} Done`,
				subtitle: 'Timer Finished',
				iconName: 'alarm-symbolic',
				tone: 'good',
				durationMs: 4200,
				bypassGrace: true,
				actions: [],
			});
			return;
		}

		this._onUpsert?.({
			key: 'live:timer',
			category: 'live-timer',
			state: 'connected',
			title: snap.label,
			subtitle: snap.paused ? 'Timer · Paused' : 'Timer · Running',
			iconName: 'alarm-symbolic',
			progress: snap.progress,
			badgeText: snap.formatted,
			tone: snap.paused ? 'warm' : 'good',
			actions: [
				{
					id: 'toggle-timer',
					label: snap.paused ? 'Resume' : 'Pause',
					iconName: snap.paused ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic',
					run: () => this.pauseTimer(),
				},
				{
					id: 'add-min',
					label: '+1m',
					iconName: 'list-add-symbolic',
					run: () => this.addTimerSeconds(60),
				},
				{
					id: 'stop-timer',
					label: 'Stop',
					iconName: 'media-playback-stop-symbolic',
					run: () => this.stopTimer(),
				},
			],
		});
	}

	_ensureTick() {
		if (this._tickId || (this._screencastStartMs === null && !this._timer.running)) {
			return;
		}

		this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
			if (this._screencastStartMs !== null) {
				this._emitScreencast();
			}

			if (this._timer.running) {
				this._emitTimer();
			}

			if (this._screencastStartMs === null && !this._timer.running) {
				this._tickId = 0;
				return GLib.SOURCE_REMOVE;
			}

			return GLib.SOURCE_CONTINUE;
		});
	}

	_maybeStopTick() {
		if (this._tickId && this._screencastStartMs === null && !this._timer.running) {
			GLib.source_remove(this._tickId);
			this._tickId = 0;
		}
	}

	_onLauncherUpdate(params) {
		try {
			const [appUri, props] = params.deepUnpack();

			if (typeof appUri !== 'string' || !appUri) {
				return;
			}

			const key = `live:progress:${appUri}`;
			const visible = Boolean(unpackVariant(props, 'progress-visible'));
			const progress = Number(unpackVariant(props, 'progress'));

			if (!visible || !Number.isFinite(progress) || progress >= 1) {
				if (this._progressMap.delete(appUri)) {
					this._onRemove?.(key);
					this._maybeStopStaleTimer();
				}

				return;
			}

			const pct = Math.max(0, Math.min(99, Math.round(progress * 100)));

			this._progressMap.set(appUri, nowMs());
			this._onUpsert?.({
				key,
				category: 'live-progress',
				state: 'connected',
				title: cleanAppLabel(appUri),
				subtitle: 'In Progress',
				iconName: 'folder-download-symbolic',
				progress: pct,
				badgeText: `${pct}%`,
				actions: [],
			});
			this._ensureStaleTimer();
		} catch {
			// Ignore malformed external Unity LauncherEntry signals.
		}
	}

	_ensureStaleTimer() {
		if (this._staleTimerId || this._progressMap.size === 0) {
			return;
		}

		this._staleTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, PROGRESS_CLEANUP_SEC, () => {
			const cutoff = nowMs() - PROGRESS_STALE_MS;

			for (const [appUri, seenAt] of this._progressMap) {
				if (seenAt < cutoff) {
					this._progressMap.delete(appUri);
					this._onRemove?.(`live:progress:${appUri}`);
				}
			}

			if (this._progressMap.size === 0) {
				this._staleTimerId = 0;
				return GLib.SOURCE_REMOVE;
			}

			return GLib.SOURCE_CONTINUE;
		});
	}

	_maybeStopStaleTimer() {
		if (this._staleTimerId && this._progressMap.size === 0) {
			GLib.source_remove(this._staleTimerId);
			this._staleTimerId = 0;
		}
	}

	destroy() {
		if (this._tickId) {
			GLib.source_remove(this._tickId);
			this._tickId = 0;
		}

		if (this._staleTimerId) {
			GLib.source_remove(this._staleTimerId);
			this._staleTimerId = 0;
		}

		if (this._progressSub) {
			this._conn?.signal_unsubscribe(this._progressSub);
			this._progressSub = 0;
		}

		Main.screenshotUI?.disconnectObject(this);
		this._progressMap.clear();
		this._timer.stop();
		this._screencastStartMs = null;
	}
}

const DRAG_FAILSAFE_MS = 15000;

/** Drag-to-top holding tray for file URIs and short UTF-8 text snippets (zero raw blob retention). */
export class DropShelfController {
	constructor({ getHotZone, onDragHover, onDropPreview, onShelfChanged }) {
		this._getHotZone = getHotZone;
		this._onDragHover = onDragHover;
		this._onDropPreview = onDropPreview;
		this._onShelfChanged = onShelfChanged;
		this._store = new ShelfStore();
		this._cancellable = new Gio.Cancellable();
		this._peekCancellable = null;
		this._stagedItems = null;
		this._commitPending = false;
		this._dragFailsafeId = 0;
		this._dragging = false;
		this._hovering = false;
		this._dnd = global.backend?.get_dnd?.() ?? null;

		this._dnd?.connectObject(
			'dnd-enter', () => {
				this._dragging = true;
				this._startDragFailsafe();
			},
			'dnd-position-change', (_dnd, x, y) => this._onPosition(x, y),
			'dnd-leave', () => this._onLeave(),
			this
		);
	}

	get store() {
		return this._store;
	}

	get hovering() {
		return this._hovering;
	}

	_startDragFailsafe() {
		this._clearDragFailsafe();
		this._dragFailsafeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DRAG_FAILSAFE_MS, () => {
			this._dragFailsafeId = 0;

			if (this._dragging || this._hovering) {
				this._dragging = false;
				this._hovering = false;
				this._cancelPeek();
				this._onDropPreview?.(null);
				this._onDragHover?.(false);
			}

			return GLib.SOURCE_REMOVE;
		});
	}

	_clearDragFailsafe() {
		if (this._dragFailsafeId) {
			GLib.source_remove(this._dragFailsafeId);
			this._dragFailsafeId = 0;
		}
	}

	_cancelPeek() {
		this._peekCancellable?.cancel();
		this._peekCancellable = null;
		this._stagedItems = null;
		this._commitPending = false;
	}

	_onPosition(x, y) {
		const zone = this._getHotZone?.();

		if (!zone) {
			return;
		}

		const inside = x >= zone.x1 && x <= zone.x2 && y >= zone.y1 && y <= zone.y2;

		if (inside !== this._hovering) {
			this._hovering = inside;

			if (inside) {
				this._peekSelection();
				this._onDragHover?.(true);
			} else {
				this._cancelPeek();
				this._onDropPreview?.(null);
				this._onDragHover?.(false);
			}
		}
	}

	_onLeave() {
		this._clearDragFailsafe();

		const droppedInZone = this._hovering;

		this._dragging = false;
		this._hovering = false;

		if (droppedInZone) {
			if (this._stagedItems?.length) {
				this._commitItems(this._stagedItems);
				this._stagedItems = null;
				this._onDropPreview?.(null);
				this._onDragHover?.(false);
				return;
			}

			if (this._peekCancellable && !this._peekCancellable.is_cancelled()) {
				this._commitPending = true;
				this._onDropPreview?.(null);
				this._onDragHover?.(false);
				return;
			}

			this._captureSelection(true);
		} else {
			this._cancelPeek();
		}

		this._onDropPreview?.(null);
		this._onDragHover?.(false);
	}

	_parsePayload(mime, bytes) {
		if (!bytes || bytes.get_size() === 0) {
			return [];
		}

		const raw = UTF8_DECODER.decode(bytes.get_data());

		if (mime === 'text/uri-list') {
			return parseUriList(raw).map(uri => ({ uri }));
		}

		const trimmed = raw.trim();

		return trimmed ? [{ text: trimmed }] : [];
	}

	_labelOf(item) {
		if (item.uri) {
			const clean = item.uri.replace(/\/+$/, '');
			const last = clean.slice(clean.lastIndexOf('/') + 1);

			try {
				return decodeURIComponent(last) || item.uri;
			} catch {
				return last || item.uri;
			}
		}

		return String(item.text ?? '').replace(/\s+/g, ' ').slice(0, 48);
	}

	_commitItems(items) {
		let added = false;

		for (const raw of items) {
			if (this._store.add(raw)) {
				added = true;
			}
		}

		if (added) {
			this._onShelfChanged?.(this._store);
		}
	}

	// Pre-reads SELECTION_DND while dragging over the pill because Wayland tears down the
	// drag offer before emitting dnd-leave.
	_peekSelection() {
		this._cancelPeek();
		this._peekCancellable = new Gio.Cancellable();
		this._captureSelection(false, this._peekCancellable);
	}

	_captureSelection(commitImmediately = false, cancellable = this._cancellable) {
		const selection = global.display?.get_selection?.();

		if (!selection) {
			return;
		}

		const mimes = selection.get_mimetypes?.(Meta.SelectionType.SELECTION_DND) ?? [];
		const mime = mimes.includes('text/uri-list')
			? 'text/uri-list'
			: mimes.includes('text/plain;charset=utf-8')
				? 'text/plain;charset=utf-8'
				: mimes.includes('text/plain')
					? 'text/plain'
					: null;

		if (!mime) {
			return;
		}

		const stream = Gio.MemoryOutputStream.new_resizable();

		selection.transfer_async(
			Meta.SelectionType.SELECTION_DND,
			mime,
			MAX_DROP_BYTES,
			stream,
			cancellable,
			(source, result) => {
				let bytes = null;

				try {
					source.transfer_finish(result);
					bytes = stream.steal_as_bytes();
				} catch {
					return;
				} finally {
					try {
						stream.close(null);
					} catch {
						// Already closed.
					}
				}

				const items = this._parsePayload(mime, bytes);

				if (!items.length) {
					return;
				}

				if (commitImmediately || this._commitPending) {
					this._commitPending = false;
					this._stagedItems = null;
					this._commitItems(items);
					return;
				}

				if (this._hovering && !cancellable.is_cancelled()) {
					this._stagedItems = items;
					const preview = items.length > 1
						? `${this._labelOf(items[0])} (+${items.length - 1})`
						: this._labelOf(items[0]);

					this._onDropPreview?.(preview);
				}
			}
		);
	}

	pasteFromClipboard() {
		const clipboard = St.Clipboard.get_default();
		const selection = global.display?.get_selection?.();
		const mimes = selection?.get_mimetypes?.(Meta.SelectionType.SELECTION_CLIPBOARD) ?? [];

		if (selection && mimes.includes('text/uri-list')) {
			const stream = Gio.MemoryOutputStream.new_resizable();

			selection.transfer_async(
				Meta.SelectionType.SELECTION_CLIPBOARD,
				'text/uri-list',
				MAX_DROP_BYTES,
				stream,
				this._cancellable,
				(source, result) => {
					let bytes = null;

					try {
						source.transfer_finish(result);
						bytes = stream.steal_as_bytes();
					} catch {
						return;
					} finally {
						try {
							stream.close(null);
						} catch {
							// Already closed.
						}
					}

					const items = this._parsePayload('text/uri-list', bytes);

					if (items.length) {
						this._commitItems(items);
					}
				}
			);
			return;
		}

		clipboard.get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
			if (text) {
				this.addManual(text);
			}
		});
	}

	addManual(value) {
		const text = String(value ?? '').trim();

		if (!text) {
			return false;
		}

		const isUri = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text);
		const added = this._store.add(isUri ? { uri: text } : { text });

		if (added) {
			this._onShelfChanged?.(this._store);
		}

		return Boolean(added);
	}

	copyItem(item) {
		const clipboard = St.Clipboard.get_default();

		if (item.uri && item.kind !== 'link') {
			const bytes = GLib.Bytes.new(`${item.uri}\r\n`);

			clipboard.set_content(St.ClipboardType.CLIPBOARD, 'text/uri-list', bytes);
		} else {
			clipboard.set_text(St.ClipboardType.CLIPBOARD, item.text ?? item.uri ?? '');
		}
	}

	copyAll() {
		const clipboard = St.Clipboard.get_default();
		const uriList = this._store.toUriList();

		if (uriList) {
			clipboard.set_content(St.ClipboardType.CLIPBOARD, 'text/uri-list', GLib.Bytes.new(`${uriList}\r\n`));
		} else {
			const plain = this._store.toPlainText();

			if (plain) {
				clipboard.set_text(St.ClipboardType.CLIPBOARD, plain);
			}
		}
	}

	openItem(item) {
		if (!item?.uri) {
			return;
		}

		Gio.AppInfo.launch_default_for_uri_async(item.uri, null, null, null);
	}

	removeItem(id) {
		if (this._store.remove(id)) {
			this._onShelfChanged?.(this._store);
		}
	}

	clear() {
		if (this._store.count > 0) {
			this._store.clear();
			this._onShelfChanged?.(this._store);
		}
	}

	destroy() {
		this._clearDragFailsafe();
		this._cancelPeek();
		this._cancellable?.cancel();
		this._dnd?.disconnectObject(this);
		this._dnd = null;
		this._store.clear();
		this._dragging = false;
		this._hovering = false;
	}
}
