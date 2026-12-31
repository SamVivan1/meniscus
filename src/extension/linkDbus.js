// Dedicated private session D-Bus service for Meniscus Link (`org.meniscus.Link`).
// Keeps its own DBusConnection so teardown is atomic and never collides with Shell names.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const BUS_NAME = 'org.meniscus.Link';
const OBJ_PATH = '/org/meniscus/Link';
const IFACE_NAME = 'org.meniscus.Link';

const IFACE_XML = `<node>
	<interface name="${IFACE_NAME}">
		<method name="ListDevices">
			<arg name="devices_json" type="s" direction="out"/>
		</method>
		<method name="GetLocalInfo">
			<arg name="info_json" type="s" direction="out"/>
		</method>
		<method name="Scan"/>
		<method name="ConnectHost">
			<arg name="address" type="s" direction="in"/>
			<arg name="ok" type="b" direction="out"/>
		</method>
		<method name="Pair">
			<arg name="device_id" type="s" direction="in"/>
			<arg name="ok" type="b" direction="out"/>
		</method>
		<method name="AcceptPair">
			<arg name="device_id" type="s" direction="in"/>
			<arg name="ok" type="b" direction="out"/>
		</method>
		<method name="RejectPair">
			<arg name="device_id" type="s" direction="in"/>
			<arg name="ok" type="b" direction="out"/>
		</method>
		<method name="Unpair">
			<arg name="device_id" type="s" direction="in"/>
			<arg name="ok" type="b" direction="out"/>
		</method>
		<method name="SendFiles">
			<arg name="device_id" type="s" direction="in"/>
			<arg name="paths" type="as" direction="in"/>
			<arg name="ok" type="b" direction="out"/>
		</method>
		<method name="SendText">
			<arg name="device_id" type="s" direction="in"/>
			<arg name="text" type="s" direction="in"/>
			<arg name="ok" type="b" direction="out"/>
		</method>
		<method name="SendUrl">
			<arg name="device_id" type="s" direction="in"/>
			<arg name="url" type="s" direction="in"/>
			<arg name="ok" type="b" direction="out"/>
		</method>
		<method name="SendClipboard">
			<arg name="device_id" type="s" direction="in"/>
			<arg name="text" type="s" direction="in"/>
			<arg name="ok" type="b" direction="out"/>
		</method>
		<method name="Ring">
			<arg name="device_id" type="s" direction="in"/>
			<arg name="ok" type="b" direction="out"/>
		</method>
		<method name="Ping">
			<arg name="device_id" type="s" direction="in"/>
			<arg name="message" type="s" direction="in"/>
			<arg name="ok" type="b" direction="out"/>
		</method>
		<method name="MountSftp">
			<arg name="device_id" type="s" direction="in"/>
			<arg name="open_in_files" type="b" direction="in"/>
			<arg name="ok" type="b" direction="out"/>
		</method>
		<method name="UnmountSftp">
			<arg name="device_id" type="s" direction="in"/>
			<arg name="ok" type="b" direction="out"/>
		</method>
		<method name="ExecuteRemoteCommand">
			<arg name="device_id" type="s" direction="in"/>
			<arg name="key" type="s" direction="in"/>
			<arg name="ok" type="b" direction="out"/>
		</method>
		<signal name="DevicesChanged">
			<arg name="devices_json" type="s"/>
		</signal>
		<signal name="TransferProgress">
			<arg name="progress_json" type="s"/>
		</signal>
	</interface>
</node>`;

export class LinkDbusService {
	constructor(handlers) {
		this._handlers = handlers;
		this._conn = null;
		this._regId = 0;
		this._nameId = 0;
		this._emitTimerId = 0;
		this._pendingDevices = null;
		this._destroyed = false;

		this._open();
	}

	async _open() {
		try {
			const address = Gio.dbus_address_get_for_bus_sync(Gio.BusType.SESSION, null);

			this._conn = await new Promise((resolve, reject) => {
				Gio.DBusConnection.new_for_address(
					address,
					Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
					null,
					null,
					(src, res) => {
						try {
							resolve(Gio.DBusConnection.new_for_address_finish(res));
						} catch (err) {
							reject(err);
						}
					}
				);
			});

			if (this._destroyed) {
				this._closeConn();
				return;
			}

			const nodeInfo = Gio.DBusNodeInfo.new_for_xml(IFACE_XML);
			const ifaceInfo = nodeInfo.lookup_interface(IFACE_NAME);

			this._regId = this._conn.register_object(
				OBJ_PATH,
				ifaceInfo,
				(conn, sender, path, iface, method, params, invocation) => {
					this._dispatch(method, params, invocation);
				},
				null,
				null
			);

			this._nameId = Gio.bus_own_name_on_connection(
				this._conn,
				BUS_NAME,
				Gio.BusNameOwnerFlags.REPLACE,
				null,
				null
			);
		} catch (error) {
			console.warn(`meniscus-link: D-Bus service unavailable: ${error.message}`);
		}
	}

	_dispatch(method, params, invocation) {
		const h = this._handlers;

		try {
			switch (method) {
			case 'ListDevices':
				invocation.return_value(new GLib.Variant('(s)', [JSON.stringify(h.listDevices())]));
				return;
			case 'GetLocalInfo':
				invocation.return_value(new GLib.Variant('(s)', [JSON.stringify(h.getLocalInfo())]));
				return;
			case 'Scan':
				h.scan();
				invocation.return_value(null);
				return;
			case 'ConnectHost': {
				const [addr] = params.deepUnpack();

				invocation.return_value(new GLib.Variant('(b)', [Boolean(h.connectHost(addr))]));
				return;
			}
			case 'Pair': {
				const [id] = params.deepUnpack();

				Promise.resolve(h.pair(id))
					.then(ok => invocation.return_value(new GLib.Variant('(b)', [Boolean(ok)])))
					.catch(err => invocation.return_dbus_error('org.meniscus.Link.Error', err.message));
				return;
			}
			case 'AcceptPair': {
				const [id] = params.deepUnpack();

				invocation.return_value(new GLib.Variant('(b)', [Boolean(h.acceptPair(id))]));
				return;
			}
			case 'RejectPair': {
				const [id] = params.deepUnpack();

				invocation.return_value(new GLib.Variant('(b)', [Boolean(h.rejectPair(id))]));
				return;
			}
			case 'Unpair': {
				const [id] = params.deepUnpack();

				invocation.return_value(new GLib.Variant('(b)', [Boolean(h.unpair(id))]));
				return;
			}
			case 'SendFiles': {
				const [id, paths] = params.deepUnpack();

				Promise.resolve(h.sendFiles(id, paths))
					.then(ok => invocation.return_value(new GLib.Variant('(b)', [Boolean(ok)])))
					.catch(err => invocation.return_dbus_error('org.meniscus.Link.Error', err.message));
				return;
			}
			case 'SendText': {
				const [id, text] = params.deepUnpack();

				Promise.resolve(h.sendText(id, text))
					.then(ok => invocation.return_value(new GLib.Variant('(b)', [Boolean(ok)])))
					.catch(err => invocation.return_dbus_error('org.meniscus.Link.Error', err.message));
				return;
			}
			case 'SendUrl': {
				const [id, url] = params.deepUnpack();

				Promise.resolve(h.sendUrl(id, url))
					.then(ok => invocation.return_value(new GLib.Variant('(b)', [Boolean(ok)])))
					.catch(err => invocation.return_dbus_error('org.meniscus.Link.Error', err.message));
				return;
			}
			case 'SendClipboard': {
				const [id, text] = params.deepUnpack();

				Promise.resolve(h.sendClipboard(id, text))
					.then(ok => invocation.return_value(new GLib.Variant('(b)', [Boolean(ok)])))
					.catch(err => invocation.return_dbus_error('org.meniscus.Link.Error', err.message));
				return;
			}
			case 'Ring': {
				const [id] = params.deepUnpack();

				invocation.return_value(new GLib.Variant('(b)', [Boolean(h.ring(id))]));
				return;
			}
			case 'Ping': {
				const [id, msg] = params.deepUnpack();

				invocation.return_value(new GLib.Variant('(b)', [Boolean(h.ping(id, msg))]));
				return;
			}
			case 'MountSftp': {
				const [id, openInFiles] = params.deepUnpack();

				invocation.return_value(new GLib.Variant('(b)', [Boolean(h.mountSftp(id, openInFiles))]));
				return;
			}
			case 'UnmountSftp': {
				const [id] = params.deepUnpack();

				invocation.return_value(new GLib.Variant('(b)', [Boolean(h.unmountSftp(id))]));
				return;
			}
			case 'ExecuteRemoteCommand': {
				const [id, key] = params.deepUnpack();

				invocation.return_value(new GLib.Variant('(b)', [Boolean(h.executeRemoteCommand(id, key))]));
				return;
			}
			default:
				invocation.return_dbus_error('org.freedesktop.DBus.Error.UnknownMethod', `Unknown method ${method}`);
			}
		} catch (error) {
			invocation.return_dbus_error('org.meniscus.Link.Error', error.message);
		}
	}

	emitDevicesChanged(devices) {
		if (this._destroyed) {
			return;
		}

		this._pendingDevices = devices;

		if (this._emitTimerId) {
			return;
		}

		this._emitTimerId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 100, () => {
			this._emitTimerId = 0;
			if (!this._conn || this._destroyed || this._pendingDevices === null) {
				return;
			}

			try {
				this._conn.emit_signal(
					null,
					OBJ_PATH,
					IFACE_NAME,
					'DevicesChanged',
					new GLib.Variant('(s)', [JSON.stringify(this._pendingDevices)])
				);
			} catch {}
			this._pendingDevices = null;
		});
	}

	emitTransferProgress(info) {
		if (!this._conn || this._destroyed) {
			return;
		}

		try {
			this._conn.emit_signal(
				null,
				OBJ_PATH,
				IFACE_NAME,
				'TransferProgress',
				new GLib.Variant('(s)', [JSON.stringify(info)])
			);
		} catch {}
	}

	_closeConn() {
		if (this._regId && this._conn) {
			try {
				this._conn.unregister_object(this._regId);
			} catch {}
			this._regId = 0;
		}

		if (this._nameId) {
			try {
				Gio.bus_unown_name(this._nameId);
			} catch {}
			this._nameId = 0;
		}

		if (this._conn) {
			try {
				this._conn.close_sync(null);
			} catch {}
			this._conn = null;
		}
	}

	destroy() {
		this._destroyed = true;

		if (this._emitTimerId) {
			GLib.source_remove(this._emitTimerId);
			this._emitTimerId = 0;
		}

		this._closeConn();
	}
}
