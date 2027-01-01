// Native GNOME Shell plugins for Meniscus Link (zero GTK3, zero external daemon).
// Uses Shell's own Wayland clipboard, Clutter virtual input, Gvc mixer, Players (MPRIS),
// MessageTray, UPower D-Bus, and Gio SFTP mounting.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gvc from 'gi://Gvc';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import { getMixerControl } from 'resource:///org/gnome/shell/ui/status/volume.js';

import {
	SPECIAL_KEY_TO_KEYVAL,
	batteryIconName,
	deviceIconName,
	extractMatchingKnownHostPorts,
	findSingleUrl,
	isSafeAutoOpenUrl,
	parseCommandsJson,
	sanitizeFilename,
	uniqueFilePath,
} from './linkData.js';
import { mountEnclosingVolume, subprocessWaitCheck, unmountMount } from './linkProtocol.js';
import { Players } from './players.js';

const UPOWER_BUS = 'org.freedesktop.UPower';
const UPOWER_DISPLAY_PATH = '/org/freedesktop/UPower/devices/DisplayDevice';
const DBUS_PROPS = 'org.freedesktop.DBus.Properties';
const FILE_MANAGER_BUS = 'org.freedesktop.FileManager1';
const FILE_MANAGER_PATH = '/org/freedesktop/FileManager1';
const MAX_FORWARD_NOTIF_LEN = 256;

const QuickReplyDialog = GObject.registerClass(
	class GlassLinkQuickReplyDialog extends ModalDialog.ModalDialog {
		_init(deviceName, appName, title, onSend) {
			super._init({ styleClass: 'glass-link-reply-dialog' });

			const box = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, style_class: 'glass-link-reply-body' });

			box.add_child(new St.Label({
				text: appName ? `${appName} · ${deviceName}` : deviceName,
				style_class: 'glass-link-reply-subtitle',
			}));
			box.add_child(new St.Label({
				text: title || 'Reply to notification',
				style_class: 'glass-link-reply-title',
			}));

			this._entry = new St.Entry({
				hint_text: 'Type your reply…',
				style_class: 'glass-link-reply-entry',
				can_focus: true,
			});
			this._entry.clutter_text.connect('activate', () => this._submit());
			box.add_child(this._entry);

			this.contentLayout.add_child(box);
			this._onSend = onSend;

			this.setButtons([
				{ label: 'Cancel', action: () => this.close(), key: Clutter.KEY_Escape },
				{ label: 'Send Reply', action: () => this._submit(), default: true },
			]);
			this.setInitialKeyFocus(this._entry);
		}

		_submit() {
			const text = this._entry.get_text().trim();

			if (text) {
				this._onSend?.(text);
			}

			this.close();
		}
	}
);

function getReceiveDir(settings) {
	let dir = settings?.get_string('link-receive-dir')?.trim() ?? '';

	if (!dir) {
		const downloads = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD);
		const home = GLib.get_home_dir();

		dir = downloads && downloads !== home ? downloads : GLib.build_filenamev([home, 'Downloads']);
	}

	GLib.mkdir_with_parents(dir, 0o755);
	return dir;
}

function showInFolder(path) {
	const uri = path.startsWith('file://') ? path : `file://${encodeURI(path)}`;

	Gio.DBus.session.call(
		FILE_MANAGER_BUS,
		FILE_MANAGER_PATH,
		FILE_MANAGER_BUS,
		'ShowItems',
		new GLib.Variant('(ass)', [[uri], '']),
		null,
		Gio.DBusCallFlags.NONE,
		3000,
		null,
		null
	);
}

function openUri(uri) {
	const target = uri.includes('://') ? uri : `file://${encodeURI(uri)}`;

	try {
		Gio.AppInfo.launch_default_for_uri_async(target, null, null, null);
	} catch {}
}

export class LinkPlugins {
	/**
	 * @param {object} opts
	 * @param {import('./linkProtocol.js').LinkEngine} opts.engine
	 * @param {Gio.Settings} opts.settings
	 * @param {(event: object) => void} opts.showIslandEvent
	 * @param {() => void} opts.onStateChanged
	 */
	constructor({ engine, settings, showIslandEvent, onStateChanged }) {
		this._engine = engine;
		this._settings = settings;
		this._showIslandEvent = showIslandEvent ?? (() => {});
		this._onStateChanged = onStateChanged ?? (() => {});

		this._sources = new Map(); // deviceId -> MessageTray.Source
		this._phoneNotifs = new Map(); // `${deviceId}|${notifId}` -> MessageTray.Notification
		this._batteryAlerted = new Map(); // deviceId -> { low, full }
		this._sftpMounts = new Map(); // deviceId -> Gio.Mount
		this._sftpPendingOpen = new Map(); // deviceId -> boolean
		this._sftpMounting = new Set();
		this._ringSoundCancel = null;
		this._ringTimerId = 0;

		// Clipboard state (echo-loop prevention).
		this._lastClipboardText = null;
		this._lastClipboardTs = 0;
		this._selection = null;
		this._clipboardOwnerId = 0;

		// Lazy virtual input devices (created on first incoming remote input packet).
		this._virtualPointer = null;
		this._virtualKeyboard = null;

		// Lazy MPRIS Players & mixer refs.
		this._players = null;
		this._mixer = null;
		this._callSaved = null; // { muted, volume, pausedPlayers }
		this._sinkCache = new Map(); // streamId -> { name, description, muted, volume, maxVolume }

		// Local battery UPower cache.
		this._localBattery = { percentage: -1, charging: false };
		this._upowerSubId = 0;

		// Desktop->Phone notification forwarding.
		this._trayAddedId = 0;

		// Volume monitor for SFTP mount tracking.
		this._volumeMonitor = null;
		this._mountAddedId = 0;
		this._mountRemovedId = 0;

		// Track settings changes cleanly.
		this._settingsId = 0;

		// Active reply dialog reference.
		this._replyDialog = null;

		this._initClipboard();
		this._initUPower();
		this._initVolumeMonitor();
		this._initTrayForwarding();
		this._initSettingsWatch();
	}

	updateSettings(settings) {
		if (this._settings === settings) {
			return;
		}

		if (this._settingsId && this._settings) {
			try {
				this._settings.disconnect(this._settingsId);
			} catch {}
			this._settingsId = 0;
		}

		this._settings = settings;
		this._initSettingsWatch();
	}

	updateIslandCallback(fn) {
		this._showIslandEvent = fn ?? (() => {});
	}

	_initSettingsWatch() {
		if (!this._settings) {
			return;
		}

		this._settingsId = this._settings.connect('changed', (_s, key) => {
			if (!key.startsWith('link-')) {
				return;
			}

			if (key === 'link-commands') {
				for (const dev of this._connectedPairedDevices()) {
					this._sendCommandList(dev);
				}
			} else if (key === 'link-remote-input') {
				for (const dev of this._connectedPairedDevices()) {
					this._sendKeyboardState(dev);
				}

				if (!this._settings.get_boolean('link-remote-input')) {
					this._releaseVirtualDevices();
				}
			} else if (key === 'link-media-remote') {
				this._syncMediaWatcher();
			} else if (key === 'link-system-volume') {
				this._syncMixerWatcher();
			}
		});
	}

	_connectedPairedDevices() {
		return this._engine.listDevices()
			.filter(d => d.connected && d.paired)
			.map(d => this._engine.getDevice(d.id))
			.filter(Boolean);
	}

	// ---- Lifecycle callbacks from LinkEngine ----

	onConnectionChanged(dev, connected) {
		if (!connected) {
			this._unmountDeviceQuietly(dev.id);
			this._syncMediaWatcher();
			this._syncMixerWatcher();
			return;
		}

		if (dev.paired) {
			this._onDeviceReady(dev);
		}
	}

	onPairChanged(dev, paired) {
		if (paired && dev.connected) {
			this._onDeviceReady(dev);
		} else if (!paired) {
			this._unmountDeviceQuietly(dev.id);
			this._clearDeviceNotifications(dev.id);
			this._syncMediaWatcher();
			this._syncMixerWatcher();
		}
	}

	onPairRequest(dev, verificationKey) {
		const useIsland = this._settings?.get_boolean('link-island-alerts');

		if (useIsland) {
			this._showIslandEvent({
				key: `link:pair:${dev.id}`,
				category: 'device',
				state: 'connected',
				title: `Pair with ${dev.name}?`,
				subtitle: `Code: ${verificationKey || 'Verify'}`,
				iconName: 'channel-insecure-symbolic',
				durationMs: 28000,
				actions: [
					{ id: 'accept', label: 'Accept', iconName: 'object-select-symbolic', run: () => this._engine.acceptPair(dev.id) },
					{ id: 'reject', label: 'Reject', iconName: 'window-close-symbolic', run: () => this._engine.rejectPair(dev.id) },
				],
			});
		}

		this._notify(dev, {
			id: `pair-${dev.id}`,
			title: `Pair request from ${dev.name}`,
			body: verificationKey ? `Verification key: ${verificationKey}` : 'Confirm pairing on both devices',
			iconName: 'channel-insecure-symbolic',
			urgent: true,
			actions: [
				{ label: 'Reject', run: () => this._engine.rejectPair(dev.id) },
				{ label: 'Accept', run: () => this._engine.acceptPair(dev.id) },
			],
		});
	}

	_onDeviceReady(dev) {
		this._syncMediaWatcher();
		this._syncMixerWatcher();

		// Request battery & cellular status.
		this._engine.sendPacket(dev.id, { type: 'kdeconnect.battery.request', body: {} });
		this._engine.sendPacket(dev.id, { type: 'kdeconnect.connectivity_report.request', body: {} });
		this._sendLocalBattery(dev);

		// Request active notifications.
		if (this._settings?.get_boolean('link-notifications')) {
			this._engine.sendPacket(dev.id, {
				type: 'kdeconnect.notification.request',
				body: { request: true },
			});
		}

		// Sync clipboard timestamp on connect.
		if (this._settings?.get_boolean('link-clipboard-send') && this._lastClipboardText) {
			this._engine.sendPacket(dev.id, {
				type: 'kdeconnect.clipboard.connect',
				body: {
					content: this._lastClipboardText,
					timestamp: this._lastClipboardTs || Date.now(),
				},
			});
		}

		// Exchange custom commands.
		this._sendCommandList(dev);
		this._engine.sendPacket(dev.id, {
			type: 'kdeconnect.runcommand.request',
			body: { requestCommandList: true },
		});

		// Remote keyboard state.
		this._sendKeyboardState(dev);

		// MPRIS player lists.
		if (this._settings?.get_boolean('link-media-remote')) {
			this._sendPlayerList(dev);
			this._engine.sendPacket(dev.id, {
				type: 'kdeconnect.mpris.request',
				body: { requestPlayerList: true },
			});
		}

		// Optional SFTP auto-mount.
		if (this._settings?.get_boolean('link-sftp-automount')) {
			this.mountSftp(dev.id, false);
		}
	}

	handlePacket(dev, packet) {
		switch (packet.type) {
		case 'kdeconnect.battery':
			this._handleBattery(dev, packet.body);
			break;
		case 'kdeconnect.battery.request':
			this._sendLocalBattery(dev);
			break;
		case 'kdeconnect.connectivity_report':
			this._handleConnectivity(dev, packet.body);
			break;
		case 'kdeconnect.clipboard':
		case 'kdeconnect.clipboard.connect':
			this._handleClipboard(packet);
			break;
		case 'kdeconnect.share.request':
			this._handleShare(dev, packet);
			break;
		case 'kdeconnect.notification':
			this._handleNotification(dev, packet.body);
			break;
		case 'kdeconnect.notification.request':
			break;
		case 'kdeconnect.sftp':
			this._handleSftpResponse(dev, packet.body);
			break;
		case 'kdeconnect.findmyphone.request':
			this._handleFindMyPhone(dev);
			break;
		case 'kdeconnect.ping':
			this._handlePing(dev, packet.body);
			break;
		case 'kdeconnect.telephony':
			this._handleTelephony(dev, packet.body);
			break;
		case 'kdeconnect.mpris':
			this._handleRemoteMpris(dev, packet.body);
			break;
		case 'kdeconnect.mpris.request':
			this._handleMprisRequest(dev, packet.body);
			break;
		case 'kdeconnect.systemvolume.request':
			this._handleSystemVolumeRequest(dev, packet.body);
			break;
		case 'kdeconnect.mousepad.request':
			this._handleMousepadRequest(dev, packet.body);
			break;
		case 'kdeconnect.presenter':
			this._handlePresenter(packet.body);
			break;
		case 'kdeconnect.runcommand':
			this._handleRemoteCommands(dev, packet.body);
			break;
		case 'kdeconnect.runcommand.request':
			this._handleRunCommandRequest(dev, packet.body);
			break;
		default:
			break;
		}
	}

	onTransferProgress(info) {
		if (!this._settings?.get_boolean('link-island-alerts')) {
			return;
		}

		const verb = info.direction === 'send' ? 'Sending to' : 'Receiving from';
		const pct = Math.round((info.progress ?? 0) * 100);

		if (info.error) {
			this._showIslandEvent({
				key: `link:xfer:${info.id}`,
				category: 'device',
				state: 'disconnected',
				title: `Transfer failed`,
				subtitle: info.filename || info.deviceName,
				iconName: 'dialog-error-symbolic',
				durationMs: 4000,
				actions: [],
			});
			return;
		}

		if (info.done) {
			const actions = [];

			if (info.direction === 'receive' && info.path) {
				actions.push({ id: 'open', label: 'Open', iconName: 'document-open-symbolic', run: () => openUri(info.path) });
				actions.push({ id: 'folder', label: 'Folder', iconName: 'folder-open-symbolic', run: () => showInFolder(info.path) });
			}

			this._showIslandEvent({
				key: `link:xfer:${info.id}`,
				category: 'device',
				state: 'connected',
				title: info.direction === 'send' ? `Sent ${info.filename}` : `Received ${info.filename}`,
				subtitle: info.deviceName,
				iconName: info.direction === 'send' ? 'document-send-symbolic' : 'folder-download-symbolic',
				durationMs: 4500,
				actions,
			});
			return;
		}

		// Throttle mid-transfer Island updates to key steps so UI stays ultra light.
		if (pct === 0 || pct % 10 === 0) {
			this._showIslandEvent({
				key: `link:xfer:${info.id}`,
				category: 'osd',
				state: 'connected',
				title: `${info.filename} · ${pct}%`,
				subtitle: `${verb} ${info.deviceName}`,
				iconName: info.direction === 'send' ? 'document-send-symbolic' : 'folder-download-symbolic',
				level: info.progress ?? 0,
				maxLevel: 1,
				durationMs: 2500,
				actions: [],
			});
		}
	}

	// ---- 1. Battery & Connectivity ----

	_initUPower() {
		try {
			this._readLocalBattery();
			this._upowerSubId = Gio.DBus.system.signal_subscribe(
				UPOWER_BUS,
				DBUS_PROPS,
				'PropertiesChanged',
				UPOWER_DISPLAY_PATH,
				null,
				Gio.DBusSignalFlags.NONE,
				() => this._readLocalBattery()
			);
		} catch {}
	}

	_readLocalBattery() {
		Gio.DBus.system.call(
			UPOWER_BUS,
			UPOWER_DISPLAY_PATH,
			DBUS_PROPS,
			'GetAll',
			new GLib.Variant('(s)', ['org.freedesktop.UPower.Device']),
			null,
			Gio.DBusCallFlags.NONE,
			2000,
			null,
			(conn, res) => {
				try {
					const [props] = conn.call_finish(res).deepUnpack();
					const present = Boolean(props.IsPresent?.deepUnpack?.());
					const pct = present ? Math.round(Number(props.Percentage?.deepUnpack?.() ?? -1)) : -1;
					const state = Number(props.State?.deepUnpack?.() ?? 0);
					const charging = state === 1 || state === 4; // charging / fully-charged

					if (pct !== this._localBattery.percentage || charging !== this._localBattery.charging) {
						this._localBattery = { percentage: pct, charging };
						for (const dev of this._connectedPairedDevices()) {
							this._sendLocalBattery(dev);
						}
					}
				} catch {}
			}
		);
	}

	_sendLocalBattery(dev) {
		if (this._localBattery.percentage < 0) {
			return;
		}

		const thresholdEvent = !this._localBattery.charging && this._localBattery.percentage <= 15 ? 1 : 0;

		this._engine.sendPacket(dev.id, {
			type: 'kdeconnect.battery',
			body: {
				currentCharge: this._localBattery.percentage,
				isCharging: this._localBattery.charging,
				thresholdEvent,
			},
		});
	}

	_handleBattery(dev, body) {
		const level = Number.isFinite(body.currentCharge) ? Math.max(-1, Math.min(100, Math.round(body.currentCharge))) : -1;
		const charging = Boolean(body.isCharging);

		dev.battery = level;
		dev.charging = charging;
		this._engine.notifyStateChanged();
		this._onStateChanged();

		const alerted = this._batteryAlerted.get(dev.id) ?? { low: false, full: false };

		if (level >= 0 && !charging && level <= 15 && !alerted.low) {
			alerted.low = true;
			this._notify(dev, {
				id: 'battery-low',
				title: `${dev.name} battery low (${level}%)`,
				body: 'Connect your charger soon.',
				iconName: batteryIconName(level, false),
			});
		} else if (charging || level >= 25) {
			alerted.low = false;
		}

		if (level >= 100 && charging && !alerted.full) {
			alerted.full = true;
			this._notify(dev, {
				id: 'battery-full',
				title: `${dev.name} fully charged`,
				body: 'Battery is at 100%.',
				iconName: batteryIconName(100, true),
			});
		} else if (level < 95) {
			alerted.full = false;
		}

		this._batteryAlerted.set(dev.id, alerted);
	}

	_handleConnectivity(dev, body) {
		const map = body.signalStrengths;

		if (!map || typeof map !== 'object') {
			return;
		}

		const subs = Object.keys(map).sort((a, b) => Number(a) - Number(b));

		if (subs.length === 0) {
			return;
		}

		const entry = map[subs[0]];

		if (entry && typeof entry === 'object') {
			dev.networkType = typeof entry.networkType === 'string' ? entry.networkType : '';
			dev.signalStrength = Number.isFinite(entry.signalStrength) ? entry.signalStrength : -1;
			this._engine.notifyStateChanged();
			this._onStateChanged();
		}
	}

	// ---- 2. Native Wayland Two-Way Clipboard ----

	_initClipboard() {
		try {
			this._selection = global.display?.get_selection?.() ?? null;
			this._clipboardOwnerId = this._selection?.connect('owner-changed', (_sel, type) => {
				if (type !== Meta.SelectionType.SELECTION_CLIPBOARD) {
					return;
				}

				this._readLocalClipboard();
			}) ?? 0;
		} catch {}
	}

	_readLocalClipboard() {
		if (!this._settings?.get_boolean('link-clipboard-send')) {
			return;
		}

		St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clip, text) => {
			if (typeof text !== 'string' || !text || text === this._lastClipboardText) {
				return;
			}

			this._lastClipboardText = text;
			this._lastClipboardTs = Date.now();

			for (const dev of this._connectedPairedDevices()) {
				this._engine.sendPacket(dev.id, {
					type: 'kdeconnect.clipboard',
					body: { content: text },
				});
			}
		});
	}

	_handleClipboard(packet) {
		if (!this._settings?.get_boolean('link-clipboard-receive')) {
			return;
		}

		const content = packet.body?.content;

		if (typeof content !== 'string') {
			return;
		}

		if (packet.type === 'kdeconnect.clipboard.connect') {
			const ts = Number(packet.body.timestamp) || 0;

			if (ts <= this._lastClipboardTs) {
				return;
			}
		}

		if (content === this._lastClipboardText) {
			return;
		}

		this._lastClipboardText = content;
		this._lastClipboardTs = Date.now();
		St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, content);
	}

	pushClipboard(deviceId, explicitText = null) {
		const dev = this._engine.getDevice(deviceId);

		if (!dev || !dev.connected || !dev.paired) {
			return Promise.resolve(false);
		}

		if (typeof explicitText === 'string' && explicitText.length > 0) {
			return this._engine.sendPacket(deviceId, {
				type: 'kdeconnect.clipboard',
				body: { content: explicitText },
			});
		}

		return new Promise(resolve => {
			St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clip, text) => {
				if (typeof text !== 'string' || !text) {
					resolve(false);
					return;
				}

				this._lastClipboardText = text;
				this._lastClipboardTs = Date.now();
				this._engine.sendPacket(deviceId, {
					type: 'kdeconnect.clipboard',
					body: { content: text },
				}).then(resolve);
			});
		});
	}

	// ---- 3. Share (Files, URLs, Text) ----

	async _handleShare(dev, packet) {
		const { filename, text, url } = packet.body ?? {};

		if (typeof filename === 'string' && filename.length > 0) {
			const dir = getReceiveDir(this._settings);
			const safe = sanitizeFilename(filename);
			const destPath = uniqueFilePath(dir, safe, p => GLib.file_test(p, GLib.FileTest.EXISTS));
			const destFile = Gio.File.new_for_path(destPath);

			try {
				await this._engine.receivePayload(dev, packet, destFile);
				this._notify(dev, {
					id: `file-${Date.now()}`,
					title: `Received from ${dev.name}`,
					body: GLib.path_get_basename(destPath),
					iconName: 'folder-download-symbolic',
					actions: [
						{ label: 'Show in Folder', run: () => showInFolder(destPath) },
						{ label: 'Open', run: () => openUri(destPath) },
					],
				});
			} catch (error) {
				this._notify(dev, {
					id: `file-err-${Date.now()}`,
					title: `Transfer failed (${dev.name})`,
					body: error.message,
					iconName: 'dialog-error-symbolic',
				});
			}

			return;
		}

		const targetUrl = typeof url === 'string' && url.trim()
			? url.trim()
			: findSingleUrl(text);

		if (targetUrl && isSafeAutoOpenUrl(targetUrl) && this._settings?.get_boolean('link-auto-open-urls')) {
			openUri(targetUrl);
			this._notify(dev, {
				id: `url-${Date.now()}`,
				title: `Opened link from ${dev.name}`,
				body: targetUrl,
				iconName: 'web-browser-symbolic',
			});
			return;
		}

		const sharedText = typeof text === 'string' ? text : (typeof url === 'string' ? url : '');

		if (sharedText) {
			this._notify(dev, {
				id: `text-${Date.now()}`,
				title: `Shared text from ${dev.name}`,
				body: sharedText.slice(0, 240),
				iconName: 'edit-copy-symbolic',
				actions: [
					{
						label: 'Copy',
						run: () => {
							this._lastClipboardText = sharedText;
							this._lastClipboardTs = Date.now();
							St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, sharedText);
						},
					},
				],
			});
		}
	}

	sendText(deviceId, text) {
		if (typeof text !== 'string' || !text.trim()) {
			return Promise.resolve(false);
		}

		return this._engine.sendPacket(deviceId, {
			type: 'kdeconnect.share.request',
			body: { text },
		});
	}

	sendUrl(deviceId, url) {
		if (typeof url !== 'string' || !url.trim()) {
			return Promise.resolve(false);
		}

		return this._engine.sendPacket(deviceId, {
			type: 'kdeconnect.share.request',
			body: { url: url.trim() },
		});
	}

	// ---- 4. Phone Notifications (2-Way + Quick Reply) ----

	_handleNotification(dev, body) {
		if (!this._settings?.get_boolean('link-notifications')) {
			return;
		}

		const notifId = String(body.id ?? '');

		if (!notifId) {
			return;
		}

		const key = `${dev.id}|${notifId}`;

		if (body.isCancel) {
			const existing = this._phoneNotifs.get(key);

			this._phoneNotifs.delete(key);
			existing?.destroy?.();
			return;
		}

		if (body.silent && !body.title && !body.text) {
			return;
		}

		const appName = typeof body.appName === 'string' ? body.appName : dev.name;
		const title = typeof body.title === 'string' && body.title ? body.title : appName;
		const text = typeof body.text === 'string' ? body.text : (typeof body.ticker === 'string' ? body.ticker : '');
		const replyId = typeof body.requestReplyId === 'string' ? body.requestReplyId : '';
		const rawActions = Array.isArray(body.actions) ? body.actions.slice(0, 3) : [];
		const actions = [];

		if (replyId) {
			actions.push({
				label: 'Reply',
				iconName: 'mail-reply-sender-symbolic',
				run: () => this._openQuickReply(dev, appName, title, replyId),
			});
		}

		for (const actionLabel of rawActions) {
			if (typeof actionLabel === 'string' && actionLabel.trim()) {
				actions.push({
					label: actionLabel,
					iconName: 'go-next-symbolic',
					run: () => this._engine.sendPacket(dev.id, {
						type: 'kdeconnect.notification.action',
						body: { key: notifId, action: actionLabel },
					}),
				});
			}
		}

		if (this._settings?.get_boolean('link-island-alerts') && !body.silent) {
			this._showIslandEvent({
				key: `link:notif:${key}`,
				category: 'notification',
				state: 'connected',
				title,
				subtitle: `${appName} · ${dev.name}`,
				body: text,
				iconName: deviceIconName(dev.type),
				durationMs: 5500,
				actions: actions.slice(0, 2).map((a, idx) => ({ id: `a${idx}`, ...a })),
			});
		}

		const notif = this._notify(dev, {
			id: `pnotif-${notifId}`,
			title: appName !== title ? `${title} (${appName})` : title,
			body: text,
			iconName: deviceIconName(dev.type),
			actions,
			onDestroy: () => {
				if (this._phoneNotifs.get(key) === notif) {
					this._phoneNotifs.delete(key);
				}

				if (body.isClearable) {
					this._engine.sendPacket(dev.id, {
						type: 'kdeconnect.notification.request',
						body: { cancel: notifId },
					});
				}
			},
		});

		if (notif) {
			this._phoneNotifs.set(key, notif);
		}
	}

	_openQuickReply(dev, appName, title, replyId) {
		this._replyDialog?.close?.();
		this._replyDialog = new QuickReplyDialog(dev.name, appName, title, message => {
			this._engine.sendPacket(dev.id, {
				type: 'kdeconnect.notification.reply',
				body: {
					requestReplyId: replyId,
					message,
				},
			});
		});
		this._replyDialog.connect('closed', () => {
			this._replyDialog = null;
		});
		this._replyDialog.open();
	}

	_initTrayForwarding() {
		try {
			this._trayAddedId = Main.messageTray.connect('source-added', (_tray, source) => {
				if (!this._settings?.get_boolean('link-send-notifications')) {
					return;
				}

				const sourceTitle = source?.title ?? '';

				if (sourceTitle.startsWith('Meniscus Link')) {
					return;
				}

				source.connectObject?.('notification-added', (_src, notif) => {
					if (!this._settings?.get_boolean('link-send-notifications')) {
						return;
					}

					const connected = this._connectedPairedDevices();

					if (connected.length === 0) {
						return;
					}

					const payload = {
						type: 'kdeconnect.notification',
						body: {
							id: `desktop-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
							appName: String(sourceTitle || 'Desktop').slice(0, 64),
							title: String(notif?.title ?? '').slice(0, MAX_FORWARD_NOTIF_LEN),
							text: String(notif?.body ?? '').slice(0, MAX_FORWARD_NOTIF_LEN),
							isClearable: true,
							silent: false,
						},
					};

					for (const dev of connected) {
						this._engine.sendPacket(dev.id, payload);
					}
				}, this);
			});
		} catch {}
	}

	// ---- 5. SFTP Mount / Browse ----

	_initVolumeMonitor() {
		try {
			this._volumeMonitor = Gio.VolumeMonitor.get();
			this._mountAddedId = this._volumeMonitor.connect('mount-added', (_m, mount) => {
				this._matchMountToDevice(mount);
			});
			this._mountRemovedId = this._volumeMonitor.connect('mount-removed', (_m, mount) => {
				for (const [id, existing] of this._sftpMounts) {
					if (existing === mount) {
						this._sftpMounts.delete(id);
						const dev = this._engine.getDevice(id);

						if (dev) {
							dev.sftpMounted = false;
							dev.sftpUri = '';
							this._engine.notifyStateChanged();
							this._onStateChanged();
						}
					}
				}
			});
		} catch {}
	}

	_matchMountToDevice(mount) {
		const uri = mount.get_root()?.get_uri?.() ?? '';

		for (const dev of this._connectedPairedDevices()) {
			if (!dev.host) {
				continue;
			}

			const regex = new RegExp(`^sftp://(\\[?${dev.host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]?):(1739|17[4-5][0-9]|176[0-4])`);

			if (regex.test(uri)) {
				this._sftpMounts.set(dev.id, mount);
				dev.sftpMounted = true;
				dev.sftpUri = uri;
				this._engine.notifyStateChanged();
				this._onStateChanged();
				return dev;
			}
		}

		return null;
	}

	mountSftp(deviceId, openInFiles = true) {
		const dev = this._engine.getDevice(deviceId);

		if (!dev || !dev.connected || !dev.paired) {
			return false;
		}

		const existing = this._sftpMounts.get(deviceId);

		if (existing) {
			if (openInFiles) {
				openUri(existing.get_root().get_uri());
			}

			return true;
		}

		this._sftpPendingOpen.set(deviceId, Boolean(openInFiles));
		this._engine.sendPacket(deviceId, {
			type: 'kdeconnect.sftp.request',
			body: { startBrowsing: true },
		});
		return true;
	}

	async _handleSftpResponse(dev, body) {
		if (body.errorMessage) {
			this._sftpPendingOpen.delete(dev.id);
			this._notify(dev, {
				id: 'sftp-error',
				title: `${dev.name} storage unavailable`,
				body: String(body.errorMessage),
				iconName: 'dialog-error-symbolic',
			});
			return;
		}

		if (this._sftpMounting.has(dev.id) || !body.port) {
			return;
		}

		this._sftpMounting.add(dev.id);
		const shouldOpen = Boolean(this._sftpPendingOpen.get(dev.id));

		this._sftpPendingOpen.delete(dev.id);

		try {
			await this._sshAddKey();

			const op = new Gio.MountOperation({
				username: body.user || null,
				password: body.password || null,
				password_save: Gio.PasswordSave.NEVER,
			});

			op.connect('ask-question', o => o.reply(Gio.MountOperationResult.HANDLED));
			op.connect('ask-password', o => o.reply(Gio.MountOperationResult.HANDLED));

			const hostLiteral = dev.host.includes(':') ? `[${dev.host}]` : dev.host;
			const uri = `sftp://${hostLiteral}:${body.port}/`;
			const file = Gio.File.new_for_uri(uri);

			await mountEnclosingVolume(file, op, null);
			dev.sftpMounted = true;
			dev.sftpUri = uri;
			this._engine.notifyStateChanged();
			this._onStateChanged();

			if (shouldOpen) {
				openUri(uri);
			}
		} catch (error) {
			if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.ALREADY_MOUNTED)) {
				const hostLiteral = dev.host.includes(':') ? `[${dev.host}]` : dev.host;
				const uri = `sftp://${hostLiteral}:${body.port}/`;

				dev.sftpMounted = true;
				dev.sftpUri = uri;
				this._engine.notifyStateChanged();
				this._onStateChanged();
				if (shouldOpen) {
					openUri(uri);
				}
				return;
			}

			this._removeStaleHostKeys(dev.host, Number(body.port) || 0);
			this._notify(dev, {
				id: 'sftp-fail',
				title: `Could not mount ${dev.name}`,
				body: error.message,
				iconName: 'dialog-error-symbolic',
			});
		} finally {
			this._sftpMounting.delete(dev.id);
		}
	}

	async _sshAddKey() {
		const bin = GLib.find_program_in_path('ssh-add');

		if (!bin || !GLib.file_test(this._engine.keyPath, GLib.FileTest.EXISTS)) {
			return;
		}

		try {
			const proc = new Gio.Subprocess({
				argv: [bin, this._engine.keyPath],
				flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
			});

			proc.init(null);
			await subprocessWaitCheck(proc, null);
		} catch {}
	}

	async _removeStaleHostKeys(host, failedPort = 0) {
		const bin = GLib.find_program_in_path('ssh-keygen');

		if (!bin || !host) {
			return;
		}

		const knownHostsPath = GLib.build_filenamev([GLib.get_home_dir(), '.ssh', 'known_hosts']);
		let ports = [];

		if (GLib.file_test(knownHostsPath, GLib.FileTest.EXISTS)) {
			try {
				const [ok, bytes] = GLib.file_get_contents(knownHostsPath);

				if (ok && bytes) {
					const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);

					ports = extractMatchingKnownHostPorts(text, host, 1739, 1764, failedPort);
				}
			} catch {}
		}

		if (ports.length === 0 && Number.isInteger(failedPort) && failedPort >= 1 && failedPort <= 65535) {
			ports = [failedPort];
		}

		for (const port of ports) {
			try {
				const proc = new Gio.Subprocess({
					argv: [bin, '-R', `[${host}]:${port}`],
					flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
				});

				proc.init(null);
				await subprocessWaitCheck(proc, null);
			} catch {}
		}
	}

	unmountSftp(deviceId) {
		const mount = this._sftpMounts.get(deviceId);

		if (!mount) {
			return false;
		}

		unmountMount(mount, null).catch(() => {});
		this._sftpMounts.delete(deviceId);
		const dev = this._engine.getDevice(deviceId);

		if (dev) {
			dev.sftpMounted = false;
			dev.sftpUri = '';
			this._engine.notifyStateChanged();
			this._onStateChanged();
		}

		return true;
	}

	_unmountDeviceQuietly(deviceId) {
		if (this._sftpMounts.has(deviceId)) {
			this.unmountSftp(deviceId);
		}
	}

	// ---- 6. Find My Phone & Ping ----

	ring(deviceId) {
		return this._engine.sendPacket(deviceId, {
			type: 'kdeconnect.findmyphone.request',
			body: {},
		});
	}

	ping(deviceId, message = '') {
		const body = message ? { message } : {};

		return this._engine.sendPacket(deviceId, {
			type: 'kdeconnect.ping',
			body,
		});
	}

	_handlePing(dev, body) {
		const msg = typeof body?.message === 'string' && body.message ? body.message : 'Ping!';

		if (this._settings?.get_boolean('link-island-alerts')) {
			this._showIslandEvent({
				key: `link:ping:${dev.id}`,
				category: 'notification',
				state: 'connected',
				title: dev.name,
				subtitle: msg,
				iconName: deviceIconName(dev.type),
				durationMs: 3500,
				actions: [],
			});
		}

		this._notify(dev, {
			id: `ping-${Date.now()}`,
			title: dev.name,
			body: msg,
			iconName: deviceIconName(dev.type),
		});
	}

	_stopRinging() {
		if (this._ringTimerId) {
			GLib.source_remove(this._ringTimerId);
			this._ringTimerId = 0;
		}

		if (this._ringSoundCancel) {
			this._ringSoundCancel.cancel();
			this._ringSoundCancel = null;
		}
	}

	_handleFindMyPhone(dev) {
		if (this._ringTimerId) {
			this._stopRinging();
			return;
		}

		const playOnce = () => {
			try {
				this._ringSoundCancel?.cancel();
				this._ringSoundCancel = new Gio.Cancellable();
				global.display?.get_sound_player?.()?.play_from_theme(
					'phone-incoming-call',
					`Finding computer (${dev.name})`,
					this._ringSoundCancel
				);
			} catch {}
		};

		playOnce();
		this._ringTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
			playOnce();
			return GLib.SOURCE_CONTINUE;
		});

		this._showIslandEvent({
			key: `link:ring:${dev.id}`,
			category: 'device',
			state: 'connected',
			title: `Find My Device`,
			subtitle: `Triggered by ${dev.name}`,
			iconName: 'alarm-symbolic',
			durationMs: 25000,
			actions: [
				{ id: 'stop', label: 'Stop', iconName: 'media-playback-stop-symbolic', run: () => this._stopRinging() },
			],
		});

		this._notify(dev, {
			id: 'find-my-pc',
			title: `${dev.name} is ringing this computer`,
			body: 'Click Stop to silence the alert.',
			iconName: 'alarm-symbolic',
			urgent: true,
			actions: [{ label: 'Stop Ringing', run: () => this._stopRinging() }],
			onDestroy: () => this._stopRinging(),
		});
	}

	// ---- 7. Telephony Call Alerts ----

	_handleTelephony(dev, body) {
		const event = body.event;

		if (event !== 'ringing' && event !== 'talking') {
			return;
		}

		const sender = body.contactName || body.phoneNumber || 'Unknown caller';
		const key = `link:call:${dev.id}`;

		if (body.isCancel) {
			this._restoreCallMedia();
			return;
		}

		if (this._settings?.get_boolean('link-telephony-pause')) {
			this._applyCallMedia(event);
		}

		const subtitle = event === 'ringing' ? `Incoming call · ${dev.name}` : `Ongoing call · ${dev.name}`;
		const actions = event === 'ringing'
			? [{
				label: 'Mute Call',
				iconName: 'audio-volume-muted-symbolic',
				run: () => {
					this._engine.sendPacket(dev.id, { type: 'kdeconnect.telephony.request_mute', body: {} });
					this._restoreCallMedia();
				},
			}]
			: [];

		if (this._settings?.get_boolean('link-island-alerts')) {
			this._showIslandEvent({
				key,
				category: 'notification',
				state: 'connected',
				title: sender,
				subtitle,
				iconName: 'call-start-symbolic',
				durationMs: event === 'ringing' ? 25000 : 6000,
				actions: actions.map((a, i) => ({ id: `call${i}`, ...a })),
			});
		}

		this._notify(dev, {
			id: `call-${event}`,
			title: sender,
			body: subtitle,
			iconName: 'call-start-symbolic',
			urgent: event === 'ringing',
			actions,
		});
	}

	_applyCallMedia(event) {
		if (!this._callSaved) {
			const sink = getMixerControl()?.get_default_sink?.() ?? null;
			const pausedPlayers = [];

			if (this._players) {
				for (const player of this._players.list) {
					if (player.status === 'Playing') {
						try {
							player._playerProxy?.PauseRemote?.();
							pausedPlayers.push(player);
						} catch {}
					}
				}
			}

			this._callSaved = {
				sink,
				muted: sink?.is_muted ?? false,
				pausedPlayers,
			};

			if (event === 'ringing' && sink && !sink.is_muted) {
				sink.change_is_muted(true);
			}
		}
	}

	_restoreCallMedia() {
		if (!this._callSaved) {
			return;
		}

		const { sink, muted, pausedPlayers } = this._callSaved;

		this._callSaved = null;

		if (sink && sink.is_muted !== muted) {
			sink.change_is_muted(muted);
		}

		for (const player of pausedPlayers) {
			try {
				player._playerProxy?.PlayRemote?.();
			} catch {}
		}
	}

	// ---- 8. MPRIS Media Remote (Lazy) ----

	_syncMediaWatcher() {
		const needed = Boolean(this._settings?.get_boolean('link-media-remote'))
			&& this._connectedPairedDevices().length > 0;

		if (needed && !this._players) {
			try {
				this._players = new Players(() => {
					for (const dev of this._connectedPairedDevices()) {
						this._sendPlayerList(dev);
						this._sendActivePlayerState(dev);
					}
				});
			} catch (error) {
				console.warn(`meniscus-link: MPRIS unavailable: ${error.message}`);
			}
		} else if (!needed && this._players) {
			this._players.destroy();
			this._players = null;
		}
	}

	_sendPlayerList(dev) {
		if (!this._players) {
			return;
		}

		const names = this._players.list.map(p => p.source?.title).filter(Boolean);

		this._engine.sendPacket(dev.id, {
			type: 'kdeconnect.mpris',
			body: { playerList: names, supportAlbumArtPayload: false },
		});
	}

	_sendActivePlayerState(dev, requestedName = null) {
		if (!this._players) {
			return;
		}

		const target = requestedName
			? this._players.list.find(p => p.source?.title === requestedName)
			: this._players.current;

		if (!target) {
			return;
		}

		const name = target.source?.title ?? '';
		const track = this._players.track;

		this._engine.sendPacket(dev.id, {
			type: 'kdeconnect.mpris',
			body: {
				player: name,
				isPlaying: target.status === 'Playing',
				title: track.title,
				artist: track.artist,
				album: track.album,
				nowPlaying: track.artist ? `${track.artist} - ${track.title}` : track.title,
				length: Math.round((track.length || 0) * 1000),
				canPause: true,
				canPlay: true,
				canGoNext: true,
				canGoPrevious: true,
				canSeek: Boolean(this._players.canSeek),
			},
		});
	}

	_handleMprisRequest(dev, body) {
		if (!this._settings?.get_boolean('link-media-remote')) {
			return;
		}

		this._syncMediaWatcher();

		if (!this._players) {
			return;
		}

		if (body.requestPlayerList) {
			this._sendPlayerList(dev);
			return;
		}

		const player = body.player
			? this._players.list.find(p => p.source?.title === body.player)
			: this._players.current;

		if (!player) {
			this._sendPlayerList(dev);
			return;
		}

		const proxy = player._playerProxy;

		if (body.action && proxy) {
			switch (body.action) {
			case 'PlayPause':
				proxy.PlayPauseRemote?.();
				break;
			case 'Play':
				proxy.PlayRemote?.();
				break;
			case 'Pause':
				proxy.PauseRemote?.();
				break;
			case 'Next':
				proxy.NextRemote?.();
				break;
			case 'Previous':
				proxy.PreviousRemote?.();
				break;
			case 'Stop':
				proxy.StopRemote?.();
				break;
			default:
				break;
			}
		}

		if (typeof body.Seek === 'number' && proxy) {
			proxy.SeekRemote?.(body.Seek);
		}

		if (body.requestNowPlaying) {
			this._sendActivePlayerState(dev, body.player);
		}
	}

	_handleRemoteMpris(dev, body) {
		if (Array.isArray(body.playerList)) {
			const next = {};

			for (const name of body.playerList) {
				next[name] = dev.remotePlayers[name] ?? { name, isPlaying: false, nowPlaying: '' };
			}

			dev.remotePlayers = next;
			this._engine.notifyStateChanged();
			return;
		}

		if (typeof body.player === 'string' && body.player) {
			const prev = dev.remotePlayers[body.player] ?? { name: body.player };

			dev.remotePlayers[body.player] = {
				...prev,
				name: body.player,
				isPlaying: body.isPlaying ?? prev.isPlaying ?? false,
				nowPlaying: body.nowPlaying ?? body.title ?? prev.nowPlaying ?? '',
				artist: body.artist ?? prev.artist ?? '',
			};
			this._engine.notifyStateChanged();
		}
	}

	// ---- 9. System Volume Control (Gvc MixerControl) ----

	_syncMixerWatcher() {
		const needed = Boolean(this._settings?.get_boolean('link-system-volume'))
			&& this._connectedPairedDevices().length > 0;

		if (needed && !this._mixer) {
			try {
				this._mixer = getMixerControl();
				this._mixer?.connectObject?.(
					'stream-changed', (_m, id) => this._onSinkChanged(id),
					'output-added', () => this._broadcastSinks(),
					'output-removed', () => this._broadcastSinks(),
					this
				);
			} catch {}
		} else if (!needed && this._mixer) {
			this._mixer.disconnectObject?.(this);
			this._mixer = null;
			this._sinkCache.clear();
		}
	}

	_broadcastSinks() {
		for (const dev of this._connectedPairedDevices()) {
			this._sendSinkList(dev);
		}
	}

	_sendSinkList(dev) {
		if (!this._mixer) {
			return;
		}

		const maxVolume = this._mixer.get_vol_max_norm();
		const sinkList = (this._mixer.get_sinks?.() ?? []).map(sink => {
			const state = {
				name: sink.name,
				description: sink.display_name || sink.description || sink.name,
				muted: Boolean(sink.is_muted),
				volume: sink.volume,
				maxVolume,
			};

			this._sinkCache.set(sink.id, state);
			return state;
		});

		this._engine.sendPacket(dev.id, {
			type: 'kdeconnect.systemvolume',
			body: { sinkList },
		});
	}

	_onSinkChanged(id) {
		if (!this._mixer) {
			return;
		}

		const stream = this._mixer.lookup_stream_id?.(id);

		if (!stream || !(stream instanceof Gvc.MixerSink)) {
			return;
		}

		const prev = this._sinkCache.get(id);

		if (!prev || prev.volume === stream.volume && prev.muted === Boolean(stream.is_muted)) {
			return;
		}

		const next = {
			...prev,
			muted: Boolean(stream.is_muted),
			volume: stream.volume,
		};

		this._sinkCache.set(id, next);
		for (const dev of this._connectedPairedDevices()) {
			this._engine.sendPacket(dev.id, {
				type: 'kdeconnect.systemvolume',
				body: next,
			});
		}
	}

	_handleSystemVolumeRequest(dev, body) {
		if (!this._settings?.get_boolean('link-system-volume')) {
			return;
		}

		this._syncMixerWatcher();

		if (!this._mixer) {
			return;
		}

		if (body.requestSinks) {
			this._sendSinkList(dev);
			return;
		}

		if (!body.name) {
			return;
		}

		const sink = (this._mixer.get_sinks?.() ?? []).find(s => s.name === body.name);

		if (!sink) {
			this._sendSinkList(dev);
			return;
		}

		if (typeof body.muted === 'boolean') {
			sink.change_is_muted(body.muted);
		}

		if (typeof body.volume === 'number') {
			sink.volume = Math.max(0, Math.min(this._mixer.get_vol_max_norm() * 1.5, Math.round(body.volume)));
			sink.push_volume();
		}
	}

	// ---- 10. Native Wayland Remote Input & Presenter (Lazy Clutter VirtualInputDevice) ----

	_getSeat() {
		return global.stage?.get_context?.()?.get_backend?.()?.get_default_seat?.() ?? null;
	}

	_ensurePointer() {
		if (!this._virtualPointer) {
			this._virtualPointer = this._getSeat()?.create_virtual_device(Clutter.VirtualDeviceType.POINTER) ?? null;
		}

		return this._virtualPointer;
	}

	_ensureKeyboard() {
		if (!this._virtualKeyboard) {
			this._virtualKeyboard = this._getSeat()?.create_virtual_device(Clutter.VirtualDeviceType.KEYBOARD) ?? null;
		}

		return this._virtualKeyboard;
	}

	_releaseVirtualDevices() {
		this._virtualPointer = null;
		this._virtualKeyboard = null;
	}

	_sendKeyboardState(dev) {
		this._engine.sendPacket(dev.id, {
			type: 'kdeconnect.mousepad.keyboardstate',
			body: { state: Boolean(this._settings?.get_boolean('link-remote-input')) },
		});
	}

	_handlePresenter(body) {
		if (!this._settings?.get_boolean('link-remote-input')) {
			return;
		}

		if (typeof body.dx === 'number' && typeof body.dy === 'number') {
			const ptr = this._ensurePointer();

			ptr?.notify_relative_motion(GLib.get_monotonic_time(), body.dx * 1000, body.dy * 1000);
		}
	}

	_handleMousepadRequest(dev, body) {
		if (!this._settings?.get_boolean('link-remote-input')) {
			return;
		}

		const t = GLib.get_monotonic_time();

		if (body.scroll) {
			const ptr = this._ensurePointer();

			ptr?.notify_scroll_continuous(
				t,
				Number(body.dx) || 0,
				-(Number(body.dy) || 0),
				Clutter.ScrollSource.FINGER,
				0
			);
			return;
		}

		if (typeof body.dx === 'number' && typeof body.dy === 'number') {
			const ptr = this._ensurePointer();

			ptr?.notify_relative_motion(t, body.dx, body.dy);
			return;
		}

		const click = (btn, count = 1) => {
			const ptr = this._ensurePointer();

			if (!ptr) {
				return;
			}

			for (let i = 0; i < count; i++) {
				ptr.notify_button(t, btn, Clutter.ButtonState.PRESSED);
				ptr.notify_button(t, btn, Clutter.ButtonState.RELEASED);
			}
		};

		if (body.singleclick) {
			click(Clutter.BUTTON_PRIMARY, 1);
		} else if (body.doubleclick) {
			click(Clutter.BUTTON_PRIMARY, 2);
		} else if (body.middleclick) {
			click(Clutter.BUTTON_MIDDLE, 1);
		} else if (body.rightclick) {
			click(Clutter.BUTTON_SECONDARY, 1);
		} else if (body.singlehold) {
			this._ensurePointer()?.notify_button(t, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
		} else if (body.singlerelease) {
			this._ensurePointer()?.notify_button(t, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
		} else if (body.key || body.specialKey) {
			this._handleRemoteKey(dev, body, t);
		}
	}

	_handleRemoteKey(dev, body, timestamp) {
		if (body.key === '\u0000') {
			return;
		}

		const kbd = this._ensureKeyboard();

		if (!kbd) {
			return;
		}

		const mods = [];

		if (body.ctrl) {
			mods.push(Clutter.KEY_Control_L);
		}

		if (body.alt) {
			mods.push(Clutter.KEY_Alt_L);
		}

		if (body.shift) {
			mods.push(Clutter.KEY_Shift_L);
		}

		if (body.super) {
			mods.push(Clutter.KEY_Super_L);
		}

		let keyvals = [];

		if (typeof body.specialKey === 'number' && SPECIAL_KEY_TO_KEYVAL[body.specialKey]) {
			keyvals = [SPECIAL_KEY_TO_KEYVAL[body.specialKey]];
		} else if (typeof body.key === 'string' && body.key.length > 0) {
			for (const ch of body.key) {
				const cp = ch.codePointAt(0);
				const kv = Clutter.unicode_to_keysym(cp);

				if (kv) {
					keyvals.push(kv);
				}
			}
		}

		if (keyvals.length === 0) {
			return;
		}

		for (const m of mods) {
			kbd.notify_keyval(timestamp, m, Clutter.KeyState.PRESSED);
		}

		for (const kv of keyvals) {
			kbd.notify_keyval(timestamp, kv, Clutter.KeyState.PRESSED);
			kbd.notify_keyval(timestamp, kv, Clutter.KeyState.RELEASED);
		}

		for (const m of [...mods].reverse()) {
			kbd.notify_keyval(timestamp, m, Clutter.KeyState.RELEASED);
		}

		if (body.sendAck) {
			const echo = { ...body, isAck: true };

			delete echo.sendAck;
			this._engine.sendPacket(dev.id, { type: 'kdeconnect.mousepad.echo', body: echo });
		}
	}

	// ---- 11. Run Custom Commands ----

	_sendCommandList(dev) {
		const map = parseCommandsJson(this._settings?.get_string('link-commands') ?? '{}');

		this._engine.sendPacket(dev.id, {
			type: 'kdeconnect.runcommand',
			body: { commandList: JSON.stringify(map) },
		});
	}

	_handleRemoteCommands(dev, body) {
		const map = parseCommandsJson(body.commandList);

		dev.remoteCommands = map;
		this._engine.notifyStateChanged();
		this._onStateChanged();
	}

	_handleRunCommandRequest(dev, body) {
		if (body.requestCommandList) {
			this._sendCommandList(dev);
			return;
		}

		const key = typeof body.key === 'string' ? body.key : '';

		if (!key) {
			return;
		}

		const map = parseCommandsJson(this._settings?.get_string('link-commands') ?? '{}');
		const entry = map[key];

		if (!entry) {
			return;
		}

		try {
			const proc = new Gio.Subprocess({
				argv: ['/bin/sh', '-c', entry.command],
				flags: Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE,
			});

			proc.init(null);
			subprocessWaitCheck(proc, null).catch(() => {});
		} catch {}
	}

	executeRemoteCommand(deviceId, key) {
		const dev = this._engine.getDevice(deviceId);

		if (!dev || !dev.connected || !dev.paired || !key) {
			return false;
		}

		this._engine.sendPacket(deviceId, {
			type: 'kdeconnect.runcommand.request',
			body: { key },
		});
		return true;
	}

	// ---- Notification helpers ----

	_getSource(dev) {
		let source = this._sources.get(dev.id);

		if (source && Main.messageTray.contains(source)) {
			return source;
		}

		source = new MessageTray.Source({
			title: `Meniscus Link · ${dev.name}`,
			iconName: deviceIconName(dev.type),
		});
		source.connect('destroy', () => {
			if (this._sources.get(dev.id) === source) {
				this._sources.delete(dev.id);
			}
		});
		Main.messageTray.add(source);
		this._sources.set(dev.id, source);
		return source;
	}

	_notify(dev, { title, body = '', iconName = 'smartphone-symbolic', urgent = false, actions = [], onDestroy = null }) {
		try {
			const source = this._getSource(dev);
			const notif = new MessageTray.Notification({
				source,
				title,
				body,
				gicon: new Gio.ThemedIcon({ name: iconName }),
				urgency: urgent ? MessageTray.Urgency.CRITICAL : MessageTray.Urgency.NORMAL,
			});

			for (const action of actions) {
				notif.addAction(action.label, () => {
					try {
						action.run?.();
					} catch {}
				});
			}

			if (onDestroy) {
				notif.connect('destroy', () => {
					try {
						onDestroy();
					} catch {}
				});
			}

			source.addNotification(notif);
			return notif;
		} catch {
			return null;
		}
	}

	_clearDeviceNotifications(deviceId) {
		for (const [key, notif] of this._phoneNotifs) {
			if (key.startsWith(`${deviceId}|`)) {
				this._phoneNotifs.delete(key);
				notif.destroy?.();
			}
		}

		const source = this._sources.get(deviceId);

		this._sources.delete(deviceId);
		source?.destroy?.();
	}

	destroy() {
		this._stopRinging();
		this._restoreCallMedia();
		this._releaseVirtualDevices();

		this._replyDialog?.close?.();
		this._replyDialog = null;

		if (this._settingsId && this._settings) {
			try {
				this._settings.disconnect(this._settingsId);
			} catch {}
			this._settingsId = 0;
		}

		if (this._clipboardOwnerId && this._selection) {
			try {
				this._selection.disconnect(this._clipboardOwnerId);
			} catch {}
			this._clipboardOwnerId = 0;
		}

		this._selection = null;

		if (this._upowerSubId) {
			try {
				Gio.DBus.system.signal_unsubscribe(this._upowerSubId);
			} catch {}
			this._upowerSubId = 0;
		}

		if (this._trayAddedId) {
			try {
				Main.messageTray.disconnect(this._trayAddedId);
			} catch {}
			this._trayAddedId = 0;
		}

		if (this._volumeMonitor) {
			if (this._mountAddedId) {
				this._volumeMonitor.disconnect(this._mountAddedId);
				this._mountAddedId = 0;
			}

			if (this._mountRemovedId) {
				this._volumeMonitor.disconnect(this._mountRemovedId);
				this._mountRemovedId = 0;
			}

			this._volumeMonitor = null;
		}

		for (const id of [...this._sftpMounts.keys()]) {
			this._unmountDeviceQuietly(id);
		}

		this._players?.destroy();
		this._players = null;

		this._mixer?.disconnectObject?.(this);
		this._mixer = null;
		this._sinkCache.clear();

		for (const source of this._sources.values()) {
			source.destroy?.();
		}

		this._sources.clear();
		this._phoneNotifs.clear();
	}
}
