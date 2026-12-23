// Shows the menu that an app sends along with its tray icon (com.canonical.dbusmenu).
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { plainLabel } from './trayData.js';
import { call, reader } from './trayService.js';

const MENU = 'com.canonical.dbusmenu';
const MAX_DEPTH = 6;
const MAX_ENTRIES = 500;
const MAX_PICTURE = 1 << 20;
const LAYOUT = '(u(ia{sv}av))';

/** Turns an answer into plain objects, whatever is in it. */
function parse(value, budget = { left: MAX_ENTRIES }, depth = 0) {
	const { read, text, flag, number } = reader(value.get_child_value(1));
	const picture = read('icon-data', 'ay');
	const list = value.get_child_value(2);
	const children = [];

	for (let i = 0; depth < MAX_DEPTH && i < list.n_children() && budget.left > 0; i++) {
		const child = list.get_child_value(i).get_variant();

		if (child.is_of_type(new GLib.VariantType('(ia{sv}av)'))) {
			budget.left--;
			children.push(parse(child, budget, depth + 1));
		}
	}

	return {
		id: value.get_child_value(0).get_int32(),
		kind: text('type') === 'separator' ? 'separator' : children.length || text('children-display') === 'submenu' ? 'submenu' : 'entry',
		label: plainLabel(text('label')),
		enabled: flag('enabled', true),
		visible: flag('visible', true),
		mark: text('toggle-type'),
		on: number('toggle-state', 0) === 1,
		icon: picture && picture.get_size() > 0 && picture.get_size() < MAX_PICTURE ? Gio.BytesIcon.new(picture.get_data_as_bytes())
			: text('icon-name') ? Gio.ThemedIcon.new(text('icon-name')) : null,
		children,
	};
}

function ornament({ mark, on }) {
	switch (mark) {
	case 'checkmark':
		return on ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE;
	case 'radio':
		return on ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NO_DOT;
	default:
		return PopupMenu.Ornament.HIDDEN;
	}
}

export class TrayMenu {
	/**
	 * @param {Item} item
	 * @param {PopupMenu.PopupMenuSection} section to fill
	 */
	constructor(item, section) {
		this._item = item;
		this._section = section;
		// menu -> what it shows
		this._shown = new Map();
		this._subscription = item.connection.signal_subscribe(item.bus, MENU, null, item.menu, null, Gio.DBusSignalFlags.NONE,
			(_connection, _sender, _path, _iface, name) => {
				if (['LayoutUpdated', 'ItemsPropertiesUpdated'].includes(name)) {
					this._loadSoon();
				}
			});
	}

	destroy() {
		this._gone = true;
		this._item.connection.signal_unsubscribe(this._subscription);

		if (this._timer) {
			GLib.source_remove(this._timer);
		}

		if (this._opened) {
			this._event(0, 'closed');
		}
	}

	/** @returns {Promise<boolean>} whether there is anything to show */
	async open() {
		await this._prepare(0);
		await this._load();
		this._opened = true;
		this._event(0, 'opened');

		return !this._gone && this._section.numMenuItems > 0;
	}

	_call(method, signature, ...values) {
		return call(this._item.connection, this._item.bus, this._item.menu, MENU, method, new GLib.Variant(signature, values));
	}

	_event(id, name) {
		this._call('Event', '(isvu)', id, name, new GLib.Variant('i', 0), global.get_current_time()).catch(() => {});
	}

	/** Lets the app fill in a menu that it only makes when needed. */
	async _prepare(id) {
		try {
			const reply = await this._call('AboutToShow', '(i)', id);

			return reply.is_of_type(new GLib.VariantType('(b)')) && reply.deepUnpack()[0];
		} catch {
			// Not every app has this.
			return false;
		}
	}

	async _load() {
		const reply = await this._call('GetLayout', '(iias)', 0, -1, []);

		if (!this._gone && reply.is_of_type(new GLib.VariantType(LAYOUT))) {
			this._fill(this._section, parse(reply.get_child_value(1)).children);
		}
	}

	_loadSoon() {
		this._timer ??= GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 50, () => {
			this._timer = null;
			this._load().catch(error => console.debug(`glass-surfaces: tray menu: ${error.message}`));
		});
	}

	// Changes what is there where it can, so that a menu does not collapse below the pointer.
	_fill(menu, nodes) {
		const shape = nodes.map(({ id, kind }) => `${id} ${kind}`).join();
		const old = this._shown.get(menu);

		if (old?.shape !== shape) {
			menu.removeAll();
			this._shown.set(menu, { shape, items: nodes.map(node => this._create(menu, node)) });
		}

		this._shown.get(menu).items.forEach((item, index) => this._update(item, nodes[index]));
	}

	_create(menu, { id, kind }) {
		let item;

		switch (kind) {
		case 'separator':
			item = new PopupMenu.PopupSeparatorMenuItem();
			break;
		case 'submenu':
			item = new PopupMenu.PopupSubMenuMenuItem('', true);
			item.menu.connect('open-state-changed', async (_menu, open) => {
				this._event(id, open ? 'opened' : 'closed');

				if (open && await this._prepare(id) && !this._gone) {
					this._loadSoon();
				}
			});
			break;
		default:
			item = new PopupMenu.PopupImageMenuItem('', '');
			item.label.x_expand = true;
			item.connect('activate', () => this._event(id, 'clicked'));
		}

		menu.addMenuItem(item);
		item.connect('destroy', () => this._shown.delete(item.menu));

		return item;
	}

	_update(item, node) {
		item.visible = node.visible && (node.kind === 'separator' || Boolean(node.label || node.icon));

		if (node.kind === 'separator') {
			return;
		}

		const icon = item.icon ?? item._icon;

		item.label.text = node.label;
		item.setSensitive(node.enabled);
		item.setOrnament(ornament(node));
		icon.gicon = node.icon;
		icon.visible = Boolean(node.icon);

		if (node.kind === 'submenu') {
			this._fill(item.menu, node.children);
		}
	}
}
