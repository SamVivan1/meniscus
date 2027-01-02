// Event-driven device watchers and D-Bus test bridge for Dynamic Island.
// Zero polling: every watcher subscribes to D-Bus or GIO signals and tears down cleanly in destroy().
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gvc from 'gi://Gvc';

import { getMixerControl } from 'resource:///org/gnome/shell/ui/status/volume.js';

import {
	DISCONNECT_DURATION_MS,
	SHORT_DURATION_MS,
	audioIcon,
	bluetoothIcon,
	isBluetoothAudioStream,
	normalizeMac,
	upowerIcon,
} from './islandData.js';

const DBUS_PROPS = 'org.freedesktop.DBus.Properties';
const DBUS_OBJECT_MANAGER = 'org.freedesktop.DBus.ObjectManager';
const DBUS_CALL_TIMEOUT_MS = 4000;

const BLUEZ_BUS = 'org.bluez';
const BLUEZ_DEVICE = 'org.bluez.Device1';
const BLUEZ_BATTERY = 'org.bluez.Battery1';

const UPOWER_BUS = 'org.freedesktop.UPower';
const UPOWER_PATH = '/org/freedesktop/UPower';
const UPOWER_DEVICE = 'org.freedesktop.UPower.Device';
const UPOWER_DISPLAY_PATH = '/org/freedesktop/UPower/devices/DisplayDevice';

const LOGIN_BUS = 'org.freedesktop.login1';
const LOGIN_PATH = '/org/freedesktop/login1';
const LOGIN_MANAGER = 'org.freedesktop.login1.Manager';

const IR_HELLO_BUS = 'io.irhello.Daemon';
const IR_HELLO_PATH = '/io/irhello/Daemon';
const IR_HELLO_IFACE = 'io.irhello.Daemon';

export const TEST_BUS_PATH = '/org/gnome/shell/extensions/GlassSurfaces/Island';
export const TEST_BUS_IFACE = 'org.gnome.shell.extensions.GlassSurfaces.Island';

const TEST_IFACE_XML = `<node><interface name="${TEST_BUS_IFACE}">
	<method name="Trigger">
		<arg name="payloadJson" type="s" direction="in"/>
	</method>
	<method name="UpdateBattery">
		<arg name="key" type="s" direction="in"/>
		<arg name="percentage" type="i" direction="in"/>
	</method>
	<method name="SetExpanded">
		<arg name="expanded" type="b" direction="in"/>
	</method>
	<method name="Dismiss"/>
	<method name="TriggerOsd">
		<arg name="iconName" type="s" direction="in"/>
		<arg name="label" type="s" direction="in"/>
		<arg name="level" type="d" direction="in"/>
		<arg name="maxLevel" type="d" direction="in"/>
	</method>
	<method name="StartTimer">
		<arg name="seconds" type="i" direction="in"/>
		<arg name="label" type="s" direction="in"/>
	</method>
	<method name="PauseTimer"/>
	<method name="StopTimer"/>
	<method name="TriggerNotification">
		<arg name="title" type="s" direction="in"/>
		<arg name="body" type="s" direction="in"/>
		<arg name="appName" type="s" direction="in"/>
	</method>
	<method name="SetPrivacy">
		<arg name="camera" type="b" direction="in"/>
		<arg name="mic" type="b" direction="in"/>
		<arg name="screen" type="b" direction="in"/>
	</method>
	<method name="ShelfAdd">
		<arg name="value" type="s" direction="in"/>
	</method>
	<method name="ShelfClear"/>
	<method name="TriggerFaceId">
		<arg name="state" type="s" direction="in"/>
		<arg name="detail" type="s" direction="in"/>
		<arg name="elapsedMs" type="d" direction="in"/>
	</method>
</interface></node>`;

function unpackProp(dict, name) {
	const value = dict?.[name];

	return value?.deepUnpack ? value.deepUnpack() : value;
}

function callSystem(connection, bus, path, iface, method, params, cancellable, onDone) {
	connection.call(
		bus, path, iface, method, params, null,
		Gio.DBusCallFlags.NONE, DBUS_CALL_TIMEOUT_MS, cancellable,
		(_conn, result) => {
			try {
				onDone(null, connection.call_finish(result));
			} catch (error) {
				onDone(error, null);
			}
		}
	);
}

function ejectOrUnmount(mount) {
	const operation = new Gio.MountOperation();

	if (mount.can_eject()) {
		mount.eject_with_operation(Gio.MountUnmountFlags.NONE, operation, null, (target, result) => {
			try {
				target.eject_with_operation_finish(result);
			} catch (error) {
				console.warn(`glass-surfaces: eject failed: ${error.message}`);
			}
		});
	} else if (mount.can_unmount()) {
		mount.unmount_with_operation(Gio.MountUnmountFlags.NONE, operation, null, (target, result) => {
			try {
				target.unmount_with_operation_finish(result);
			} catch (error) {
				console.warn(`glass-surfaces: unmount failed: ${error.message}`);
			}
		});
	}
}

/** Suppresses reconnect bursts right after resume from suspend. */
export class SleepWatcher {
	constructor({ onWake }) {
		this._onWake = onWake;
		this._conn = Gio.DBus.system;
		this._subId = this._conn.signal_subscribe(
			LOGIN_BUS, LOGIN_MANAGER, 'PrepareForSleep', LOGIN_PATH, null,
			Gio.DBusSignalFlags.NONE, (_conn, _sender, _path, _iface, _signal, params) => {
				const [goingToSleep] = params.deepUnpack();

				if (!goingToSleep) {
					this._onWake?.();
				}
			}
		);
	}

	destroy() {
		if (this._subId) {
			this._conn.signal_unsubscribe(this._subId);
			this._subId = 0;
		}
	}
}

/** Watches org.bluez for device connections, disconnections, and delayed Battery1 updates. */
export class BluetoothWatcher {
	constructor({ onEvent, onBattery, showDisconnected }) {
		this._onEvent = onEvent;
		this._onBattery = onBattery;
		this._showDisconnected = showDisconnected;
		this._conn = Gio.DBus.system;
		this._cancellable = new Gio.Cancellable();
		// path -> { mac, name, icon, connected, battery }
		this._devices = new Map();
		this._seeded = false;
		this._subs = [];

		this._subs.push(
			this._conn.signal_subscribe(
				BLUEZ_BUS, DBUS_PROPS, 'PropertiesChanged', null, BLUEZ_DEVICE,
				Gio.DBusSignalFlags.NONE,
				(_conn, _sender, path, _iface, _signal, params) => this._onPropsChanged(path, params)
			),
			this._conn.signal_subscribe(
				BLUEZ_BUS, DBUS_PROPS, 'PropertiesChanged', null, BLUEZ_BATTERY,
				Gio.DBusSignalFlags.NONE,
				(_conn, _sender, path, _iface, _signal, params) => this._onPropsChanged(path, params)
			),
			this._conn.signal_subscribe(
				BLUEZ_BUS, DBUS_OBJECT_MANAGER, 'InterfacesAdded', null, null,
				Gio.DBusSignalFlags.NONE,
				(_conn, _sender, _path, _iface, _signal, params) => this._onInterfacesAdded(params)
			),
			this._conn.signal_subscribe(
				BLUEZ_BUS, DBUS_OBJECT_MANAGER, 'InterfacesRemoved', null, null,
				Gio.DBusSignalFlags.NONE,
				(_conn, _sender, _path, _iface, _signal, params) => this._onInterfacesRemoved(params)
			)
		);

		this._seed();
	}

	setShowDisconnected(value) {
		this._showDisconnected = value;
	}

	_seed() {
		callSystem(
			this._conn, BLUEZ_BUS, '/', DBUS_OBJECT_MANAGER, 'GetManagedObjects', null,
			this._cancellable, (error, reply) => {
				if (error) {
					return;
				}

				const [objects] = reply.deepUnpack();

				for (const [path, ifaces] of Object.entries(objects ?? {})) {
					this._upsert(path, ifaces, false);
				}

				this._seeded = true;
			}
		);
	}

	_upsert(path, ifaces, allowEmit) {
		const deviceProps = ifaces?.[BLUEZ_DEVICE];
		const batteryProps = ifaces?.[BLUEZ_BATTERY];

		if (!deviceProps && !batteryProps) {
			return;
		}

		const existing = this._devices.get(path) ?? {
			mac: normalizeMac(path),
			name: '',
			icon: '',
			connected: false,
			battery: null,
		};

		const wasConnected = existing.connected;

		if (deviceProps) {
			const address = unpackProp(deviceProps, 'Address');
			const alias = unpackProp(deviceProps, 'Alias');
			const name = unpackProp(deviceProps, 'Name');
			const icon = unpackProp(deviceProps, 'Icon');
			const connected = unpackProp(deviceProps, 'Connected');

			if (typeof address === 'string' && address) {
				existing.mac = normalizeMac(address) ?? existing.mac;
			}

			if (typeof alias === 'string' && alias) {
				existing.name = alias;
			} else if (typeof name === 'string' && name) {
				existing.name = name;
			}

			if (typeof icon === 'string') {
				existing.icon = icon;
			}

			if (typeof connected === 'boolean') {
				existing.connected = connected;
			}
		}

		if (batteryProps) {
			const pct = unpackProp(batteryProps, 'Percentage');

			if (Number.isFinite(pct)) {
				existing.battery = Math.round(pct);
			}
		}

		this._devices.set(path, existing);

		if (!allowEmit || !this._seeded || !existing.mac) {
			return;
		}

		if (deviceProps && existing.connected !== wasConnected) {
			this._emitState(path, existing);
		} else if (batteryProps && existing.connected && existing.battery !== null) {
			this._onBattery?.({
				key: `bt:${existing.mac}`,
				mac: existing.mac,
				name: existing.name,
				battery: existing.battery,
			});
		}
	}

	_onInterfacesAdded(params) {
		const [path, ifaces] = params.deepUnpack();

		this._upsert(path, ifaces, true);
	}

	_onInterfacesRemoved(params) {
		const [path, ifaces] = params.deepUnpack();

		if (!ifaces?.includes(BLUEZ_DEVICE)) {
			if (ifaces?.includes(BLUEZ_BATTERY)) {
				const dev = this._devices.get(path);

				if (dev) {
					dev.battery = null;
				}
			}

			return;
		}

		this._devices.delete(path);
	}

	_onPropsChanged(path, params) {
		const [iface, changed] = params.deepUnpack();

		if (iface !== BLUEZ_DEVICE && iface !== BLUEZ_BATTERY) {
			return;
		}

		this._upsert(path, { [iface]: changed }, true);
	}

	_emitState(path, device) {
		const title = device.name || device.mac;
		const iconName = bluetoothIcon(device.icon);

		if (device.connected) {
			this._onEvent?.({
				key: `bt:${device.mac}`,
				mac: device.mac,
				category: 'bluetooth',
				state: 'connected',
				title,
				subtitle: 'Bluetooth · Connected',
				iconName,
				battery: device.battery,
				actions: [{
					id: 'disconnect',
					label: 'Disconnect',
					iconName: 'bluetooth-disabled-symbolic',
					run: () => this._disconnect(path),
				}],
			});
		} else if (this._showDisconnected()) {
			this._onEvent?.({
				key: `bt:${device.mac}`,
				mac: device.mac,
				category: 'bluetooth',
				state: 'disconnected',
				title,
				subtitle: 'Bluetooth · Disconnected',
				iconName,
				battery: null,
				durationMs: DISCONNECT_DURATION_MS,
				actions: [],
			});
		}
	}

	_disconnect(path) {
		if (!this._conn || this._cancellable.is_cancelled()) {
			return;
		}

		callSystem(
			this._conn, BLUEZ_BUS, path, BLUEZ_DEVICE, 'Disconnect', null,
			this._cancellable, error => {
				if (error && !this._cancellable.is_cancelled()) {
					console.warn(`glass-surfaces: Bluetooth disconnect failed: ${error.message}`);
				}
			}
		);
	}

	destroy() {
		this._cancellable.cancel();

		for (const id of this._subs) {
			this._conn.signal_unsubscribe(id);
		}

		this._subs = [];
		this._devices.clear();
	}
}

/** Watches org.freedesktop.UPower for AC charger state and wireless 2.4GHz peripheral batteries. */
export class UPowerWatcher {
	constructor({ onEvent, onBattery, showDisconnected }) {
		this._onEvent = onEvent;
		this._onBattery = onBattery;
		this._showDisconnected = showDisconnected;
		this._conn = Gio.DBus.system;
		this._cancellable = new Gio.Cancellable();
		this._onBatteryState = null;
		this._displayBattery = null;
		// path -> { type, model, mac, battery }
		this._devices = new Map();
		this._seeded = false;
		this._subs = [];

		this._subs.push(
			this._conn.signal_subscribe(
				UPOWER_BUS, DBUS_PROPS, 'PropertiesChanged', UPOWER_PATH, UPOWER_BUS,
				Gio.DBusSignalFlags.NONE,
				(_conn, _sender, _path, _iface, _signal, params) => this._onRootProps(params)
			),
			this._conn.signal_subscribe(
				UPOWER_BUS, UPOWER_BUS, 'DeviceAdded', UPOWER_PATH, null,
				Gio.DBusSignalFlags.NONE,
				(_conn, _sender, _path, _iface, _signal, params) => {
					const [devicePath] = params.deepUnpack();

					if (devicePath) {
						this._inspectDevice(devicePath, true);
					}
				}
			),
			this._conn.signal_subscribe(
				UPOWER_BUS, UPOWER_BUS, 'DeviceRemoved', UPOWER_PATH, null,
				Gio.DBusSignalFlags.NONE,
				(_conn, _sender, _path, _iface, _signal, params) => {
					const [devicePath] = params.deepUnpack();

					this._onDeviceRemoved(devicePath);
				}
			),
			this._conn.signal_subscribe(
				UPOWER_BUS, DBUS_PROPS, 'PropertiesChanged', null, UPOWER_DEVICE,
				Gio.DBusSignalFlags.NONE,
				(_conn, _sender, path, _iface, _signal, params) => this._onDeviceProps(path, params)
			)
		);

		this._seed();
	}

	setShowDisconnected(value) {
		this._showDisconnected = value;
	}

	_seed() {
		callSystem(
			this._conn, UPOWER_BUS, UPOWER_PATH, DBUS_PROPS, 'Get',
			new GLib.Variant('(ss)', [UPOWER_BUS, 'OnBattery']),
			this._cancellable, (error, reply) => {
				if (!error) {
					const [variant] = reply.deepUnpack();

					this._onBatteryState = variant?.deepUnpack ? variant.deepUnpack() : Boolean(variant);
				}
			}
		);

		this._refreshDisplayBattery(() => {});

		callSystem(
			this._conn, UPOWER_BUS, UPOWER_PATH, UPOWER_BUS, 'EnumerateDevices', null,
			this._cancellable, (error, reply) => {
				if (error) {
					this._seeded = true;
					return;
				}

				const [paths] = reply.deepUnpack();
				const list = Array.isArray(paths) ? paths : [];

				if (list.length === 0) {
					this._seeded = true;
					return;
				}

				let remaining = list.length;

				for (const path of list) {
					this._inspectDevice(path, false, () => {
						remaining--;

						if (remaining === 0) {
							this._seeded = true;
						}
					});
				}
			}
		);
	}

	_refreshDisplayBattery(done) {
		callSystem(
			this._conn, UPOWER_BUS, UPOWER_DISPLAY_PATH, DBUS_PROPS, 'Get',
			new GLib.Variant('(ss)', [UPOWER_DEVICE, 'Percentage']),
			this._cancellable, (error, reply) => {
				if (!error) {
					const [variant] = reply.deepUnpack();
					const pct = variant?.deepUnpack ? variant.deepUnpack() : variant;

					this._displayBattery = Number.isFinite(pct) ? Math.round(pct) : null;
				}

				done();
			}
		);
	}

	_onRootProps(params) {
		const [iface, changed] = params.deepUnpack();

		if (iface !== UPOWER_BUS || !('OnBattery' in (changed ?? {}))) {
			return;
		}

		const next = Boolean(unpackProp(changed, 'OnBattery'));

		if (this._onBatteryState === null || next === this._onBatteryState) {
			this._onBatteryState = next;
			return;
		}

		this._onBatteryState = next;
		this._refreshDisplayBattery(() => {
			if (this._cancellable.is_cancelled()) {
				return;
			}

			const plugged = !next;

			if (!plugged && !this._showDisconnected()) {
				return;
			}

			this._onEvent?.({
				key: 'upower:ac',
				category: 'power',
				state: plugged ? 'connected' : 'disconnected',
				title: plugged ? 'Charger' : 'On Battery',
				subtitle: plugged ? 'Power · Charging' : 'Power · Unplugged',
				iconName: upowerIcon(1, plugged, this._displayBattery),
				battery: plugged ? this._displayBattery : null,
				durationMs: plugged ? SHORT_DURATION_MS : DISCONNECT_DURATION_MS,
				actions: [],
			});
		});
	}

	_inspectDevice(path, allowEmit, done = () => {}) {
		if (!path || path === UPOWER_DISPLAY_PATH) {
			done();
			return;
		}

		callSystem(
			this._conn, UPOWER_BUS, path, DBUS_PROPS, 'GetAll',
			new GLib.Variant('(s)', [UPOWER_DEVICE]),
			this._cancellable, (error, reply) => {
				if (error) {
					done();
					return;
				}

				const [props] = reply.deepUnpack();
				const type = unpackProp(props, 'Type');
				const present = unpackProp(props, 'IsPresent');

				// Skip internal line-power adapters and system laptop batteries.
				if (type === 1 || type === 2 || type === 0 || present === false) {
					done();
					return;
				}

				const model = String(unpackProp(props, 'Model') ?? '').trim();
				const nativePath = String(unpackProp(props, 'NativePath') ?? '');
				const serial = String(unpackProp(props, 'Serial') ?? '');
				const pct = unpackProp(props, 'Percentage');
				const info = {
					type,
					model: model || 'Wireless Device',
					mac: normalizeMac(serial) ?? normalizeMac(nativePath),
					battery: Number.isFinite(pct) ? Math.round(pct) : null,
				};

				this._devices.set(path, info);

				if (allowEmit && this._seeded) {
					this._onEvent?.({
						key: `upower:${path}`,
						mac: info.mac,
						category: 'power',
						state: 'connected',
						title: info.model,
						subtitle: 'Wireless · Connected',
						iconName: upowerIcon(info.type, true, info.battery),
						battery: info.battery,
						actions: [],
					});
				}

				done();
			}
		);
	}

	_onDeviceRemoved(path) {
		const info = this._devices.get(path);

		if (!info) {
			return;
		}

		this._devices.delete(path);

		if (this._seeded && this._showDisconnected()) {
			this._onEvent?.({
				key: `upower:${path}`,
				mac: info.mac,
				category: 'power',
				state: 'disconnected',
				title: info.model,
				subtitle: 'Wireless · Disconnected',
				iconName: upowerIcon(info.type, false, null),
				battery: null,
				durationMs: DISCONNECT_DURATION_MS,
				actions: [],
			});
		}
	}

	_onDeviceProps(path, params) {
		if (path === UPOWER_PATH) {
			return;
		}

		const [iface, changed] = params.deepUnpack();

		if (iface !== UPOWER_DEVICE) {
			return;
		}

		const pct = unpackProp(changed, 'Percentage');

		if (!Number.isFinite(pct)) {
			return;
		}

		const rounded = Math.round(pct);

		if (path === UPOWER_DISPLAY_PATH) {
			this._displayBattery = rounded;
			this._onBattery?.({
				key: 'upower:ac',
				name: 'Charger',
				battery: rounded,
			});
			return;
		}

		const info = this._devices.get(path);

		if (!info) {
			return;
		}

		info.battery = rounded;
		this._onBattery?.({
			key: `upower:${path}`,
			mac: info.mac,
			name: info.model,
			battery: rounded,
		});
	}

	destroy() {
		this._cancellable.cancel();

		for (const id of this._subs) {
			this._conn.signal_unsubscribe(id);
		}

		this._subs = [];
		this._devices.clear();
	}
}

/** Watches Gio.VolumeMonitor for external USB drives and storage mounts. */
export class DriveWatcher {
	constructor({ onEvent, showDisconnected }) {
		this._onEvent = onEvent;
		this._showDisconnected = showDisconnected;
		this._internal = Gio.File.new_for_path(GLib.get_user_runtime_dir());
		this._volumes = Gio.VolumeMonitor.get();
		this._volumes.connectObject(
			'mount-added', (_monitor, mount) => this._onMountAdded(mount),
			'mount-removed', (_monitor, mount) => this._onMountRemoved(mount),
			this
		);
	}

	_isExternal(mount) {
		try {
			return mount && !mount.is_shadowed() && !mount.get_root().has_prefix(this._internal);
		} catch {
			return false;
		}
	}

	_onMountAdded(mount) {
		if (!this._isExternal(mount)) {
			return;
		}

		const uri = mount.get_root().get_uri();
		const title = mount.get_name() || 'External Drive';
		const actions = [{
			id: 'open',
			label: 'Open',
			iconName: 'folder-open-symbolic',
			run: () => Gio.AppInfo.launch_default_for_uri_async(uri, null, null, null),
		}];

		if (mount.can_eject() || mount.can_unmount()) {
			actions.push({
				id: 'eject',
				label: 'Eject',
				iconName: 'media-eject-symbolic',
				run: () => ejectOrUnmount(mount),
			});
		}

		this._onEvent?.({
			key: `drive:${uri}`,
			category: 'drive',
			state: 'connected',
			title,
			subtitle: 'Storage · Mounted',
			iconName: 'drive-removable-media-symbolic',
			battery: null,
			actions,
		});
	}

	_onMountRemoved(mount) {
		if (!this._showDisconnected() || !this._isExternal(mount)) {
			return;
		}

		const uri = mount.get_root().get_uri();

		this._onEvent?.({
			key: `drive:${uri}`,
			category: 'drive',
			state: 'disconnected',
			title: mount.get_name() || 'External Drive',
			subtitle: 'Storage · Safely Removed',
			iconName: 'drive-removable-media-symbolic',
			battery: null,
			durationMs: DISCONNECT_DURATION_MS,
			actions: [],
		});
	}

	destroy() {
		this._volumes?.disconnectObject(this);
		this._volumes = null;
	}
}

/** Reuses GNOME Shell's Gvc.MixerControl singleton to watch non-Bluetooth audio output switches. */
export class AudioWatcher {
	constructor({ onEvent }) {
		this._onEvent = onEvent;
		this._control = getMixerControl();
		this._stream = null;
		this._lastSignature = null;
		this._seeded = false;

		this._control.connectObject(
			'state-changed', () => this._sync(false),
			'default-sink-changed', () => this._sync(true),
			this
		);

		this._sync(false);
	}

	_sync(allowEmit) {
		if (this._control.get_state() !== Gvc.MixerControlState.READY) {
			return;
		}

		const stream = this._control.get_default_sink();

		if (stream !== this._stream) {
			this._stream?.disconnectObject(this);
			this._stream = stream ?? null;
			this._stream?.connectObject('notify::port', () => this._emitCurrent(true), this);
		}

		this._emitCurrent(allowEmit && this._seeded);
		this._seeded = true;
	}

	_emitCurrent(allowEmit) {
		const stream = this._stream;

		if (!stream) {
			this._lastSignature = null;
			return;
		}

		const port = stream.get_port?.();
		const portName = port?.port ?? '';
		const portLabel = port?.human_port ?? '';
		const sinkId = stream.get_id?.() ?? 0;
		const signature = `${sinkId}:${portName}`;

		if (signature === this._lastSignature) {
			return;
		}

		this._lastSignature = signature;

		if (!allowEmit) {
			return;
		}

		const name = stream.get_name?.() ?? '';
		const description = stream.get_description?.() ?? '';
		const iconName = stream.get_icon_name?.() ?? '';
		const isBt = isBluetoothAudioStream(name, iconName, description);
		const title = portLabel || description || 'Audio Output';
		const muted = Boolean(stream.is_muted);

		this._onEvent?.({
			key: `audio:${sinkId}`,
			mac: normalizeMac(name),
			category: 'audio',
			state: 'connected',
			title,
			subtitle: 'Audio Output',
			iconName: audioIcon(iconName, portName, description),
			battery: null,
			durationMs: SHORT_DURATION_MS,
			isBluetoothAudio: isBt,
			actions: [{
				id: 'mute',
				label: muted ? 'Unmute' : 'Mute',
				iconName: muted ? 'audio-volume-high-symbolic' : 'audio-volume-muted-symbolic',
				run: () => stream.change_is_muted?.(!stream.is_muted),
			}],
		});
	}

	destroy() {
		this._stream?.disconnectObject(this);
		this._stream = null;
		this._control?.disconnectObject(this);
		this._control = null;
	}
}

/** Watches io.irhello.Daemon on System D-Bus for sudo, Polkit, and lock-screen Face ID states. */
export class FaceIdWatcher {
	constructor({ onState }) {
		this._onState = onState;
		this._conn = Gio.DBus.system;
		// Sender is null so subscriptions survive ir-hellod restarts cleanly.
		this._subId = this._conn.signal_subscribe(
			null,
			IR_HELLO_IFACE,
			'StateChanged',
			IR_HELLO_PATH,
			null,
			Gio.DBusSignalFlags.NONE,
			(_conn, _sender, _path, _iface, _signal, params) => {
				try {
					const [state, user, detail, similarity, elapsedMs] = params.deepUnpack();

					this._onState?.({ state, user, detail, similarity, elapsedMs });
				} catch (error) {
					console.warn(`glass-surfaces: ir-hello signal unpack failed: ${error.message}`);
				}
			}
		);
	}

	prewarm() {
		this._conn?.call(
			IR_HELLO_BUS,
			IR_HELLO_PATH,
			IR_HELLO_IFACE,
			'Prewarm',
			null,
			null,
			Gio.DBusCallFlags.NO_AUTO_START,
			300,
			null,
			() => {}
		);
	}

	destroy() {
		if (this._subId) {
			this._conn.signal_unsubscribe(this._subId);
			this._subId = 0;
		}
	}
}

/** Session D-Bus bridge so preferences buttons and tools/test-island.sh can preview every scenario. */
export class IslandTestService {
	constructor(callbacks) {
		this._callbacks = callbacks;
		this._dbus = Gio.DBusExportedObject.wrapJSObject(TEST_IFACE_XML, this);

		try {
			this._dbus.export(Gio.DBus.session, TEST_BUS_PATH);
		} catch (error) {
			console.warn(`glass-surfaces: Island test D-Bus export skipped: ${error.message}`);
			this._dbus = null;
		}
	}

	Trigger(payloadJson) {
		try {
			const payload = JSON.parse(payloadJson);
			const mockActions = Array.isArray(payload.actions)
				? payload.actions.map(action => ({
					id: String(action.id ?? 'action'),
					label: String(action.label ?? 'OK'),
					iconName: String(action.iconName ?? 'emblem-ok-symbolic'),
					run: () => console.log(`glass-surfaces: Island test action '${action.label}' clicked`),
				}))
				: [];

			this._callbacks.onTrigger?.({
				...payload,
				actions: mockActions,
				bypassGrace: true,
			});
		} catch (error) {
			console.warn(`glass-surfaces: invalid Island test payload: ${error.message}`);
		}
	}

	UpdateBattery(key, percentage) {
		this._callbacks.onUpdateBattery?.({ key, battery: percentage });
	}

	SetExpanded(expanded) {
		this._callbacks.onSetExpanded?.(Boolean(expanded));
	}

	Dismiss() {
		this._callbacks.onDismiss?.();
	}

	TriggerOsd(iconName, label, level, maxLevel) {
		this._callbacks.onTriggerOsd?.({
			iconName: String(iconName || 'audio-volume-high-symbolic'),
			label: String(label || ''),
			level: Number(level),
			maxLevel: Number(maxLevel) > 0 ? Number(maxLevel) : 1,
		});
	}

	StartTimer(seconds, label) {
		this._callbacks.onStartTimer?.(Number(seconds) || 1500, String(label || 'Focus'));
	}

	PauseTimer() {
		this._callbacks.onPauseTimer?.();
	}

	StopTimer() {
		this._callbacks.onStopTimer?.();
	}

	TriggerNotification(title, body, appName) {
		this._callbacks.onTriggerNotification?.({
			title: String(title || 'Notification'),
			body: String(body || ''),
			appName: String(appName || 'App'),
		});
	}

	SetPrivacy(camera, mic, screen) {
		this._callbacks.onSetPrivacy?.({
			camera: Boolean(camera),
			micActive: Boolean(mic),
			screenRecording: Boolean(screen),
			micApps: mic ? ['Demo Call'] : [],
		});
	}

	ShelfAdd(value) {
		this._callbacks.onShelfAdd?.(String(value || ''));
	}

	ShelfClear() {
		this._callbacks.onShelfClear?.();
	}

	TriggerFaceId(state, detail, elapsedMs) {
		this._callbacks.onFaceId?.({
			state: String(state || 'scanning'),
			user: '',
			detail: String(detail || ''),
			similarity: 0,
			elapsedMs: Number(elapsedMs) || 0,
		});
	}

	destroy() {
		if (this._dbus) {
			try {
				this._dbus.unexport();
			} catch {
				// Already unexported.
			}

			this._dbus = null;
		}
	}
}
