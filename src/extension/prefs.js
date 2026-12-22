import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class GlassSurfacesPreferences extends ExtensionPreferences {
	fillPreferencesWindow(window) {
		const settings = this.getSettings();
		const page = new Adw.PreferencesPage();
		const bind = (key, row, property) =>
			settings.bind(key, row, property, Gio.SettingsBindFlags.DEFAULT);
		const addSwitch = (group, key, title, subtitle = '') => {
			const row = new Adw.SwitchRow({ title, subtitle });

			bind(key, row, 'active');
			group.add(row);
		};
		const addNumber = (group, key, title, subtitle, lower, upper, step) => {
			const row = new Adw.SpinRow({
				title, subtitle,
				adjustment: new Gtk.Adjustment({ lower, upper, step_increment: step, page_increment: step }),
			});

			bind(key, row, 'value');
			group.add(row);
		};

		const dock = new Adw.PreferencesGroup({ title: 'Dock' });

		addSwitch(dock, 'show-dock', 'Liquid dock');
		addNumber(dock, 'icon-size', 'Icon size', 'Shrinks by itself when the dock is full', 24, 64, 4);
		addNumber(dock, 'magnification', 'Magnification', 'Growth below the pointer, in percent', 0, 80, 5);
		addSwitch(dock, 'show-badges', 'Notification badges');

		const items = new Adw.PreferencesGroup({ title: 'Items' });

		addSwitch(items, 'show-downloads', 'Downloads', 'Click for the latest files');
		addSwitch(items, 'show-drives', 'Mounted drives', 'Right click to eject');
		addSwitch(items, 'show-trash', 'Trash');

		const blur = new Adw.PreferencesGroup({ title: 'Blur' });

		addSwitch(blur, 'blur-overview', 'Overview', 'Blurred wallpaper instead of grey');
		addNumber(blur, 'overview-blur', 'Overview blur', '', 0, 100, 5);
		addNumber(blur, 'overview-brightness', 'Overview brightness', 'In percent', 20, 100, 5);
		addSwitch(blur, 'blur-panel', 'Top bar');

		page.add(blur);
		page.add(dock);
		page.add(items);
		window.add(page);
	}
}
