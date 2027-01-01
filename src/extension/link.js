// Meniscus Link: built-in lightweight KDE Connect v7/v8 phone integration module.
// Singleton engine survives lock/unlock and extension _sync() cycles so connections stay alive.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import { ExtensionState } from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { QuickMenuToggle, SystemIndicator } from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {
	batteryIconName,
	deviceIconName,
	findSingleUrl,
	networkTypeLabel,
	normalizeLocalPath,
	signalIconName,
} from './linkData.js';
import { LinkDbusService } from './linkDbus.js';
import { LinkPlugins } from './linkPlugins.js';
import { LinkEngine } from './linkProtocol.js';

const EXTENSION_UUID = 'glass-surfaces@samvivan';
const PORTAL_BUS = 'org.freedesktop.portal.Desktop';
const PORTAL_PATH = '/org/freedesktop/portal/desktop';
const PORTAL_CHOOSER = 'org.freedesktop.portal.FileChooser';
const PORTAL_REQUEST = 'org.freedesktop.portal.Request';

function phoneGIcon(path) {
	const file = Gio.File.new_for_path(`${path}/icons/island-phone-symbolic.svg`);

	return file.query_exists(null)
		? Gio.FileIcon.new(file)
		: new Gio.ThemedIcon({ name: 'smartphone-symbolic' });
}

/**
 * Opens a native multi-file chooser dialog via XDG Desktop Portal (zero GTK inside Shell!).
 */
function pickFilesViaPortal(title, onChosen) {
	const token = `ml_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
	const bus = Gio.DBus.session;
	let subId = 0;

	const cleanup = () => {
		if (subId) {
			try {
				bus.signal_unsubscribe(subId);
			} catch {}
			subId = 0;
		}
	};

	const sender = (bus.get_unique_name?.() ?? '').replace(/^:/, '').replace(/\./g, '_');
	const expectedPath = `/org/freedesktop/portal/desktop/request/${sender}/${token}`;

	subId = bus.signal_subscribe(
		PORTAL_BUS,
		PORTAL_REQUEST,
		'Response',
		expectedPath,
		null,
		Gio.DBusSignalFlags.NONE,
		(_conn, _sender, _path, _iface, _signal, params) => {
			cleanup();
			try {
				const [response, results] = params.deepUnpack();

				if (response === 0) {
					const uris = results.uris?.deepUnpack?.() ?? [];

					if (uris.length > 0) {
						onChosen(uris);
					}
				}
			} catch {}
		}
	);

	bus.call(
		PORTAL_BUS,
		PORTAL_PATH,
		PORTAL_CHOOSER,
		'OpenFile',
		new GLib.Variant('(ssa{sv})', [
			'',
			title,
			{
				handle_token: new GLib.Variant('s', token),
				multiple: new GLib.Variant('b', true),
				accept_label: new GLib.Variant('s', 'Send'),
			},
		]),
		null,
		Gio.DBusCallFlags.NONE,
		-1,
		null,
		(_conn, res) => {
			try {
				bus.call_finish(res);
			} catch {
				cleanup();
			}
		}
	);
}

// Persistent singleton engine across lock/unlock and _sync() restarts.
let sharedController = null;

class LinkController {
	constructor(settings, hooks) {
		this._settings = settings;
		this._hooks = hooks;
		this._listeners = new Set();

		this.engine = new LinkEngine({
			getDeviceName: () => this._settings?.get_string('link-device-name') || GLib.get_host_name(),
			onPacket: (dev, packet) => this.plugins?.handlePacket(dev, packet),
			onDevicesChanged: devices => {
				this.dbus?.emitDevicesChanged(devices);
				this._notifyListeners();
			},
			onPairRequest: (dev, code) => {
				this.plugins?.onPairRequest(dev, code);
				this._notifyListeners();
			},
			onPairChanged: (dev, paired) => {
				this.plugins?.onPairChanged(dev, paired);
				this._notifyListeners();
			},
			onConnectionChanged: (dev, connected) => {
				this.plugins?.onConnectionChanged(dev, connected);
				this._notifyListeners();
			},
			onTransferProgress: info => {
				this.dbus?.emitTransferProgress(info);
				this.plugins?.onTransferProgress(info);
			},
		});

		this.plugins = new LinkPlugins({
			engine: this.engine,
			settings,
			showIslandEvent: event => this._hooks?.showIslandEvent?.(event),
			onStateChanged: () => this._notifyListeners(),
		});

		this.dbus = new LinkDbusService({
			listDevices: () => this.engine.listDevices(),
			getLocalInfo: () => this.engine.localInfo,
			scan: () => this.engine.scan(),
			connectHost: addr => this.engine.connectHost(addr),
			pair: id => this.engine.pair(id),
			acceptPair: id => this.engine.acceptPair(id),
			rejectPair: id => this.engine.rejectPair(id),
			unpair: id => this.engine.unpair(id),
			sendFiles: (id, paths) => this.engine.sendFiles(id, paths),
			sendText: (id, text) => this.plugins.sendText(id, text),
			sendUrl: (id, url) => this.plugins.sendUrl(id, url),
			sendClipboard: (id, text) => this.plugins.pushClipboard(id, text),
			ring: id => this.plugins.ring(id),
			ping: (id, msg) => this.plugins.ping(id, msg),
			mountSftp: (id, open) => this.plugins.mountSftp(id, open),
			unmountSftp: id => this.plugins.unmountSftp(id),
			executeRemoteCommand: (id, key) => this.plugins.executeRemoteCommand(id, key),
		});

		this.engine.start().catch(error => {
			console.error(`meniscus-link: failed to start: ${error.message}`);
		});
	}

	update(settings, hooks) {
		this._settings = settings;
		this._hooks = hooks;
		this.plugins.updateSettings(settings);
		this.plugins.updateIslandCallback(event => this._hooks?.showIslandEvent?.(event));
	}

	addListener(fn) {
		this._listeners.add(fn);
	}

	removeListener(fn) {
		this._listeners.delete(fn);
	}

	_notifyListeners() {
		for (const fn of this._listeners) {
			try {
				fn();
			} catch {}
		}
	}

	destroy() {
		this._listeners.clear();
		this.dbus?.destroy();
		this.dbus = null;
		this.plugins?.destroy();
		this.plugins = null;
		this.engine?.stop();
		this.engine = null;
	}
}

const LinkIndicator = GObject.registerClass(
	class GlassSurfacesLinkIndicator extends SystemIndicator {
		_init(gicon) {
			super._init();
			this.dot = this._addIndicator();
			this.dot.gicon = gicon;
			this.dot.visible = false;

			this.toggle = new QuickMenuToggle({
				title: 'Meniscus Link',
				gicon,
				toggleMode: false,
			});
			this.toggle.menu.setHeader(
				'smartphone-symbolic',
				'Meniscus Link',
				'Phone sync, files & remote control'
			);
			this.quickSettingsItems.push(this.toggle);
		}
	}
);

const LinkPanelPill = GObject.registerClass(
	class GlassSurfacesLinkPill extends PanelMenu.Button {
		_init(gicon, onClick) {
			super._init(0.5, 'Meniscus Link', true);
			this.add_style_class_name('glass-link-pill');

			const box = new St.BoxLayout({ style_class: 'glass-link-pill-box', y_align: Clutter.ActorAlign.CENTER });

			this._icon = new St.Icon({ gicon, style_class: 'system-status-icon glass-link-pill-icon' });
			this._label = new St.Label({ text: '', style_class: 'glass-link-pill-label', y_align: Clutter.ActorAlign.CENTER });
			box.add_child(this._icon);
			box.add_child(this._label);
			this.add_child(box);

			this.connect('button-press-event', () => {
				onClick?.();
				return Clutter.EVENT_STOP;
			});
		}

		updateDevice(device) {
			if (!device) {
				this.visible = false;
				return;
			}

			this.visible = true;
			this._label.visible = device.battery >= 0;
			this._label.text = device.battery >= 0 ? `${device.battery}%` : '';
		}
	}
);

export class MeniscusLink {
	// Keep active across lock screen so calls, Find My Phone, and SFTP stay connected.
	static onLock = true;

	constructor(settings, path, locked, hooks = null) {
		this._settings = settings;
		this._path = path;
		this._locked = Boolean(locked);
		this._hooks = hooks;
		this._indicator = null;
		this._toggle = null;
		this._pill = null;
		this._refreshTimer = 0;

		if (!sharedController) {
			sharedController = new LinkController(settings, hooks);
		} else {
			sharedController.update(settings, hooks);
		}

		this._controller = sharedController;
		this._onUpdate = () => this._scheduleRefresh();
		this._controller.addListener(this._onUpdate);

		if (this._locked) {
			return;
		}

		try {
			this._buildUI();
			this._settings.connectObject(
				'changed::link-panel-pill', () => this._syncPillVisibility(),
				'changed::link-clipboard-send', () => this._scheduleRefresh(),
				'changed::link-notifications', () => this._scheduleRefresh(),
				'changed::link-remote-input', () => this._scheduleRefresh(),
				this
			);
		} catch (error) {
			this.destroy();
			throw error;
		}
	}

	primaryConnectedDevice() {
		const devs = this._controller?.engine?.listDevices() ?? [];

		return devs.find(d => d.connected && d.paired) ?? null;
	}

	sendShelfItems(deviceId, items) {
		const engine = this._controller?.engine;
		const plugins = this._controller?.plugins;

		if (!engine || !plugins || !deviceId || !Array.isArray(items) || items.length === 0) {
			return false;
		}

		const files = [];

		for (const item of items) {
			const raw = item.value ?? item.uri ?? item.path ?? '';
			const localPath = normalizeLocalPath(raw);

			if (localPath && GLib.file_test(localPath, GLib.FileTest.EXISTS)) {
				files.push(localPath);
			} else {
				const url = findSingleUrl(raw);

				if (url) {
					plugins.sendUrl(deviceId, url);
				} else if (typeof raw === 'string' && raw.trim()) {
					plugins.sendText(deviceId, raw);
				}
			}
		}

		if (files.length > 0) {
			engine.sendFiles(deviceId, files).catch(err => {
				console.warn(`meniscus-link: shelf send failed: ${err.message}`);
			});
		}

		return true;
	}

	_buildUI() {
		const gicon = phoneGIcon(this._path);

		this._indicator = new LinkIndicator(gicon);
		this._toggle = this._indicator.toggle;

		this._toggle.connectObject('clicked', () => {
			if (this._toggle.menu.isOpen) {
				this._toggle.menu.close();
			} else {
				this._controller.engine.scan();
				this._toggle.menu.open();
			}
		}, this);

		this._devicesSection = new PopupMenu.PopupMenuSection();
		this._devicesSection.actor.add_style_class_name('glass-qs-section-card');
		this._devicesSection.actor.add_style_class_name('glass-link-devices-card');
		this._toggle.menu.addMenuItem(this._devicesSection);

		this._togglesSection = new PopupMenu.PopupMenuSection();
		this._togglesSection.actor.add_style_class_name('glass-qs-section-card');
		this._togglesSection.actor.add_style_class_name('glass-link-toggles-card');
		this._toggle.menu.addMenuItem(this._togglesSection);

		this._footerSection = new PopupMenu.PopupMenuSection();
		const scanItem = new PopupMenu.PopupImageMenuItem('Scan Nearby Devices', 'view-refresh-symbolic');

		scanItem.connect('activate', () => this._controller.engine.scan());
		this._footerSection.addMenuItem(scanItem);

		const prefsItem = new PopupMenu.PopupImageMenuItem('Meniscus Link Settings', 'preferences-system-symbolic');

		prefsItem.connect('activate', () => {
			Main.panel.statusArea.quickSettings?.menu?.close();
			this._hooks?.openPrefs?.();
		});
		this._footerSection.addMenuItem(prefsItem);
		this._toggle.menu.addMenuItem(this._footerSection);

		Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);

		this._pill = new LinkPanelPill(gicon, () => {
			const qs = Main.panel.statusArea.quickSettings;

			if (!qs) {
				return;
			}

			qs.menu.open();
			this._toggle.menu.open();
		});
		Main.panel.statusArea['glass-surfaces-link']?.destroy();
		Main.panel.addToStatusArea('glass-surfaces-link', this._pill, 0, 'right');

		this._refreshUI();
	}

	_syncPillVisibility() {
		if (!this._pill) {
			return;
		}

		const showPill = this._settings?.get_boolean('link-panel-pill');
		const connected = this.primaryConnectedDevice();

		this._pill.updateDevice(showPill ? connected : null);
	}

	_scheduleRefresh() {
		if (this._locked || !this._toggle || this._refreshTimer) {
			return;
		}

		this._refreshTimer = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 80, () => {
			this._refreshTimer = 0;
			this._refreshUI();
		});
	}

	_makeChip(label, iconName, onClick, styleClass = '') {
		const box = new St.BoxLayout({ style_class: 'glass-link-chip-box', y_align: Clutter.ActorAlign.CENTER });

		if (iconName) {
			box.add_child(new St.Icon({
				icon_name: iconName,
				icon_size: 13,
				y_align: Clutter.ActorAlign.CENTER,
			}));
		}

		box.add_child(new St.Label({ text: label, y_align: Clutter.ActorAlign.CENTER }));

		const btn = new St.Button({
			style_class: `glass-link-chip ${styleClass}`.trim(),
			can_focus: true,
			child: box,
		});

		btn.connect('clicked', onClick);
		return btn;
	}

	_buildDeviceCard(dev) {
		const item = new PopupMenu.PopupBaseMenuItem({
			reactive: false,
			can_focus: false,
			style_class: 'glass-link-device-item',
		});

		const card = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true, style_class: 'glass-link-device-card' });

		// Header row: icon + name + status pills.
		const header = new St.BoxLayout({ x_expand: true, style_class: 'glass-link-device-header' });

		header.add_child(new St.Icon({
			icon_name: deviceIconName(dev.type),
			icon_size: 18,
			style_class: 'glass-link-device-icon',
			y_align: Clutter.ActorAlign.CENTER,
		}));

		const nameCol = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER });

		nameCol.add_child(new St.Label({ text: dev.name, style_class: 'glass-link-device-name' }));

		let statusText = dev.connected
			? (dev.paired ? 'Connected' : 'Nearby · Not paired')
			: (dev.paired ? 'Offline' : 'Unavailable');

		if (dev.pairState === 'incoming') {
			statusText = `Pair code: ${dev.verificationKey || 'Verify'}`;
		} else if (dev.pairState === 'outgoing') {
			statusText = `Waiting · ${dev.verificationKey || '…'}`;
		} else if (dev.sftpMounted) {
			statusText += ' · Mounted';
		}

		nameCol.add_child(new St.Label({ text: statusText, style_class: 'glass-link-device-status' }));
		header.add_child(nameCol);

		const badges = new St.BoxLayout({ style_class: 'glass-link-badges', y_align: Clutter.ActorAlign.CENTER });

		if (dev.connected && dev.paired && dev.signalStrength >= 0) {
			const sigPill = new St.BoxLayout({ style_class: 'glass-link-badge' });

			sigPill.add_child(new St.Icon({ icon_name: signalIconName(dev.signalStrength), icon_size: 12 }));
			const net = networkTypeLabel(dev.networkType);

			if (net) {
				sigPill.add_child(new St.Label({ text: net }));
			}

			badges.add_child(sigPill);
		}

		if (dev.connected && dev.paired && dev.battery >= 0) {
			const batPill = new St.BoxLayout({ style_class: 'glass-link-badge' });

			batPill.add_child(new St.Icon({ icon_name: batteryIconName(dev.battery, dev.charging), icon_size: 12 }));
			batPill.add_child(new St.Label({ text: `${dev.battery}%` }));
			badges.add_child(batPill);
		}

		header.add_child(badges);
		card.add_child(header);

		// Actions row.
		if (dev.pairState === 'incoming') {
			const row = new St.BoxLayout({ style_class: 'glass-link-actions', x_expand: true });

			row.add_child(this._makeChip('Accept', 'object-select-symbolic',
				() => this._controller.engine.acceptPair(dev.id), 'glass-link-chip-accent'));
			row.add_child(this._makeChip('Reject', 'window-close-symbolic',
				() => this._controller.engine.rejectPair(dev.id)));
			card.add_child(row);
		} else if (!dev.paired && dev.connected) {
			const row = new St.BoxLayout({ style_class: 'glass-link-actions', x_expand: true });

			row.add_child(this._makeChip('Pair Device', 'emblem-synchronizing-symbolic',
				() => this._controller.engine.pair(dev.id), 'glass-link-chip-accent'));
			card.add_child(row);
		} else if (dev.paired && dev.connected) {
			const row1 = new St.BoxLayout({ style_class: 'glass-link-actions', x_expand: true });

			row1.add_child(this._makeChip('Send File', 'document-send-symbolic', () => {
				this._toggle.menu.close();
				Main.panel.statusArea.quickSettings?.menu?.close();
				pickFilesViaPortal(`Send to ${dev.name}`, uris => {
					this._controller.engine.sendFiles(dev.id, uris).catch(err => {
						console.warn(`meniscus-link: send failed: ${err.message}`);
					});
				});
			}));
			row1.add_child(this._makeChip('Push Clip', 'edit-paste-symbolic', () => {
				this._controller.plugins.pushClipboard(dev.id);
			}));
			row1.add_child(this._makeChip(
				dev.sftpMounted ? 'Unmount' : 'Files',
				dev.sftpMounted ? 'media-eject-symbolic' : 'folder-remote-symbolic',
				() => {
					if (dev.sftpMounted) {
						this._controller.plugins.unmountSftp(dev.id);
					} else {
						this._controller.plugins.mountSftp(dev.id, true);
					}
				}
			));
			card.add_child(row1);

			const row2 = new St.BoxLayout({ style_class: 'glass-link-actions', x_expand: true });

			row2.add_child(this._makeChip('Ring', 'alarm-symbolic', () => {
				this._controller.plugins.ring(dev.id);
			}));
			row2.add_child(this._makeChip('Ping', 'dialog-information-symbolic', () => {
				this._controller.plugins.ping(dev.id, 'Hello from Meniscus!');
			}));

			const cmdEntries = Object.entries(dev.remoteCommands ?? {}).slice(0, 2);

			for (const [key, info] of cmdEntries) {
				row2.add_child(this._makeChip(info.name.slice(0, 12), 'system-run-symbolic', () => {
					this._controller.plugins.executeRemoteCommand(dev.id, key);
				}));
			}

			card.add_child(row2);
		}

		item.add_child(card);
		return item;
	}

	_refreshUI() {
		if (!this._toggle || !this._devicesSection || !this._togglesSection) {
			return;
		}

		const devices = this._controller.engine.listDevices();
		const connected = devices.filter(d => d.connected && d.paired);

		if (connected.length === 1) {
			const dev = connected[0];

			this._toggle.subtitle = dev.battery >= 0 ? `${dev.name} · ${dev.battery}%` : dev.name;
			this._toggle.checked = true;
		} else if (connected.length > 1) {
			this._toggle.subtitle = `${connected.length} Connected`;
			this._toggle.checked = true;
		} else {
			this._toggle.subtitle = devices.some(d => d.connected) ? 'Pair available' : 'Ready';
			this._toggle.checked = false;
		}

		this._indicator.dot.visible = connected.length > 0 && !this._settings.get_boolean('link-panel-pill');
		this._syncPillVisibility();

		// Rebuild devices card.
		this._devicesSection.removeAll();

		if (devices.length === 0) {
			const empty = new PopupMenu.PopupMenuItem('Open KDE Connect on your phone to pair', {
				reactive: false,
				style_class: 'glass-link-empty',
			});

			this._devicesSection.addMenuItem(empty);
		} else {
			for (const dev of devices.slice(0, 5)) {
				this._devicesSection.addMenuItem(this._buildDeviceCard(dev));
			}
		}

		// Rebuild quick toggles card.
		this._togglesSection.removeAll();

		const addQuickSwitch = (key, label) => {
			const item = new PopupMenu.PopupSwitchMenuItem(label, this._settings.get_boolean(key));

			item.connect('toggled', (_item, state) => this._settings.set_boolean(key, state));
			this._togglesSection.addMenuItem(item);
		};

		addQuickSwitch('link-clipboard-send', 'Clipboard Auto-Sync');
		addQuickSwitch('link-notifications', 'Phone Notifications');
		addQuickSwitch('link-remote-input', 'Remote Input');
	}

	destroy() {
		if (this._refreshTimer) {
			GLib.source_remove(this._refreshTimer);
			this._refreshTimer = 0;
		}

		this._settings?.disconnectObject(this);
		this._controller?.removeListener(this._onUpdate);

		this._pill?.destroy();
		this._pill = null;

		this._toggle?.disconnectObject(this);
		this._toggle?.destroy();
		this._toggle = null;
		this._indicator?.destroy();
		this._indicator = null;

		// Keep singleton alive across lock/unlock & _sync(); destroy only when disabled or uninstalled.
		const stillEnabled = Boolean(this._settings?.get_boolean('show-link'));
		const extState = Main.extensionManager?.lookup?.(EXTENSION_UUID)?.state;
		const deactivating = extState === ExtensionState.DEACTIVATING || extState === ExtensionState.DISABLED;

		if ((!stillEnabled || deactivating) && sharedController) {
			sharedController.destroy();
			sharedController = null;
		}

		this._controller = null;
	}
}
