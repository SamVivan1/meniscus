// See-through apps are only readable with glass behind them, so they are solid unless this extension runs.
// tools/apps.sh undoes this at the next login, for when the Shell ended without a word or was upgraded.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const THEME = 'gtk-theme';
const SUFFIXES = ['-Clear', '-Mac'];

function stripSuffix(theme) {
	for (const suffix of SUFFIXES) {
		if (theme.endsWith(suffix)) {
			return theme.slice(0, -suffix.length);
		}
	}

	return theme;
}

/** libadwaita reads one file, and only when an app starts. Anything but our own is left alone. */
function swapStylesheet(from, to) {
	const sources = Array.isArray(from) ? from : [from];
	const ours = name => Gio.File.new_for_path(`${GLib.get_user_data_dir()}/samvivan-glass/${name}.css`).load_bytes(null)[0];
	const file = Gio.File.new_for_path(`${GLib.get_user_config_dir()}/gtk-4.0/gtk.css`);

	try {
		const current = file.load_bytes(null)[0];
		const target = ours(to);

		if (current.equal(target)) {
			return;
		}

		for (const name of sources) {
			if (name === to) {
				continue;
			}

			try {
				if (current.equal(ours(name))) {
					file.replace_contents(target.get_data(), null, false, Gio.FileCreateFlags.NONE, null);
					return;
				}
			} catch (error) {
				if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
					throw error;
				}
			}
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

	if (theme.startsWith('Meniscus-') && SUFFIXES.some(suffix => theme.endsWith(suffix))) {
		settings.set_string(THEME, stripSuffix(theme));
	}

	swapStylesheet(['glass', 'mac'], 'solid');
}

export class AppStyle {
	constructor(extensionSettings = null) {
		this._extensionSettings = extensionSettings;
		this._settings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
		// Also when the other style is picked later on.
		this._settings.connectObject(`changed::${THEME}`, () => this._applyTheme(), this);
		this._extensionSettings?.connectObject('changed::glass-style', () => this._apply(), this);
		this._apply();
	}

	/** @param {boolean} solid whether apps have to do without glass from now on */
	destroy(solid) {
		this._extensionSettings?.disconnectObject(this);
		this._extensionSettings = null;
		this._settings.disconnectObject(this);
		this._settings = null;

		if (solid) {
			makeSolid();
		}
	}

	_style() {
		return this._extensionSettings?.get_string('glass-style') === 'mac' ? 'mac' : 'clear';
	}

	_apply() {
		this._applyTheme();
		swapStylesheet(['solid', 'glass', 'mac'], this._style() === 'mac' ? 'mac' : 'glass');
	}

	_applyTheme() {
		const theme = this._settings.get_string(THEME);
		const base = stripSuffix(theme);

		if (['Meniscus-Dark', 'Meniscus-Light'].includes(base)) {
			const next = base + (this._style() === 'mac' ? '-Mac' : '-Clear');

			if (theme !== next) {
				this._settings.set_string(THEME, next);
			}
		}
	}
}
