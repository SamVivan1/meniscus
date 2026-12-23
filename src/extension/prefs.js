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

		const addChoice = (group, key, title, subtitle, choices) => {
			const values = Object.keys(choices);
			const row = new Adw.ComboRow({ title, subtitle, model: Gtk.StringList.new(Object.values(choices)) });
			const show = () => (row.selected = values.indexOf(settings.get_string(key)));

			show();
			settings.connect(`changed::${key}`, show);
			row.connect('notify::selected', () => settings.set_string(key, values[row.selected]));
			group.add(row);
		};

		const dock = new Adw.PreferencesGroup({ title: 'Dock' });

		addSwitch(dock, 'show-dock', 'Liquid dock');
		addChoice(dock, 'dock-position', 'Position', '', { bottom: 'Bottom', left: 'Left', right: 'Right' });
		addSwitch(dock, 'dock-everywhere', 'On every monitor');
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

		const motion = new Adw.PreferencesGroup({ title: 'Motion', description: 'Reduced Motion turns all of it off' });

		addNumber(motion, 'motion-strength', 'Springs', 'How far everything swings, in percent', 0, 150, 10);
		addSwitch(motion, 'waterfall', 'Waterfall', 'Lists come in one by one');
		addSwitch(motion, 'magic-lamp', 'Magic lamp', 'Minimized windows pour into the dock');
		addSwitch(motion, 'folder-depth', 'Folder depth', 'What is behind an open app folder draws back');

		const general = new Adw.PreferencesGroup({ title: 'General' });

		addSwitch(general, 'follow-style', 'Follow Dark Style', 'Switches the Shell and older apps along');
		addChoice(general, 'save-power', 'Save power', 'Only the wallpaper shows through windows',
			{ never: 'Never', battery: 'On battery', always: 'Always' });

		page.add(general);
		page.add(blur);
		page.add(dock);
		page.add(items);
		page.add(motion);
		window.add(page);
	}
}
