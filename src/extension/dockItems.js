import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Dash from 'resource:///org/gnome/shell/ui/dash.js';
import * as IconGrid from 'resource:///org/gnome/shell/ui/iconGrid.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { ShellMountOperation } from 'resource:///org/gnome/shell/ui/shellMountOperation.js';

const RECENT_FILES = 8;

Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.Mount.prototype, 'eject_with_operation');
Gio._promisify(Gio.Mount.prototype, 'unmount_with_operation');

/** An icon drawn at the size it has below the pointer, so that growing never blurs it. */
export function sharpIcon(size, grow, create) {
	const { scale_factor: scale } = St.ThemeContext.get_for_stage(global.stage);
	const big = Math.ceil(size * (1 + grow));
	const icon = create(big);

	icon.set_scale(size / big, size / big);

	const holder = new St.Widget({
		layout_manager: new Clutter.FixedLayout(), width: size * scale, height: size * scale,
	});

	holder.add_child(icon);

	return holder;
}

export function open(uri, title) {
	try {
		Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context(0, -1));
	} catch (error) {
		Main.notifyError(title, error.message);
	}
}

/** A place in the dock. Emits menu-state-changed like the Shell's own app icons do. */
const PlaceItem = GObject.registerClass({
	Signals: { 'menu-state-changed': { param_types: [GObject.TYPE_BOOLEAN] } },
}, class GlassSurfacesPlaceItem extends Dash.DashItemContainer {
	_init(label, uri, gicon, grow) {
		super._init();

		this.uri = uri;
		/** Which side of the menu points at the icon. */
		this.menuSide = St.Side.BOTTOM;
		this._gicon = gicon;
		this._cancellable = new Gio.Cancellable();

		const button = new St.Button({ style_class: 'overview-tile', track_hover: true, can_focus: true });

		this.icon = new IconGrid.BaseIcon(label, {
			setSizeManually: true,
			showLabel: false,
			createIcon: size => sharpIcon(size, grow, big => new St.Icon({
				gicon: this._gicon, icon_size: big,
			})),
		});
		button.child = this.icon;
		button._delegate = this;
		button.connect('clicked', () => this.activate());
		this.setChild(button);
		this.setLabelText(label);
		this.connect('destroy', () => {
			this._cancellable.cancel();
			this._menu?.destroy();
			this._menu = null;
		});
	}

	activate() {
		open(this.uri, this._labelText);
	}

	setIcon(gicon) {
		if (!gicon.equal(this._gicon)) {
			this._gicon = gicon;
			this.icon.update();
		}
	}

	_openMenu(fill) {
		if (!this._menu) {
			this._menu = new PopupMenu.PopupMenu(this.child, 0.5, this.menuSide);
			this._menu.actor.hide();
			this._menu.connect('open-state-changed', (_menu, opened) => {
				this.emit('menu-state-changed', opened);
			});
			Main.uiGroup.add_child(this._menu.actor);
			this._menuManager = new PopupMenu.PopupMenuManager(this.child);
			this._menuManager.addMenu(this._menu);
		}

		this._menu.removeAll();
		fill(this._menu);
		this._menu.open();
	}
});

export const DownloadsItem = GObject.registerClass(
	class GlassSurfacesDownloadsItem extends PlaceItem {
		_init(path, grow) {
			super._init(GLib.path_get_basename(path), GLib.filename_to_uri(path, null),
				Gio.ThemedIcon.new('folder-download'), grow);

			this._dir = Gio.File.new_for_uri(this.uri);
			this._cachedFiles = undefined;
			this._cachedMtime = null;

			try {
				this._monitor = this._dir.monitor_directory(Gio.FileMonitorFlags.NONE, this._cancellable);
				this._monitor.connect('changed', (_monitor, _file, _other, event) => {
					if (event === Gio.FileMonitorEvent.CHANGED || event === Gio.FileMonitorEvent.ATTRIBUTE_CHANGED) {
						return;
					}

					this._prefetchSoon();
				});
			} catch {
				// Without directory monitoring, activate() checks mtime before reading.
			}

			this._idleId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
				this._idleId = 0;
				this._prefetch();
				return GLib.SOURCE_REMOVE;
			});

			this.connect('destroy', () => {
				this._monitor?.cancel();

				for (const name of ['_idleId', '_prefetchTimer']) {
					if (this[name]) {
						GLib.source_remove(this[name]);
						this[name] = 0;
					}
				}
			});
		}

		_prefetchSoon() {
			if (this._prefetchTimer) {
				GLib.source_remove(this._prefetchTimer);
			}

			this._prefetchTimer = GLib.timeout_add_once(GLib.PRIORITY_LOW, 1000, () => {
				this._prefetchTimer = 0;
				this._prefetch();
			});
		}

		async _folderMtime() {
			try {
				const info = await this._dir.query_info_async('time::modified',
					Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, this._cancellable);

				return info.get_attribute_uint64('time::modified');
			} catch {
				return null;
			}
		}

		async _prefetch() {
			try {
				const mtime = await this._folderMtime();
				const files = await this._latest();

				if (!this._cancellable.is_cancelled()) {
					this._cachedMtime = mtime;
					this._cachedFiles = files;
				}
			} catch {
				// Ignore errors during background prefetch.
			}
		}

		async activate() {
			let files = [];

			try {
				const mtime = await this._folderMtime();

				if (this._cachedFiles !== undefined && mtime !== null && mtime === this._cachedMtime) {
					files = this._cachedFiles;
				} else {
					files = await this._latest();
					this._cachedMtime = mtime;
					this._cachedFiles = files;
				}
			} catch (error) {
				if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
					return;
				}

				// The file manager explains what is wrong with the folder.
			}

			if (!files.length) {
				super.activate();
				return;
			}

			this._openMenu(menu => {
				for (const info of files) {
					const name = info.get_display_name();
					const uri = this._dir.get_child(info.get_name()).get_uri();
					const item = new PopupMenu.PopupImageMenuItem(name, info.get_icon());

					item.label.add_style_class_name('dock-file');
					item.label.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
					item.connect('activate', () => open(uri, name));
					menu.addMenuItem(item);
				}

				menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
				menu.addAction(`Open ${this._labelText}`, () => super.activate());
			});
		}

		async _latest() {
			const folder = await this._dir.enumerate_children_async(
				'standard::name,standard::display-name,standard::icon,standard::is-hidden,time::modified',
				Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, this._cancellable);
			const top = [];
			const time = info => info.get_attribute_uint64('time::modified');

			for (let batch; (batch = await folder.next_files_async(200, GLib.PRIORITY_DEFAULT, this._cancellable)).length;) {
				for (let i = 0; i < batch.length; i++) {
					const info = batch[i];

					if (info.get_is_hidden()) {
						continue;
					}

					const mtime = time(info);

					if (top.length === RECENT_FILES && mtime <= time(top[RECENT_FILES - 1])) {
						continue;
					}

					let pos = top.length;

					while (pos > 0 && time(top[pos - 1]) < mtime) {
						pos--;
					}

					top.splice(pos, 0, info);

					if (top.length > RECENT_FILES) {
						top.pop();
					}
				}
			}

			return top;
		}
	}
);

export const DriveItem = GObject.registerClass(
	class GlassSurfacesDriveItem extends PlaceItem {
		_init(mount, grow) {
			super._init(mount.get_name(), mount.get_root().get_uri(), mount.get_icon(), grow);

			this._mount = mount;

			const rightClick = new Clutter.ClickGesture({
				required_button: Clutter.BUTTON_SECONDARY,
				recognize_on_press: true,
			});

			rightClick.connect('recognize', () => this.popupMenu());
			this.child.add_action(rightClick);
			this.child.connect('popup-menu', () => this.popupMenu());
		}

		popupMenu() {
			this._openMenu(menu => {
				menu.addAction('Open', () => this.activate());

				if (this._mount.can_eject() || this._mount.can_unmount()) {
					menu.addAction(this._mount.can_eject() ? 'Eject' : 'Unmount', () => this._remove());
				}
			});
		}

		async _remove() {
			const mount = this._mount;
			const name = mount.get_name();
			// Asks what to do when a program still uses the drive.
			const operation = new ShellMountOperation(mount);
			const args = [Gio.MountUnmountFlags.NONE, operation.mountOp, null];

			try {
				await (mount.can_eject()
					? mount.eject_with_operation(...args)
					: mount.unmount_with_operation(...args));
			} catch (error) {
				// Already told, or cancelled in that dialog.
				if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.FAILED_HANDLED)) {
					Main.notifyError(name, error.message);
				}
			} finally {
				operation.close();
			}
		}
	}
);

export const TrashItem = GObject.registerClass(
	class GlassSurfacesTrashItem extends PlaceItem {
		_init(grow) {
			super._init('Trash', 'trash:///', Gio.ThemedIcon.new('user-trash'), grow);

			this._trash = Gio.File.new_for_uri(this.uri);
			this._syncTimer = 0;

			try {
				this._monitor = this._trash.monitor_directory(Gio.FileMonitorFlags.NONE, this._cancellable);
				this._monitor.connect('changed', () => this._syncSoon());
			} catch {
				// Without gvfs there is nothing to watch, and the icon stays empty.
			}

			this.connect('destroy', () => {
				this._monitor?.cancel();

				if (this._syncTimer) {
					GLib.source_remove(this._syncTimer);
					this._syncTimer = 0;
				}
			});
			this._sync();
		}

		_syncSoon() {
			if (this._syncTimer) {
				GLib.source_remove(this._syncTimer);
			}

			this._syncTimer = GLib.timeout_add_once(GLib.PRIORITY_LOW, 250, () => {
				this._syncTimer = 0;
				this._sync();
			});
		}

		async _sync() {
			try {
				const info = await this._trash.query_info_async('trash::item-count',
					Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, this._cancellable);

				this.setIcon(Gio.ThemedIcon.new(
					info.get_attribute_uint32('trash::item-count') > 0 ? 'user-trash-full' : 'user-trash'));
			} catch {
				// Cancelled, or no gvfs.
			}
		}
	}
);
