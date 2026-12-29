// The icons of apps that run in the background: the pinned ones in the top bar, and all of them behind an arrow.
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { PopupAnimation } from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { Capsule } from './capsule.js';
import { Fold } from './fold.js';
import { board, inOrder, mergeOrder, slotAt } from './trayData.js';
import { TrayMenu } from './trayMenu.js';
import { acquire, release } from './trayService.js';

const COLUMNS = 4;
const CELL = 76;
const TITLE = 26;
const SLIDE = 260;

const ANY_BUTTON = St.ButtonMask.ONE | St.ButtonMask.TWO | St.ButtonMask.THREE;

/** An icon that passes everything on to its app. */
const ItemButton = GObject.registerClass({
	Signals: { 'wants-menu': {}, 'used': {} },
}, class GlassSurfacesTrayButton extends St.Button {
	_init(item, params) {
		super._init({ button_mask: ANY_BUTTON, track_hover: true, ...params });
		this.item = item;
		this.icon = new St.Icon({ fallback_icon_name: 'application-x-executable-symbolic' });
		this.connect('destroy', () => (this._gone = true));
		this.connect('clicked', (_button, button) => this._use(button));
		// The Menu key, and Shift+F10.
		this.connect('popup-menu', () => this.emit('wants-menu'));

		const scroll = new Clutter.ScrollController({
			flags: Clutter.ScrollControllerFlags.SCROLL_HORIZONTAL | Clutter.ScrollControllerFlags.SCROLL_VERTICAL
				| Clutter.ScrollControllerFlags.PHYSICAL_DIRECTION,
		});

		scroll.connect('scroll', (_controller, _sprite, _source, dx, dy) => this.item.scroll(dx, dy));
		this.add_action(scroll);
	}

	update() {
		this.icon.gicon = this.item.icon;
		this.accessible_name = this.item.name;
	}

	async _use(button) {
		// Half of it may peek out where there was no room. The card opens instead.
		if (this.opacity === 0) {
			return;
		}

		const { item } = this;
		const [x, y] = this.get_transformed_position().map(Math.round);

		if (button === Clutter.BUTTON_SECONDARY || (button !== Clutter.BUTTON_MIDDLE && item.onlyMenu)) {
			this.emit('wants-menu');
		} else if (button === Clutter.BUTTON_MIDDLE) {
			this.emit('used');
			item.activateSecond(x, y);
		} else {
			// Some only have a menu, and do not say so.
			const used = await item.activate(x, y);

			if (!this._gone) {
				this.emit(used ? 'used' : 'wants-menu');
			}
		}
	}
});

/** The pinned icons, of which only those that fit show. */
const Pins = GObject.registerClass(
	class GlassSurfacesTrayPins extends Fold {
		vfunc_allocate(box) {
			super.vfunc_allocate(box);
			this._child.opacity = 255;

			for (const button of this._child.get_children()) {
				// Rounding may take a pixel.
				button.opacity = button.allocation.x2 <= box.get_width() + 1 ? 255 : 0;
			}
		}
	}
);

/** All icons, in two parts. Dragging one puts it elsewhere. */
const Board = GObject.registerClass({
	Signals: { 'arranged': {} },
}, class GlassSurfacesTrayBoard extends St.Widget {
	_init(createButton) {
		super._init({ layout_manager: new Clutter.FixedLayout(), clip_to_allocation: false });

		const { scale_factor: scale } = St.ThemeContext.get_for_stage(global.stage);

		this._scale = scale;
		this._sizes = { columns: COLUMNS, width: CELL * scale, height: CELL * scale, title: TITLE * scale };
		this._createButton = createButton;
		// item -> its button
		this._cells = new Map();
		this.pinned = [];
		this.others = [];
		this.width = COLUMNS * CELL * scale;

		const title = text => {
			const label = new St.Label({ style_class: 'glass-tray-title', text });

			this.add_child(label);
			return label;
		};

		title('In the top bar');
		this._second = title('Only here');
		this._hints = ['Drag an icon here to keep it in the top bar', 'Drag an icon here to hide it from the top bar'].map(text => {
			const label = new St.Label({ style_class: 'glass-tray-hint', text, width: this.width });

			label.clutter_text.set({ line_wrap: true, ellipsize: Pango.EllipsizeMode.NONE });
			this.add_child(label);
			return label;
		});
		this.connect('destroy', () => (this._dragged = null));
	}

	get dragging() {
		return Boolean(this._dragged);
	}

	setItems(pinned, others) {
		const items = [...pinned, ...others];

		// Whoever is dragging puts everything in place on letting go.
		if (this._dragged && items.includes(this._dragged.item)) {
			return;
		}

		this._dragged = null;

		for (const [item, cell] of this._cells) {
			if (!items.includes(item)) {
				this._cells.delete(item);
				cell.destroy();
			}
		}

		const added = items.filter(item => !this._cells.has(item));

		added.forEach(item => this._cells.set(item, this._createCell(item)));
		this.pinned = pinned;
		this.others = others;

		for (const cell of this._cells.values()) {
			cell.update();
			cell.label_actor.text = cell.item.name;
		}

		this._arrange(added);
	}

	_createCell(item) {
		const box = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true });
		const cell = this._createButton(item, {
			style_class: 'glass-tray-cell', child: box, can_focus: true, width: this._sizes.width, height: this._sizes.height,
		});
		const label = new St.Label({ x_align: Clutter.ActorAlign.CENTER });
		const pan = new Clutter.PanGesture();

		box.add_child(cell.icon);
		box.add_child(label);
		cell.label_actor = label;
		pan.set_begin_threshold(8);
		pan.set_max_n_points(1);
		pan.connect('recognize', () => this._lift(cell, pan));
		pan.connect('pan-update', () => this._drag(pan));
		pan.connect('end', () => this._drop());
		pan.connect('cancel', () => this._drop());
		cell.add_action(pan);
		this.add_child(cell);

		return cell;
	}

	_lift(cell, pan) {
		const { x, y } = pan.get_begin_centroid_abs();

		this._dragged = { item: cell.item, cell, grabX: x - cell.x, grabY: y - cell.y };
		// Pressed buttons move by themselves already (kinetic.js), so this only stops the way to its place.
		['x', 'y'].forEach(name => cell.remove_transition(name));
		this.set_child_above_sibling(cell, null);
		this._drag(pan);
	}

	_drag(pan) {
		if (!this._dragged) {
			return;
		}

		const { item, cell, grabX, grabY } = this._dragged;
		const { x, y } = pan.get_centroid_abs();
		const without = list => list.filter(other => other !== item);
		const [pinned, others] = [without(this.pinned), without(this.others)];

		cell.set_position(x - grabX, y - grabY);

		const { isPinned, index } = slotAt(cell.x + cell.width / 2, cell.y + cell.height / 2, pinned.length, others.length, this._sizes);

		(isPinned ? pinned : others).splice(index, 0, item);

		if (pinned.some((other, i) => other !== this.pinned[i]) || others.some((other, i) => other !== this.others[i])) {
			this.pinned = pinned;
			this.others = others;
			this._arrange();
		}
	}

	_drop() {
		if (!this._dragged) {
			return;
		}

		this._dragged = null;
		this._arrange();
		this.emit('arranged');
	}

	_arrange(added = []) {
		const layoutKey = `${this.pinned.map(i => i.address).join(',')}|${this.others.map(i => i.address).join(',')}|${this._dragged?.item.address ?? ''}`;

		if (added.length === 0 && layoutKey === this._lastLayoutKey) {
			return;
		}

		this._lastLayoutKey = layoutKey;

		const places = board(this.pinned.length, this.others.length, this._sizes);
		// Nobody sees it get in place.
		const duration = this.mapped ? SLIDE : 0;
		const mode = Clutter.AnimationMode.EASE_OUT_CUBIC;

		for (const [items, spots] of [[this.pinned, places.pinned], [this.others, places.others]]) {
			items.forEach((item, index) => {
				if (item !== this._dragged?.item) {
					this._cells.get(item).ease({ ...spots[index], duration: added.includes(item) ? 0 : duration, mode });
				}
			});
		}

		this._second.ease({ y: places.second, duration, mode });
		this._hints[0].visible = !this.pinned.length;
		this._hints[1].visible = !this.others.length;
		this._hints[0].y = this._sizes.title;
		this._hints[1].y = places.second + this._sizes.title;
		this.ease({ height: places.height, duration, mode });
	}
});

export class Tray {
	constructor(settings) {
		this._settings = settings;
		this._capsule = new Capsule('Background apps');
		this._capsule.add_style_class_name('glass-tray-capsule');
		this._buttons = [];
		this._addCard();
		this._addBar();
		Main.panel.addToStatusArea('glass-surfaces-tray', this._capsule,
			['logo', 'media'].filter(name => Main.panel.statusArea[`glass-surfaces-${name}`]).length, 'left');
		// The extension makes nothing anew for these two, so a drag does not close the card.
		settings.connectObject('changed::tray-pinned', () => this._sync(), 'changed::tray-order', () => this._sync(), this);
		this._service = acquire(() => this._sync());
		this._sync();
	}

	destroy() {
		release();
		this._settings.disconnectObject(this);
		this._closeMenu();
		this._capsule.destroy();
		this._capsule = null;
	}

	_addBar() {
		const row = new St.BoxLayout({ style_class: 'glass-tray-row' });

		this._pins = new St.BoxLayout({ style_class: 'glass-tray-pins', y_align: Clutter.ActorAlign.CENTER });
		this._fold = new Pins(this._pins, Infinity);
		row.add_child(this._fold);
		row.add_child(new St.Icon({ style_class: 'glass-tray-arrow', icon_name: 'pan-down-symbolic', y_align: Clutter.ActorAlign.CENTER }));
		this._capsule.add_child(row);
		// A press on an icon is not one on the capsule, unless there was no room for the icon.
		this._capsule._clickGesture.connect('should-handle-sequence', (_gesture, event) =>
			!this._pins.get_children().some(button => button.opacity > 0 && button.contains(global.stage.get_event_actor(event))));
	}

	_addCard() {
		const { menu, card } = this._capsule;

		this._board = new Board((item, params) => this._createButton(item, params));
		this._board.connect('arranged', () => this._save());
		this._grid = new St.Bin({ style_class: 'glass-tray', child: this._board });
		card.actor.add_child(this._grid);

		// The menu of one app takes the place of the icons.
		this._header = new St.BoxLayout({ style_class: 'glass-tray-header', x_expand: true });

		const back = new St.Button({
			style_class: 'icon-button flat', icon_name: 'go-previous-symbolic', accessible_name: 'All icons', can_focus: true,
		});

		this._name = new St.Label({ style_class: 'glass-title', x_expand: true, y_align: Clutter.ActorAlign.CENTER });
		this._pin = new St.Button({ style_class: 'icon-button flat', icon_name: 'view-pin-symbolic', can_focus: true });
		back.connect('clicked', () => this._showGrid());
		this._pin.connect('clicked', () => this._togglePin());
		[back, this._name, this._pin].forEach(actor => this._header.add_child(actor));
		card.actor.add_child(this._header);

		// Some apps have long menus.
		this._section = new PopupMenu.PopupMenuSection();
		this._section.actor = new St.ScrollView({
			child: this._section.box, x_expand: true, overlay_scrollbars: true, hscrollbar_policy: St.PolicyType.NEVER,
		});
		this._section.actor._delegate = this._section;
		card.addMenuItem(this._section);
		this._showGrid();
		menu.connect('open-state-changed', (_menu, open) => {
			if (!open) {
				// What it shows stays while it melts away.
				this._closeMenu();
			} else if (!this._menu) {
				this._showGrid();
			}
		});
	}

	_createButton(item, params) {
		const button = new ItemButton(item, params);

		button.connect('wants-menu', () => this._openMenu(item, button));
		button.connect('used', () => this._capsule?.menu.close());

		return button;
	}

	_sync() {
		// The last answer of an app may come after the end.
		if (!this._capsule) {
			return;
		}

		const items = this._service.items.filter(({ ready, hidden }) => ready && !hidden);
		const order = this._settings.get_strv('tray-order');
		const pins = this._settings.get_strv('tray-pinned');
		const keys = inOrder([...new Set(items.map(({ key }) => key))], order);
		const sorted = keys.flatMap(key => items.filter(item => item.key === key));
		const pinned = sorted.filter(({ key }) => pins.includes(key));

		this._capsule.visible = items.length > 0;
		this._board.setItems(pinned, sorted.filter(item => !pinned.includes(item)));
		// One that calls for attention is not left behind the arrow.
		this._showInBar(sorted.filter(item => pinned.includes(item) || item.urgent));

		if (this._current && !items.includes(this._current)) {
			this._showGrid();
		}

		this._syncPin();
	}

	_showInBar(items) {
		const changed = items.length !== this._buttons.length
			|| items.some((item, index) => item !== this._buttons[index].item);

		if (changed) {
			this._buttons.forEach(button => button.destroy());
			this._buttons = items.map(item => {
				const button = this._createButton(item, { style_class: 'glass-tray-pin' });

				button.child = button.icon;
				this._pins.add_child(button);
				return button;
			});
		}

		this._buttons.forEach(button => button.update());

		if (changed) {
			this._fold.queue_relayout();
		}
	}

	_save() {
		const { pinned, others } = this._board;
		const keys = items => items.map(({ key }) => key);
		const present = keys([...pinned, ...others]);
		const absent = this._settings.get_strv('tray-pinned').filter(key => !present.includes(key));

		this._settings.set_strv('tray-order', mergeOrder(this._settings.get_strv('tray-order'), present));
		this._settings.set_strv('tray-pinned', [...new Set([...absent, ...keys(pinned)])]);
		// The same as before says nothing, but an app may have quit during the drag.
		this._sync();
	}

	_togglePin() {
		const pins = this._settings.get_strv('tray-pinned');
		const { key } = this._current;

		this._settings.set_strv('tray-pinned', pins.includes(key) ? pins.filter(pin => pin !== key) : [...pins, key]);
	}

	_syncPin() {
		if (this._current) {
			this._pin.checked = this._settings.get_strv('tray-pinned').includes(this._current.key);
			this._pin.accessible_name = this._pin.checked ? 'Remove from the top bar' : 'Keep in the top bar';
		}
	}

	async _openMenu(item, button) {
		const [x, y] = button.get_transformed_position().map(Math.round);

		this._closeMenu();

		if (!item.menu) {
			this._capsule.menu.close();
			item.contextMenu(x, y);
			return;
		}

		const menu = new TrayMenu(item, this._section);
		let filled = false;

		this._menu = menu;
		this._current = item;

		try {
			filled = await menu.open();
		} catch (error) {
			console.debug(`glass-surfaces: tray menu of ${item.name}: ${error.message}`);
		}

		// Something else was opened, or everything closed.
		if (this._menu !== menu) {
			return;
		}

		if (!filled) {
			this._showGrid();
			item.contextMenu(x, y);
			return;
		}

		this._name.text = item.name;
		this._syncPin();
		this._show(false);
		this._capsule.menu.open(PopupAnimation.FULL);
		this._section.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
	}

	_showGrid() {
		this._closeMenu();
		this._show(true);
	}

	_show(grid) {
		this._grid.visible = grid;
		this._header.visible = this._section.actor.visible = !grid;
	}

	_closeMenu() {
		this._menu?.destroy();
		this._menu = this._current = null;
	}
}
