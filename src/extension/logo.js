// A logo in the top bar, with what one looks for behind it: this computer, a few apps, and the way out.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { Capsule } from './capsule.js';
import { open } from './dockItems.js';

const RECENT_FILES = 8;

// The first one that is installed.
const MONITORS = ['org.gnome.Resources.desktop', 'net.nokyan.Resources.desktop', 'org.gnome.SystemMonitor.desktop',
	'io.missioncenter.MissionCenter.desktop', 'gnome-system-monitor.desktop'];
const EXTENSIONS = ['com.mattjakeman.ExtensionManager.desktop', 'org.gnome.Extensions.desktop',
	'org.gnome.Shell.Extensions.desktop'];
const TERMINALS = ['org.gnome.Ptyxis.desktop', 'org.gnome.Console.desktop', 'org.gnome.Terminal.desktop'];
const STORES = ['org.gnome.Software.desktop', 'snap-store_snap-store.desktop'];

const POWER = [
	['lock-screen', 'can-lock-screen', 'Lock'],
	['suspend', 'can-suspend', 'Suspend'],
	['logout', 'can-logout', 'Log Out'],
	['restart', 'can-restart', 'Restart'],
	['power-off', 'can-power-off', 'Power Off'],
];

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');

const firstApp = ids => ids.map(id => Shell.AppSystem.get_default().lookup_app(id)).find(Boolean);

/** The chosen logo, or the one of the icon theme when that is missing. */
function logoIcon(settings) {
	const file = Gio.File.new_for_path(settings.get_string('logo-file'));
	const distro = GLib.get_os_info('LOGO');

	switch (settings.get_string('logo-icon')) {
	case 'file':
		if (settings.get_string('logo-file') && file.query_exists(null)) {
			return Gio.FileIcon.new(file);
		}

		break;
	case 'distro':
		if (distro) {
			return Gio.ThemedIcon.new_from_names([`${distro}-symbolic`, distro, 'start-here-symbolic']);
		}

		break;
	}

	return Gio.ThemedIcon.new('start-here-symbolic');
}

export class Logo {
	/** On the lock screen as well. */
	static onLock = true;

	constructor(settings, _path, locked) {
		const icon = new St.Icon({ style_class: 'system-status-icon', gicon: logoIcon(settings) });

		this._cancellable = new Gio.Cancellable();

		// Just the picture: nobody gets to a terminal without the password.
		if (locked) {
			this._capsule = new PanelMenu.Button(0, 'Logo', true);
			this._capsule.setSensitive(false);
			this._capsule.add_child(icon);
			Main.panel.addToStatusArea('glass-surfaces-logo', this._capsule, 0, 'left');
			return;
		}

		this._capsule = new Capsule('Logo menu');
		this._capsule.add_child(icon);
		this._fill(this._capsule.card);
		this._capsule.menu.connect('open-state-changed', (_menu, opened) => opened && this._refresh());
		this._recentFile = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/recently-used.xbel`);

		try {
			this._recentMonitor = this._recentFile.monitor_file(Gio.FileMonitorFlags.NONE, this._cancellable);
			this._recentMonitor.connect('changed', () => this._loadRecentSoon());
		} catch {
			// Fall back to loading on menu open.
		}

		this._recentIdleId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
			this._recentIdleId = 0;
			this._loadRecent();
			return GLib.SOURCE_REMOVE;
		});
		Main.panel.addToStatusArea('glass-surfaces-logo', this._capsule, 0, 'left');
	}

	destroy() {
		this._cancellable.cancel();
		this._recentMonitor?.cancel();

		for (const name of ['_recentIdleId', '_recentTimer']) {
			if (this[name]) {
				GLib.source_remove(this[name]);
				this[name] = 0;
			}
		}

		this._dialog?.destroy();
		this._capsule.destroy();
	}

	_loadRecentSoon() {
		if (this._recentTimer) {
			GLib.source_remove(this._recentTimer);
		}

		this._recentTimer = GLib.timeout_add_once(GLib.PRIORITY_LOW, 500, () => {
			this._recentTimer = 0;
			this._loadRecent();
		});
	}

	_fill(card) {
		const divide = () => card.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

		this._addApp(card, 'About This Computer', 'computer-symbolic', ['gnome-about-panel.desktop']);
		this._addApp(card, 'System Settings', 'preferences-system-symbolic', ['org.gnome.Settings.desktop']);
		divide();
		card.addAction('App Grid', () => Main.overview.showApps(), 'view-app-grid-symbolic');
		this._recent = this._addList(card, 'Recent Files', 'document-open-recent-symbolic');
		divide();
		this._addApp(card, 'Software', 'system-software-install-symbolic',
			[Gio.AppInfo.get_default_for_type('x-scheme-handler/appstream', true)?.get_id() ?? '', ...STORES]);
		this._addApp(card, 'System Monitor',
			// Not in every icon theme; the other one is a speedometer.
			Gio.ThemedIcon.new_from_names(['utilities-system-monitor-symbolic', 'power-profile-performance-symbolic']), MONITORS);

		// Knows which terminal was chosen as the default.
		if (GLib.find_program_in_path('xdg-terminal-exec')) {
			card.addAction('Terminal', () => this._openTerminal(), 'utilities-terminal-symbolic');
		} else {
			this._addApp(card, 'Terminal', 'utilities-terminal-symbolic', TERMINALS);
		}

		this._addApp(card, 'Extensions', 'application-x-addon-symbolic', EXTENSIONS);
		divide();
		this._running = this._addList(card, 'Force Quit', 'process-stop-symbolic');
		divide();
		this._addPower(card);
	}

	_addApp(card, title, icon, ids) {
		const app = firstApp(ids);

		if (app) {
			card.addAction(title, () => {
				Main.overview.hide();
				app.activate();
			}, icon);
		}
	}

	_addList(card, title, icon) {
		const item = new PopupMenu.PopupSubMenuMenuItem(title, true);

		item.icon.icon_name = icon;
		item.visible = false;
		card.addMenuItem(item);

		return item;
	}

	_addPower(card) {
		const actions = SystemActions.getDefault();
		const row = new PopupMenu.PopupBaseMenuItem({ activate: false, hover: false, can_focus: false });
		const box = new St.BoxLayout({ style_class: 'glass-actions', x_expand: true, x_align: Clutter.ActorAlign.CENTER });

		for (const [id, available, name] of POWER) {
			const button = new St.Button({
				style_class: 'icon-button', can_focus: true, accessible_name: name, icon_name: actions.getIconName(id),
			});

			actions.bind_property(available, button, 'visible', GObject.BindingFlags.SYNC_CREATE);
			button.connect('clicked', () => {
				this._capsule.menu.close();
				actions.activateAction(id);
			});
			box.add_child(button);
		}

		row.add_child(box);
		card.addMenuItem(row);
	}

	_refresh() {
		SystemActions.getDefault().forceUpdate();

		if (!this._recentMonitor || this._etag === undefined) {
			this._loadRecent();
		}

		this._running.menu.removeAll();

		for (const app of Shell.AppSystem.get_default().get_running()) {
			const item = new PopupMenu.PopupImageMenuItem(app.get_name(), app.get_icon());

			item.connect('activate', () => this._forceQuit(app));
			this._running.menu.addMenuItem(item);
		}

		this._running.visible = !this._running.menu.isEmpty();
	}

	_openTerminal() {
		try {
			Main.overview.hide();
			Gio.AppInfo.create_from_commandline('xdg-terminal-exec', 'Terminal', Gio.AppInfoCreateFlags.NONE)
				.launch([], global.create_app_launch_context(0, -1));
		} catch (error) {
			Main.notifyError('Terminal', error.message);
		}
	}

	_forceQuit(app) {
		const dialog = new ModalDialog.ModalDialog();

		dialog.contentLayout.add_child(new Dialog.MessageDialogContent({
			title: `Force “${app.get_name()}” to Quit?`,
			description: 'Anything that is not saved gets lost.',
		}));
		dialog.setButtons([
			{ label: 'Cancel', action: () => dialog.close(), key: Clutter.KEY_Escape, default: true },
			{
				label: 'Force Quit',
				action: () => {
					dialog.close();
					app.get_windows().forEach(window => window.kill());
				},
			},
		]);
		dialog.connect('destroy', () => (this._dialog = null));
		this._dialog = dialog;
		dialog.open();
	}

	// GTK keeps this list, but the Shell has no GTK to ask.
	async _loadRecent() {
		try {
			const [contents, etag] = await this._recentFile.load_contents_async(this._cancellable);

			// A long list takes a good part of a frame to read.
			if (etag === this._etag) {
				return;
			}

			this._etag = etag;

			const bookmarks = new GLib.BookmarkFile();

			bookmarks.load_from_data(contents);

			const latest = bookmarks.get_uris()
				.filter(uri => uri.startsWith('file://'))
				.map(uri => [uri, bookmarks.get_modified_date_time(uri).to_unix()])
				.sort(([, a], [, b]) => b - a)
				.slice(0, RECENT_FILES * 3);
			// Some are gone by now.
			const found = await Promise.all(latest.map(async ([uri]) => {
				try {
					return [uri, await Gio.File.new_for_uri(uri).query_info_async('standard::display-name,standard::icon',
						Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, this._cancellable)];
				} catch {
					return null;
				}
			}));

			if (!this._cancellable.is_cancelled()) {
				this._showRecent(found.filter(Boolean).slice(0, RECENT_FILES));
			}
		} catch {
			// No list yet, or it is turned off, or this was turned off meanwhile.
		}
	}

	_showRecent(files) {
		// Not while someone is choosing from it.
		if (this._recent.menu.isOpen) {
			return;
		}

		this._recent.menu.removeAll();

		for (const [uri, info] of files) {
			const name = info.get_display_name();
			const item = new PopupMenu.PopupImageMenuItem(name, info.get_icon());

			item.label.add_style_class_name('dock-file');
			item.label.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
			item.connect('activate', () => open(uri, name));
			this._recent.menu.addMenuItem(item);
		}

		this._recent.visible = files.length > 0;
	}
}
