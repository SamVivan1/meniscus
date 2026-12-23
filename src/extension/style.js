// Dark Style reaches libadwaita apps by itself. This brings the Shell and all other apps along.
import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const THEME = 'SamvivanGlass-';
const CLEAR = '-Clear';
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
		const theme = `${THEME}${this._interface.get_string('color-scheme') === 'prefer-dark' ? 'Dark' : 'Light'}`;
		const shell = Main.extensionManager.lookup(USER_THEMES)?.stateObj?.getSettings();

		// Someone who picked another theme keeps it.
		for (const [settings, key] of [[this._interface, 'gtk-theme'], [shell, 'name']]) {
			const now = settings?.get_string(key);
			// Apps stay see-through (apps.js), without turning solid in between.
			const next = now?.endsWith(CLEAR) ? theme + CLEAR : theme;

			if (now?.startsWith(THEME) && now !== next) {
				settings.set_string(key, next);
			}
		}
	}
}
