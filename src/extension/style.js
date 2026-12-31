// Dark Style reaches libadwaita apps by itself. This brings the Shell and all other apps along.
import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const THEME = 'Meniscus-';
const ICONS = 'Meniscus-Icons-';
const SUFFIXES = ['-Clear', '-Mac'];
const USER_THEMES = 'user-theme@gnome-shell-extensions.gcampax.github.com';

export class StyleFollower {
	constructor() {
		this._interface = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
		this._interface.connectObject('changed::color-scheme', () => this._sync(), this);
		this._sync();
	}

	destroy() {
		this._interface.disconnectObject(this);
		this._interface = null;
	}

	_sync() {
		const variant = this._interface.get_string('color-scheme') === 'prefer-dark' ? 'Dark' : 'Light';
		const theme = `${THEME}${variant}`;
		const icons = `${ICONS}${variant}`;
		const shell = Main.extensionManager.lookup(USER_THEMES)?.stateObj?.getSettings();

		// Someone who picked another theme keeps it.
		for (const [settings, key] of [[this._interface, 'gtk-theme'], [shell, 'name']]) {
			const now = settings?.get_string(key);
			// Apps stay see-through (apps.js), preserving -Clear or -Mac without turning solid in between.
			const suffix = SUFFIXES.find(s => now?.endsWith(s)) ?? '';
			const next = theme + suffix;

			if (now?.startsWith(THEME) && now !== next) {
				settings.set_string(key, next);
			}
		}

		for (const key of ['icon-theme', 'cursor-theme']) {
			const now = this._interface.get_string(key);
			if (now?.startsWith(ICONS) && now !== icons) {
				this._interface.set_string(key, icons);
			}
		}
	}
}
