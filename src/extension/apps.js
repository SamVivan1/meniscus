// See-through apps are only readable with glass behind them, so they are solid unless this extension runs.
// tools/apps.sh undoes this at the next login, for when the Shell ended without a word or was upgraded.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const THEME = 'gtk-theme';
const CLEAR = '-Clear';

/** libadwaita reads one file, and only when an app starts. Anything but our own is left alone. */
function swapStylesheet(from, to) {
	const ours = name => Gio.File.new_for_path(`${GLib.get_user_data_dir()}/samvivan-glass/${name}.css`).load_bytes(null)[0];
	const file = Gio.File.new_for_path(`${GLib.get_user_config_dir()}/gtk-4.0/gtk.css`);

	try {
		if (file.load_bytes(null)[0].equal(ours(from))) {
			file.replace_contents(ours(to).get_data(), null, false, Gio.FileCreateFlags.NONE, null);
		}
	} catch (error) {
		// Without the files the theme was never turned on, or is being removed.
		if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
			console.warn(`glass-surfaces: could not change ${file.get_path()}: ${error.message}`);
		}
	}
}

/** Takes the glass of apps back. */
export function makeSolid() {
	const settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
	const theme = settings.get_string(THEME);

	if (theme.startsWith('SamvivanGlass-') && theme.endsWith(CLEAR)) {
		settings.set_string(THEME, theme.slice(0, -CLEAR.length));
	}

	swapStylesheet('glass', 'solid');
}

export class AppStyle {
	constructor() {
		this._settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
		// Also when the other style is picked later on.
		this._settings.connectObject(`changed::${THEME}`, () => this._clearTheme(), this);
		this._clearTheme();
		swapStylesheet('solid', 'glass');
	}

	/** @param {boolean} solid whether apps have to do without glass from now on */
	destroy(solid) {
		this._settings.disconnectObject(this);
		this._settings = null;

		if (solid) {
			makeSolid();
		}
	}

	_clearTheme() {
		const theme = this._settings.get_string(THEME);

		if (['SamvivanGlass-Dark', 'SamvivanGlass-Light'].includes(theme)) {
			this._settings.set_string(THEME, theme + CLEAR);
		}
	}
}
