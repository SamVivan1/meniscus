// The other end of the tray: apps register their icons here (StatusNotifierItem).
//
// It has a connection of its own. Another extension would otherwise share the name with us, as both live in the Shell,
// and closing it takes every subscription and call along.
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import { bestPicture, identify, parseService } from './trayData.js';

const WATCHER = 'org.kde.StatusNotifierWatcher';
const ITEM = 'org.kde.StatusNotifierItem';
const PROPERTIES = 'org.freedesktop.DBus.Properties';

// Nobody has this many, but something broken may register forever.
const MAX_ITEMS = 64;
const TIMEOUT = 3000;
// Some apps animate their icon by sending one after the other.
const REFRESH = 100;
const ICON_SIZE = 64;
const THEME_RESCAN_MS = 5000;
const DECODER = new TextDecoder();
const iconThemes = new Map();

function getIconTheme(folder) {
	let entry = iconThemes.get(folder);

	if (!entry) {
		const theme = new St.IconTheme();

		if (folder) {
			theme.append_search_path(folder);
		}

		entry = { theme, lastScan: GLib.get_monotonic_time() / 1000 };
		iconThemes.set(folder, entry);
	}

	return entry;
}

function fnv1a32(bytes) {
	let hash = 0x811c9dc5;

	for (let i = 0; i < bytes.length; i++) {
		hash ^= bytes[i];
		hash = Math.imul(hash, 0x01000193);
	}

	return hash >>> 0;
}

const WATCHER_XML = `<node><interface name="${WATCHER}">
	<method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method>
	<method name="RegisterStatusNotifierHost"><arg type="s" direction="in"/></method>
	<property name="RegisteredStatusNotifierItems" type="as" access="read"/>
	<property name="IsStatusNotifierHostRegistered" type="b" access="read"/>
	<property name="ProtocolVersion" type="i" access="read"/>
	<signal name="StatusNotifierItemRegistered"><arg type="s"/></signal>
	<signal name="StatusNotifierItemUnregistered"><arg type="s"/></signal>
	<signal name="StatusNotifierHostRegistered"/>
	<signal name="StatusNotifierHostUnregistered"/>
</interface></node>`;

Gio._promisify(Gio.File.prototype, 'load_contents_async');

const isUnknownMethod = error => error.matches?.(Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD)
	|| error.matches?.(Gio.DBusError, Gio.DBusError.UNKNOWN_INTERFACE);

function sleep(ms) {
	return new Promise(resolve => GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, resolve));
}

/** Asks an app for something. It never starts one, and never waits for long. */
export function call(connection, bus, path, iface, method, parameters = null) {
	return new Promise((resolve, reject) => {
		connection.call(bus, path, iface, method, parameters, null, Gio.DBusCallFlags.NO_AUTO_START, TIMEOUT, null,
			(_connection, result) => {
				try {
					resolve(connection.call_finish(result));
				} catch (error) {
					reject(error);
				}
			});
	});
}

/** Reads a{sv}, where anything of another type than expected counts as missing. */
export function reader(dictionary) {
	const read = (name, type) => dictionary.lookup_value(name, new GLib.VariantType(type));

	return {
		read,
		text: name => (read(name, 's') ?? read(name, 'o'))?.get_string()[0] ?? '',
		flag: (name, fallback) => read(name, 'b')?.get_boolean() ?? fallback,
		number: (name, fallback) => read(name, 'i')?.get_int32() ?? fallback,
	};
}

function picture(value, previousKey) {
	const found = Array.from({ length: Math.min(value?.n_children() ?? 0, 16) }, (_, index) => {
		const [width, height, data] = [0, 1, 2].map(part => value.get_child_value(index).get_child_value(part));

		return { width: width.get_int32(), height: height.get_int32(), bytes: data.get_size(), data };
	});
	const best = bestPicture(found, ICON_SIZE);

	if (!best) {
		return null;
	}

	const { width, height, data } = best;
	const raw = data.get_data_as_bytes();
	const key = `p:${width}x${height}:${raw.get_size()}:${fnv1a32(raw.toArray())}`;

	if (key === previousKey) {
		return { key, unchanged: true, icon: null };
	}

	const content = St.ImageContent.new_with_preferred_size(width, height);

	content.set_bytes(global.stage.context.get_backend().get_cogl_context(), raw,
		Cogl.PixelFormat.ARGB_8888, width, height, width * 4);

	return { key, unchanged: false, icon: content };
}

function named(name, themeEntry, folder, previousKey) {
	if (!name) {
		return null;
	}

	const key = `n:${folder}:${name}`;

	if (key === previousKey) {
		return { key, unchanged: true, icon: null };
	}

	if (GLib.path_is_absolute(name)) {
		return GLib.file_test(name, GLib.FileTest.IS_REGULAR)
			? { key, unchanged: false, icon: Gio.FileIcon.new(Gio.File.new_for_path(name)) }
			: null;
	}

	const { theme } = themeEntry;
	const now = GLib.get_monotonic_time() / 1000;

	// Apps add files as they go.
	if (now - themeEntry.lastScan >= THEME_RESCAN_MS) {
		themeEntry.lastScan = now;
		theme.rescan_if_needed();
	}

	if (folder) {
		const file = theme.lookup_icon(name, ICON_SIZE, St.IconLookupFlags.FORCE_SIZE)?.get_filename();

		// Everything else comes from the theme, which also recolors symbolic icons.
		if (file?.startsWith(folder)) {
			return { key, unchanged: false, icon: Gio.FileIcon.new(Gio.File.new_for_path(file)) };
		}
	}

	return theme.has_icon(name) ? { key, unchanged: false, icon: Gio.ThemedIcon.new(name) } : null;
}

/** One icon, as its app describes it. */
class Item {
	constructor(connection, service, bus, path, onChange) {
		// The name it came with. Some hide their icon by giving up just that.
		this.service = service;
		this.bus = bus;
		this.path = path;
		this.connection = connection;
		this.address = bus + path;
		this.ready = false;
		this._onChange = onChange;
		this._subscriptions = [ITEM, PROPERTIES].map(iface => connection.signal_subscribe(bus, iface, null, path, null,
			Gio.DBusSignalFlags.NONE, () => this._refreshSoon()));
	}

	destroy() {
		this._gone = true;
		this._subscriptions.forEach(id => this.connection.signal_unsubscribe(id));

		if (this._timer) {
			GLib.source_remove(this._timer);
		}
	}

	/** Some register a moment before they can answer. */
	async start() {
		for (let left = 3; left; left--) {
			try {
				await this.refresh();
				return;
			} catch (error) {
				if (left === 1 || this._gone) {
					throw error;
				}

				await sleep(400);
			}
		}
	}

	async refresh() {
		const [reply, program] = await Promise.all([
			call(this.connection, this.bus, this.path, PROPERTIES, 'GetAll', new GLib.Variant('(s)', [ITEM])),
			this._program ?? this._findProgram(),
		]);

		if (this._gone) {
			return;
		}

		const { read, text, flag } = reader(reply.get_child_value(0));
		const id = text('Id').slice(0, 200);

		if (!id && !text('IconName') && !read('IconPixmap', 'a(iiay)')) {
			throw new Error('this is not a tray icon');
		}

		this._program = program;
		this.key = identify(id, program) || this.path;
		this.name = (text('Title') || read('ToolTip', '(sa(iiay)ss)')?.get_child_value(2).get_string()[0] || program || id).slice(0, 200);
		this.hidden = text('Status') === 'Passive';
		this.urgent = text('Status') === 'NeedsAttention';
		this.onlyMenu = flag('ItemIsMenu', false);
		this.menu = GLib.Variant.is_object_path(text('Menu')) && text('Menu') !== '/NO_DBUSMENU' ? text('Menu') : null;

		const folder = GLib.path_is_absolute(text('IconThemePath')) ? text('IconThemePath') : '';

		// Reading a theme is slow, and some icons change all the time.
		if (!this._themeEntry || folder !== this._folder) {
			this._folder = folder;
			this._themeEntry = getIconTheme(folder);
		}

		const kinds = this.urgent ? ['AttentionIcon', 'Icon'] : ['Icon'];
		const resolved = kinds.reduce((found, kind) => found
			?? named(text(`${kind}Name`), this._themeEntry, this._folder, this._iconKey)
			?? picture(read(`${kind}Pixmap`, 'a(iiay)'), this._iconKey), null);

		if (resolved) {
			if (!resolved.unchanged || !this.icon) {
				this.icon = resolved.icon;
			}

			this._iconKey = resolved.key;
		} else if (this._iconKey !== 'fallback' || !this.icon) {
			this.icon = Gio.ThemedIcon.new('application-x-executable-symbolic');
			this._iconKey = 'fallback';
		}

		this.ready = true;
		this._onChange();
	}

	async _findProgram() {
		try {
			const reply = await call(this.connection, 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
				'GetConnectionUnixProcessID', new GLib.Variant('(s)', [this.bus]));
			const [name] = await Gio.File.new_for_path(`/proc/${reply.get_child_value(0).get_uint32()}/comm`).load_contents_async(null);

			return DECODER.decode(name).trim();
		} catch {
			return '';
		}
	}

	_refreshSoon() {
		this._timer ??= GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, REFRESH, () => {
			this._timer = null;
			this.refresh().catch(error => console.debug(`glass-surfaces: tray: ${this.address}: ${error.message}`));
		});
	}

	/** @returns {Promise<boolean>} false when the app has no such thing */
	async _tell(method, signature, ...values) {
		try {
			await call(this.connection, this.bus, this.path, ITEM, method, new GLib.Variant(signature, values));
			return true;
		} catch (error) {
			return !isUnknownMethod(error);
		}
	}

	async activate(x, y) {
		await this._allowFocus();
		return this._tell('Activate', '(ii)', x, y);
	}

	async activateSecond(x, y) {
		await this._allowFocus();
		return await this._tell('SecondaryActivate', '(ii)', x, y)
			|| this._tell('XAyatanaSecondaryActivate', '(u)', global.get_current_time());
	}

	contextMenu(x, y) {
		return this._tell('ContextMenu', '(ii)', x, y);
	}

	scroll(dx, dy) {
		// Ayatana counts downwards, everyone else like a mouse wheel.
		const down = this.path.startsWith('/org/ayatana/') ? 1 : -1;

		if (dx || dy) {
			this._tell('Scroll', '(is)', Math.round((dy || dx) * 120) * down, dy ? 'vertical' : 'horizontal');
		}
	}

	// Without this the Shell only says that the window is ready.
	_allowFocus() {
		const token = global.create_app_launch_context(0, -1).get_startup_notify_id(null, []);

		return token ? this._tell('ProvideXdgActivationToken', '(s)', token) : null;
	}
}

class TrayService {
	constructor() {
		this.items = [];
		this._cancellable = new Gio.Cancellable();
		Gio.DBusConnection.new_for_address(Gio.dbus_address_get_for_bus_sync(Gio.BusType.SESSION, null),
			Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, null,
			this._cancellable, (_source, result) => {
				try {
					this._start(Gio.DBusConnection.new_for_address_finish(result));
				} catch (error) {
					if (!this._cancellable.is_cancelled()) {
						console.error(`glass-surfaces: tray: ${error.message}`);
					}
				}
			});
	}

	_start(connection) {
		if (this._cancellable.is_cancelled()) {
			connection.close(null, null);
			return;
		}

		const service = this;

		this._connection = connection;
		this._exported = Gio.DBusExportedObject.wrapJSObject(WATCHER_XML, {
			RegisterStatusNotifierItemAsync([name], invocation) {
				const { bus, path } = parseService(name, invocation.get_sender());

				if (Gio.dbus_is_name(bus) && GLib.Variant.is_object_path(path)) {
					service._add(bus, path);
					invocation.return_value(null);
				} else {
					invocation.return_error_literal(Gio.DBusError, Gio.DBusError.INVALID_ARGS, 'Neither a name nor a path');
				}
			},
			RegisterStatusNotifierHost() {},
			get RegisteredStatusNotifierItems() {
				return service.items.filter(({ ready }) => ready).map(({ address }) => address);
			},
			IsStatusNotifierHostRegistered: true,
			ProtocolVersion: 0,
		});
		this._exported.export(connection, '/StatusNotifierWatcher');
		this._ownerSub = connection.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged', '/org/freedesktop/DBus', null,
			Gio.DBusSignalFlags.NONE, (_connection, _sender, _path, _iface, _signal, parameters) => {
				const [name, , owner] = parameters.deepUnpack();

				if (!owner) {
					this.items.filter(({ bus, service: own }) => bus === name || own === name).forEach(item => this._remove(item));
				}
			});
		// Waits in line when another one has it.
		this._name = Gio.bus_own_name_on_connection(connection, WATCHER, Gio.BusNameOwnerFlags.NONE,
			() => this._discover(), () => this._yield());
	}

	stop() {
		// Apps that do not register again are found by this after the lock screen.
		known = this.items.map(({ service: name, path }) => [name, path]);
		this._cancellable.cancel();
		this.items.forEach(item => item.destroy());
		this.items = [];
		iconThemes.clear();

		if (this._connection) {
			if (this._ownerSub) {
				this._connection.signal_unsubscribe(this._ownerSub);
				this._ownerSub = 0;
			}

			if (this._name) {
				Gio.bus_unown_name(this._name);
			}

			this._exported.unexport();
			this._connection.close(null, null);
		}
	}

	_yield() {
		if (!this._cancellable.is_cancelled()) {
			console.warn('glass-surfaces: another extension shows the tray icons, so ours stay hidden. Turn off one of the two.');
			this.items.forEach(item => item.destroy());
			this.items = [];
			this._changed();
		}
	}

	async _discover() {
		this._exported.emit_signal('StatusNotifierHostRegistered', null);
		known.forEach(([bus, path]) => this._add(bus, path));

		try {
			const reply = await call(this._connection, 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames');

			reply.deepUnpack()[0].filter(name => name.startsWith(`${ITEM}-`))
				.forEach(name => this._add(name, '/StatusNotifierItem'));
		} catch (error) {
			console.debug(`glass-surfaces: tray: ${error.message}`);
		}
	}

	async _add(name, path) {
		let item;

		try {
			// The same icon may come under two names.
			const bus = name.startsWith(':') ? name : (await call(this._connection, 'org.freedesktop.DBus', '/org/freedesktop/DBus',
				'org.freedesktop.DBus', 'GetNameOwner', new GLib.Variant('(s)', [name]))).deepUnpack()[0];

			const same = this.items.find(({ address }) => address === bus + path);

			if (same && name !== bus) {
				same.service = name;
			}

			if (same || this._cancellable.is_cancelled() || this.items.length >= MAX_ITEMS) {
				return;
			}

			item = new Item(this._connection, name, bus, path, () => this._changed());
			this.items.push(item);
			await item.start();

			if (this.items.includes(item)) {
				this._exported.emit_signal('StatusNotifierItemRegistered', new GLib.Variant('(s)', [item.address]));
			}
		} catch (error) {
			console.debug(`glass-surfaces: tray: ${name}${path}: ${error.message}`);

			if (item) {
				this._remove(item);
			}
		}
	}

	_remove(item) {
		if (!this.items.includes(item)) {
			return;
		}

		this.items = this.items.filter(other => other !== item);
		item.destroy();

		if (item.ready) {
			this._exported.emit_signal('StatusNotifierItemUnregistered', new GLib.Variant('(s)', [item.address]));
			this._changed();
		}
	}

	_changed() {
		this.onChange?.();
	}
}

let known = [];
let service = null;
let leaving = 0;

/** Every change of a setting makes the tray anew. The apps behind it stay connected meanwhile. */
export function acquire(onChange) {
	if (leaving) {
		GLib.source_remove(leaving);
		leaving = 0;
	}

	service ??= new TrayService();
	service.onChange = onChange;

	return service;
}

export function release() {
	if (!service) {
		return;
	}

	service.onChange = null;
	leaving ||= GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => {
		leaving = 0;
		service.stop();
		service = null;
	});
}
