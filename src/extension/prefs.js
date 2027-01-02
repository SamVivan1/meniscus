import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { MAX_PRESET_BYTES, parsePreset, serializePreset } from './presetData.js';
import {
	PREFIX_MODES,
	PREFIX_PRESETS,
	canonicalizeAccelerator,
	findPrefixConflicts,
	findShortcutConflict,
	normalizeAccelerator,
	resolvePrefixes,
	serializePrefixEntries,
} from './spotlightData.js';
import { batteryIconName, deviceIconName, parseCommandsJson, serializeCommandsJson } from './linkData.js';

function collectSystemKeybindings() {
	const entries = [];
	const readSchema = schemaId => {
		try {
			const schema = Gio.SettingsSchemaSource.get_default()?.lookup(schemaId, true);

			if (!schema) {
				return;
			}

			const gs = new Gio.Settings({ schema_id: schemaId });

			for (const key of schema.list_keys()) {
				const type = schema.get_key(key).get_value_type().dup_string();

				if (type === 'as') {
					const vals = gs.get_strv(key);

					if (vals.length > 0) {
						entries.push({ label: key, bindings: vals });
					}
				}
			}
		} catch {}
	};

	readSchema('org.gnome.desktop.wm.keybindings');
	readSchema('org.gnome.shell.keybindings');

	try {
		const mediaKeys = new Gio.Settings({ schema_id: 'org.gnome.settings-daemon.plugins.media-keys' });
		const paths = mediaKeys.get_strv('custom-keybindings');

		for (const path of paths) {
			try {
				const custom = new Gio.Settings({
					schema_id: 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding',
					path,
				});
				const binding = custom.get_string('binding');
				const name = custom.get_string('name') || 'Custom shortcut';

				if (binding) {
					entries.push({ label: name, bindings: [binding] });
				}
			} catch {}
		}
	} catch {}

	return entries;
}

function formatAcceleratorLabel(accel) {
	if (!accel) {
		return 'Disabled';
	}

	const [ok, key, mods] = Gtk.accelerator_parse(canonicalizeAccelerator(accel));

	if (ok && key !== 0) {
		return Gtk.accelerator_get_label(key, mods);
	}

	return accel;
}

const MODIFIER_KEYS = new Set([
	Gdk.KEY_Control_L, Gdk.KEY_Control_R,
	Gdk.KEY_Alt_L, Gdk.KEY_Alt_R,
	Gdk.KEY_Super_L, Gdk.KEY_Super_R,
	Gdk.KEY_Shift_L, Gdk.KEY_Shift_R,
	Gdk.KEY_Meta_L, Gdk.KEY_Meta_R,
	Gdk.KEY_Hyper_L, Gdk.KEY_Hyper_R,
	Gdk.KEY_ISO_Level3_Shift,
]);

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });
const UTF8_ENCODER = new TextEncoder();

function buildSchemaSpec(schema) {
	const spec = {};

	for (const key of schema.list_keys()) {
		const schemaKey = schema.get_key(key);
		const type = schemaKey.get_value_type().dup_string();
		const entry = { type };
		const [rangeKind, rangeVal] = schemaKey.get_range().deepUnpack();

		if (rangeKind === 'range' && type === 'i') {
			const [min, max] = rangeVal;

			entry.min = min;
			entry.max = max;
		} else if (rangeKind === 'enum' && type === 's') {
			entry.choices = rangeVal;
		}

		spec[key] = entry;
	}

	return spec;
}

function readSettingsMap(settings) {
	const map = {};

	for (const key of settings.settings_schema.list_keys()) {
		map[key] = settings.get_value(key).deepUnpack();
	}

	return map;
}

function writeSettingsMap(settings, applied) {
	for (const [key, value] of Object.entries(applied)) {
		const type = settings.settings_schema.get_key(key).get_value_type().dup_string();

		settings.set_value(key, new GLib.Variant(type, value));
	}
}

export default class GlassSurfacesPreferences extends ExtensionPreferences {
	fillPreferencesWindow(window) {
		const settings = this.getSettings();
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

		const addText = (group, key, title) => {
			const row = new Adw.EntryRow({ title, text: settings.get_string(key), show_apply_button: true });

			row.connect('apply', () => settings.set_string(key, row.text));
			group.add(row);
		};

		/** A switch for a part of the top bar. Clicking the row opens the rest of its settings, while it is on. */
		const addPart = (group, key, title, subtitle, fill) => {
			const row = new Adw.ActionRow({ title, subtitle });
			const toggle = new Gtk.Switch({ valign: Gtk.Align.CENTER, tooltip_text: title });

			bind(key, toggle, 'active');
			group.add(row);

			if (fill) {
				const arrow = new Gtk.Image({ icon_name: 'go-next-symbolic' });

				row.add_suffix(toggle);
				row.add_suffix(arrow);
				bind(key, row, 'activatable');
				settings.bind(key, arrow, 'sensitive', Gio.SettingsBindFlags.GET);
				row.connect('activated', () => {
					const page = new Adw.PreferencesPage();
					const view = new Adw.ToolbarView({ content: page });

					fill(page);
					view.add_top_bar(new Adw.HeaderBar());
					window.push_subpage(new Adw.NavigationPage({ title, child: view }));
				});
			} else {
				row.add_suffix(toggle);
				row.activatable_widget = toggle;
			}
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
		addChoice(items, 'dock-stack-style', 'Stack view', 'How folder stacks open from the dock',
			{ grid: 'Grid', fan: 'Fan' });
		addSwitch(items, 'show-drives', 'Mounted drives', 'Right click to eject');
		addSwitch(items, 'show-trash', 'Trash');

		const stacks = new Adw.PreferencesGroup({
			title: 'Folder stacks',
			description: 'Pin up to 6 folders to the dock with lazy 64px image previews',
		});
		const addFolderRow = new Adw.ActionRow({ title: 'Add folder…', activatable: true });

		addFolderRow.add_suffix(new Gtk.Image({ icon_name: 'folder-new-symbolic' }));
		addFolderRow.connect('activated', () => {
			new Gtk.FileDialog({ title: 'Pin Folder Stack' }).select_folder(window, null, (dialog, result) => {
				try {
					const path = dialog.select_folder_finish(result)?.get_path();

					if (!path) {
						return;
					}

					const current = settings.get_strv('dock-folders');

					if (!current.includes(path) && current.length < 6) {
						settings.set_strv('dock-folders', [...current, path]);
					}
				} catch {
					// Cancelled.
				}
			});
		});

		const stackRows = [];
		const rebuildStacks = () => {
			for (const row of stackRows) {
				stacks.remove(row);
			}

			stackRows.length = 0;
			const folders = settings.get_strv('dock-folders');

			addFolderRow.sensitive = folders.length < 6;

			for (const path of folders) {
				const row = new Adw.ActionRow({
					title: GLib.markup_escape_text(GLib.path_get_basename(path) || path, -1),
					subtitle: GLib.markup_escape_text(path, -1),
				});
				const rm = new Gtk.Button({
					icon_name: 'user-trash-symbolic',
					valign: Gtk.Align.CENTER,
					css_classes: ['flat'],
					tooltip_text: 'Remove folder',
				});

				rm.connect('clicked', () => {
					settings.set_strv('dock-folders', settings.get_strv('dock-folders').filter(item => item !== path));
				});
				row.add_suffix(rm);
				stacks.add(row);
				stackRows.push(row);
			}
		};

		stacks.add(addFolderRow);
		settings.connect('changed::dock-folders', rebuildStacks);
		rebuildStacks();

		// Temporarily hidden while the ambient wallpaper effect is being reworked.
		const AMBIENT_WALLPAPER_ENABLED = false;
		const wallpaper = new Adw.PreferencesGroup({
			title: 'Wallpaper',
			description: 'Subtle live breathing, drift and rim shimmer over the built-in Meniscus wallpaper or your own; rests on battery, in the overview and under full-screen windows',
		});

		addSwitch(wallpaper, 'ambient-wallpaper', 'Live wallpaper', 'Keep it off to use a static wallpaper with no extra GPU cost');
		addChoice(wallpaper, 'ambient-source', 'Source', 'Built-in Meniscus Bloom or your active desktop wallpaper', { meniscus: 'Meniscus', current: 'Current wallpaper' });
		addNumber(wallpaper, 'ambient-motion', 'Motion', 'Flow speed in percent; 0 holds it still', 0, 100, 5);

		const blur = new Adw.PreferencesGroup({ title: 'Blur' });

		addSwitch(blur, 'blur-overview', 'Overview', 'Blurred wallpaper instead of grey');
		addNumber(blur, 'overview-blur', 'Overview blur', '', 0, 100, 5);
		addNumber(blur, 'overview-brightness', 'Overview brightness', 'In percent', 20, 100, 5);
		addSwitch(blur, 'blur-panel', 'Top bar', 'A blurred strip behind all of it');

		const look = new Adw.PreferencesGroup();

		addSwitch(look, 'panel-pills', 'Glass pills', 'Everything in the top bar sits in glass');
		addSwitch(look, 'hide-workspaces', 'Hide the workspace button', 'While a part below is on. The Super key still opens the overview');

		const bar = new Adw.PreferencesGroup({ title: 'Top bar', description: 'What is off costs nothing' });

		addPart(bar, 'show-logo', 'Logo menu', 'Settings, recent files, force quit and power behind a logo', page => {
			const logo = new Adw.PreferencesGroup();

			addChoice(logo, 'logo-icon', 'Logo', '',
				{ theme: 'From the icon theme', distro: 'Of the distribution', file: 'My own picture' });
			logo.add(this._pictureRow(window, settings));
			page.add(logo);
		});
		addPart(bar, 'show-media', 'Now playing', 'What plays, in the top bar and on the lock screen', page => {
			const media = new Adw.PreferencesGroup();

			addSwitch(media, 'media-controls', 'Always show the buttons', 'Otherwise only below the pointer');
			addSwitch(media, 'lyrics-online', 'Lyrics from the internet', 'Sends the title, artist, album and length to lrclib.net');
			page.add(media);
		});
		addPart(bar, 'show-tray', 'Background apps', 'Tray icons behind an arrow. Drag to sort or pin them');
		addPart(bar, 'show-bartender', 'Bartender collapse', 'Hides extra third-party top bar icons behind a chevron', page => {
			const group = new Adw.PreferencesGroup();

			addSwitch(group, 'bartender-auto-hide', 'Auto-collapse', 'Folds icons back 3 seconds after leaving the top bar');
			page.add(group);
		});
		addPart(bar, 'panel-gestures', 'Panel scroll gestures', 'Scroll left for brightness, center for workspaces, right for volume');
		{
			const row = new Adw.ActionRow({
				title: 'Spotlight launcher',
				subtitle: 'Apps, files, calc, clipboard, commands &amp; web search in liquid glass',
				activatable: true,
			});
			const toggle = new Gtk.Switch({ valign: Gtk.Align.CENTER, tooltip_text: 'Spotlight launcher' });
			const arrow = new Gtk.Image({ icon_name: 'go-next-symbolic' });

			bind('show-spotlight', toggle, 'active');
			row.add_suffix(toggle);
			row.add_suffix(arrow);
			row.connect('activated', () => {
				window.set_visible_page_name('spotlight');
			});
			bar.add(row);
		}
		addPart(bar, 'show-vitals', 'System Monitor', 'Processor, memory, heat and more. Pin what you want to see from its card', page => {
			const units = new Adw.PreferencesGroup({ title: 'Units' });
			const sensors = new Adw.PreferencesGroup({ title: 'Sensors' });
			const colors = new Adw.PreferencesGroup({ title: 'Colors', description: 'When a number turns orange, and then red' });

			addChoice(units, 'vitals-temperature', 'Temperature', '', { celsius: 'Celsius', fahrenheit: 'Fahrenheit' });
			addSwitch(units, 'vitals-binary', 'Count in steps of 1024', 'GiB instead of GB');
			addSwitch(units, 'vitals-bits', 'Speeds in bits', 'Mb/s instead of MB/s');
			addSwitch(units, 'vitals-precise', 'One more decimal');
			addNumber(sensors, 'vitals-interval', 'Refresh', 'Seconds between two readings', 1, 60, 1);
			addText(sensors, 'vitals-storage', 'Folder on the disk to look at');
			addChoice(sensors, 'vitals-battery', 'Battery', '', this._batteries());
			addSwitch(sensors, 'vitals-public-address', 'Public address', 'Asks api.ipify.org once an hour, while the page is open');
			addNumber(colors, 'vitals-warm', 'Warm from', 'In °C; 10 more is hot', 30, 120, 5);
			addNumber(colors, 'vitals-busy', 'Busy from', 'Usage in percent', 10, 100, 5);
			[units, sensors, colors].forEach(group => page.add(group));
		});
		addPart(bar, 'show-awake', 'Keep Awake', 'A button in Quick Settings that keeps the screen on');
		addPart(bar, 'show-mixer', 'Audio mixer', 'Per-app volume sliders inside the Sound Output menu in Quick Settings');
		addPart(bar, 'show-focus', 'Focus mode', 'Work, Gaming and Deep Focus profiles in Quick Settings');
		addPart(bar, 'show-island', 'Dynamic Island', 'Device alerts, OSD, privacy dots, live activities and Drop Shelf', page => {
			const behavior = new Adw.PreferencesGroup({ title: 'Behavior' });
			const features = new Adw.PreferencesGroup({
				title: 'Features',
				description: 'Every feature is event-driven and stops completely when turned off',
			});
			const devices = new Adw.PreferencesGroup({ title: 'Devices' });
			const preview = new Adw.PreferencesGroup({
				title: 'Test &amp; Preview',
				description: 'Trigger sample alerts right in the top bar without disconnecting hardware',
			});

			addSwitch(behavior, 'island-hover-expand', 'Expand on hover', 'Opens a glass card with details and quick actions');
			addSwitch(behavior, 'island-disconnected', 'Disconnected alerts', 'Shows a short alert when a device disconnects or unplugs');

			addSwitch(features, 'island-osd', 'Unified OSD', 'Shows volume, brightness and keyboard light inside the Island');
			addSwitch(features, 'island-privacy', 'Privacy indicators', 'Live dots for camera, mic and screen share with quick Mute/Stop');
			addSwitch(features, 'island-live-activities', 'Live activities', 'Countdown timers, Pomodoro, screen recording and download progress');
			addSwitch(features, 'island-notifications', 'Notification morph-in', 'Shows new notifications in the Island before Notification Center');
			addSwitch(features, 'island-shelf', 'Drop Shelf', 'Drag files, links or text to the top bar to hold them across apps');
			addSwitch(features, 'island-face-id', 'IR Face ID (ir-hello)', 'Shows Face ID scanning, unlock and failure animations for sudo, Polkit and lock screen');

			addSwitch(devices, 'island-bluetooth', 'Bluetooth', 'TWS, headphones, mice, keyboards and live battery');
			addSwitch(devices, 'island-power', 'Power &amp; 2.4GHz dongles', 'Charger plug/unplug and UPower wireless devices');
			addSwitch(devices, 'island-drives', 'USB drives', 'External storage mount and safe removal');
			addSwitch(devices, 'island-audio', 'Wired audio', 'Headphone jack, USB DAC and speaker output switches');

			const callIsland = (method, params) => {
				Gio.DBus.session.call(
					'org.gnome.Shell',
					'/org/gnome/shell/extensions/GlassSurfaces/Island',
					'org.gnome.shell.extensions.GlassSurfaces.Island',
					method,
					params,
					null,
					Gio.DBusCallFlags.NO_AUTO_START,
					2000,
					null,
					null
				);
			};

			const trigger = (payload, delayedBattery = null) => {
				callIsland('Trigger', new GLib.Variant('(s)', [JSON.stringify(payload)]));

				if (delayedBattery) {
					GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 700, () => {
						callIsland('UpdateBattery', new GLib.Variant('(si)', [payload.key, delayedBattery]));
					});
				}
			};

			const addTestButton = (title, subtitle, onClick) => {
				const row = new Adw.ActionRow({ title, subtitle, activatable: true });

				row.add_suffix(new Gtk.Image({ icon_name: 'media-playback-start-symbolic' }));
				row.connect('activated', onClick);
				preview.add(row);
			};

			const twsPayload = {
				key: 'bt:TEST:AA:BB:CC:DD:01',
				category: 'bluetooth',
				state: 'connected',
				title: 'AirPods Pro',
				subtitle: 'Bluetooth · Connected',
				iconName: 'audio-headset-symbolic',
				actions: [{ id: 'disconnect', label: 'Disconnect', iconName: 'bluetooth-disabled-symbolic' }],
			};

			addTestButton('Face ID (ir-hello)', 'Scanning animation, then Apple green unlock checkmark', () => {
				callIsland('TriggerFaceId', new GLib.Variant('(ssd)', ['scanning', '', 0]));
				GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 1400, () => {
					callIsland('TriggerFaceId', new GLib.Variant('(ssd)', ['matched', 'ok', 285]));
				});
			});
			addTestButton('TWS Connected (live battery)', 'Connects first, then fills in 85% after 700ms', () => {
				trigger(twsPayload, 85);
			});
			addTestButton('Bluetooth Disconnected', 'Brief 2-second disconnect state', () => {
				trigger({
					key: 'bt:TEST:AA:BB:CC:DD:01',
					category: 'bluetooth',
					state: 'disconnected',
					title: 'AirPods Pro',
					subtitle: 'Bluetooth · Disconnected',
					iconName: 'audio-headset-symbolic',
					actions: [],
				});
			});
			addTestButton('Charger &amp; Wireless Mouse', 'Queues UPower charger and 2.4GHz mouse battery', () => {
				trigger({
					key: 'upower:test-ac',
					category: 'power',
					state: 'connected',
					title: 'Charger',
					subtitle: 'Power · Charging',
					iconName: 'ac-adapter-symbolic',
					battery: 88,
					actions: [],
				});
				GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 150, () => {
					trigger({
						key: 'upower:test-mouse',
						category: 'power',
						state: 'connected',
						title: 'Logitech MX Master 3S',
						subtitle: 'Wireless · Connected',
						iconName: 'input-mouse-symbolic',
						battery: 72,
						actions: [],
					});
				});
			});
			addTestButton('USB Drive Mounted', 'Includes Open and Eject quick actions', () => {
				trigger({
					key: 'drive:test-ssd',
					category: 'drive',
					state: 'connected',
					title: 'Samsung T7 SSD',
					subtitle: 'Storage · Mounted',
					iconName: 'drive-removable-media-symbolic',
					actions: [
						{ id: 'open', label: 'Open', iconName: 'folder-open-symbolic' },
						{ id: 'eject', label: 'Eject', iconName: 'media-eject-symbolic' },
					],
				});
			});
			addTestButton('Wired Audio Switched', 'Headphones with Mute quick action', () => {
				trigger({
					key: 'audio:test-hp',
					category: 'audio',
					state: 'connected',
					title: 'Headphones',
					subtitle: 'Audio Output',
					iconName: 'audio-headphones-symbolic',
					durationMs: 3000,
					actions: [{ id: 'mute', label: 'Mute', iconName: 'audio-volume-muted-symbolic' }],
				});
			});
			addTestButton('Run Full Demo', 'Cycles TWS low battery, Stage 2 card, charger, drive and audio', () => {
				trigger({ ...twsPayload, title: 'Sony WF-1000XM5', battery: 14 });
				GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 500, () => {
					callIsland('SetExpanded', new GLib.Variant('(b)', [true]));
				});
				GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 3200, () => {
					callIsland('SetExpanded', new GLib.Variant('(b)', [false]));
					trigger(twsPayload, 85);
				});
				GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 6800, () => {
					trigger({
						key: 'upower:test-ac',
						category: 'power',
						state: 'connected',
						title: 'Charger',
						subtitle: 'Power · Charging',
						iconName: 'ac-adapter-symbolic',
						battery: 88,
						actions: [],
					});
				});
				GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 9800, () => {
					trigger({
						key: 'drive:test-ssd',
						category: 'drive',
						state: 'connected',
						title: 'Samsung T7 SSD',
						subtitle: 'Storage · Mounted',
						iconName: 'drive-removable-media-symbolic',
						actions: [
							{ id: 'open', label: 'Open', iconName: 'folder-open-symbolic' },
							{ id: 'eject', label: 'Eject', iconName: 'media-eject-symbolic' },
						],
					});
				});
				GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 13000, () => {
					trigger({
						key: 'audio:test-hp',
						category: 'audio',
						state: 'connected',
						title: 'Headphones',
						subtitle: 'Audio Output',
						iconName: 'audio-headphones-symbolic',
						durationMs: 3000,
						actions: [{ id: 'mute', label: 'Mute', iconName: 'audio-volume-muted-symbolic' }],
					});
				});
			});

			addTestButton('Volume OSD', 'Compact GPU-scaled progress bar inside the pill', () => {
				callIsland('TriggerOsd', new GLib.Variant('(ssdd)', ['audio-volume-high-symbolic', 'Volume', 0.72, 1.0]));
			});
			addTestButton('Start 25m Pomodoro', 'Starts a live countdown ring in the Island', () => {
				callIsland('StartTimer', new GLib.Variant('(is)', [1500, 'Focus']));
			});
			addTestButton('Privacy Indicators (Cam + Mic)', 'Shows green/orange dots with Mute control on hover', () => {
				callIsland('SetPrivacy', new GLib.Variant('(bbb)', [true, true, false]));
			});
			addTestButton('Incoming Notification', 'Morphs a sample notification with Open and Dismiss', () => {
				callIsland('TriggerNotification', new GLib.Variant('(sss)', ['New Message', 'Build passed with 0 leaks!', 'Chat']));
			});
			addTestButton('Drop Shelf Sample', 'Adds a sample file and text snippet to the holding tray', () => {
				callIsland('ShelfAdd', new GLib.Variant('(s)', ['file:///home/user/Downloads/meniscus-notes.pdf']));
				callIsland('ShelfAdd', new GLib.Variant('(s)', ['https://github.com/SamVivan1/meniscus']));
			});

			[behavior, features, devices, preview].forEach(group => page.add(group));
		});

		const motion = new Adw.PreferencesGroup({ title: 'Motion', description: 'Reduced Motion turns all of it off' });

		addNumber(motion, 'motion-strength', 'Springs', 'How far everything swings, in percent', 0, 150, 10);
		addSwitch(motion, 'waterfall', 'Waterfall', 'Lists come in one by one');
		addSwitch(motion, 'window-pop', 'Window pop', 'Windows open and close on a spring, and icons bounce in the dock while their app starts');
		addSwitch(motion, 'magic-lamp', 'Magic lamp', 'Minimized windows pour into the dock');
		addSwitch(motion, 'folder-depth', 'Folder depth', 'What is behind an open app folder draws back');
		addSwitch(motion, 'adaptive-smoothness', 'Adaptive smoothness', 'Eases secondary effects under heavy load so motion stays smooth');

		const general = new Adw.PreferencesGroup({ title: 'General' });

		addChoice(general, 'glass-style', 'Appearance style',
			'Full clear glass everywhere, or clear chrome and sidebars with solid dark/light app content (reopen GTK 4 apps to apply)',
			{ clear: 'Glass Clear (Full)', mac: 'macOS Adaptive (Selective Glass)' });
		addSwitch(general, 'follow-style', 'Follow Dark Style', 'Switches the Shell and older apps along');
		addChoice(general, 'save-power', 'Save power', 'Uses pre-blurred glass and snappy animations to stay fast while saving battery',
			{ never: 'Never', battery: 'On battery', always: 'Always' });
		addSwitch(general, 'auto-power-saver', 'Follow GNOME Power Saver', 'Automatically engages low-power glass and crisp animations when Power Saver is on');
		addChoice(general, 'power-saver-mode', 'Power-saver glass style', 'Crisp keeps pre-blurred glass; Ultra Light removes shaders; Full keeps performance-mode visuals',
			{ crisp: 'Crisp glass (recommended)', ultra: 'Ultra light (zero shaders)', full: 'Full glass (same as performance)' });
		addChoice(general, 'notification-position', 'Notification popups', 'Where notification banners appear', {
			'top-left': 'Top left',
			'top-center': 'Top center',
			'top-right': 'Top right',
			'bottom-left': 'Bottom left',
			'bottom-center': 'Bottom center',
			'bottom-right': 'Bottom right',
		});

		const toast = message => window.add_toast?.(new Adw.Toast({ title: message }));
		const presets = new Adw.PreferencesGroup({
			title: 'Backup &amp; Presets',
			description: 'Export or import your full Meniscus configuration as JSON',
		});

		const exportRow = new Adw.ActionRow({
			title: 'Export preset (.json)',
			subtitle: 'Save dock, top bar, motion, vitals and Dynamic Island settings',
			activatable: true,
		});

		exportRow.add_suffix(new Gtk.Image({ icon_name: 'document-save-symbolic' }));
		exportRow.connect('activated', () => {
			const filter = new Gtk.FileFilter({ name: 'JSON presets' });

			filter.add_suffix('json');
			new Gtk.FileDialog({
				title: 'Export Meniscus Preset',
				initial_name: 'meniscus-preset.json',
				default_filter: filter,
			}).save(window, null, (dialog, result) => {
				try {
					const file = dialog.save_finish(result);
					const json = serializePreset(readSettingsMap(settings), this.metadata?.['version-name'] ?? '0.17.0');

					file.replace_contents_async(
						UTF8_ENCODER.encode(json),
						null,
						false,
						Gio.FileCreateFlags.REPLACE_DESTINATION,
						null,
						(target, writeRes) => {
							try {
								target.replace_contents_finish(writeRes);
								toast(`Saved preset to ${target.get_basename()}`);
							} catch (error) {
								toast(`Export failed: ${error.message}`);
							}
						}
					);
				} catch {
					// Dialog cancelled.
				}
			});
		});

		const importRow = new Adw.ActionRow({
			title: 'Import preset (.json)',
			subtitle: 'Validates every key and range before applying (max 256 KiB)',
			activatable: true,
		});

		importRow.add_suffix(new Gtk.Image({ icon_name: 'document-open-symbolic' }));
		importRow.connect('activated', () => {
			const filter = new Gtk.FileFilter({ name: 'JSON presets' });

			filter.add_suffix('json');
			new Gtk.FileDialog({
				title: 'Import Meniscus Preset',
				default_filter: filter,
			}).open(window, null, (dialog, result) => {
				try {
					const file = dialog.open_finish(result);
					const info = file.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null);

					if (info.get_size() > MAX_PRESET_BYTES) {
						toast('Preset file exceeds 256 KiB limit.');
						return;
					}

					file.load_contents_async(null, (target, loadRes) => {
						try {
							const [, bytes] = target.load_contents_finish(loadRes);
							const raw = UTF8_DECODER.decode(bytes);
							const parsed = parsePreset(raw, buildSchemaSpec(settings.settings_schema));

							if (!parsed.ok) {
								toast(parsed.error);
								return;
							}

							writeSettingsMap(settings, parsed.applied);
							const appliedCount = Object.keys(parsed.applied).length;
							const skippedText = parsed.skipped.length > 0 ? ` (${parsed.skipped.length} skipped)` : '';

							toast(`Imported ${appliedCount} settings${skippedText}`);
						} catch (error) {
							toast(`Import failed: ${error.message}`);
						}
					});
				} catch {
					// Dialog cancelled.
				}
			});
		});

		presets.add(exportRow);
		presets.add(importRow);

		const spotlightGroups = this._buildSpotlightGroups(window, settings, { addSwitch, addNumber, addChoice });
		const workspaceGroups = this._buildWorkspaceGroups(window, settings, { addSwitch, addNumber, addChoice }, toast);
		const linkGroups = this._buildLinkGroups(window, settings, { addSwitch, addText, toast });

		for (const [name, title, icon_name, groups] of [
			['glass', 'Glass', 'preferences-desktop-appearance-symbolic', [general, ...(AMBIENT_WALLPAPER_ENABLED ? [wallpaper] : []), blur, motion, presets]],
			['dock', 'Dock', 'view-app-grid-symbolic', [dock, items, stacks]],
			['top-bar', 'Top bar', 'focus-top-bar-symbolic', [look, bar]],
			['spotlight', 'Spotlight', 'system-search-symbolic', spotlightGroups],
			['link', 'Meniscus Link', 'phone-symbolic', linkGroups],
			['workspace', 'Tiling & Shot', 'view-grid-symbolic', workspaceGroups],
		]) {
			const page = new Adw.PreferencesPage({ name, title, icon_name });

			groups.forEach(group => page.add(group));
			window.add(page);
		}
	}

	/** Dedicated top-level Spotlight configuration page with live shortcut recorder and conflict checker. */
	_buildSpotlightGroups(window, settings, { addSwitch, addNumber, addChoice }) {
		const general = new Adw.PreferencesGroup({
			title: 'General',
			description: 'Launcher toggle, top bar icon visibility and global hotkey',
		});

		addSwitch(general, 'show-spotlight', 'Enable Spotlight launcher', 'Liquid Glass command palette for apps, files, calc and system controls');
		addSwitch(general, 'spotlight-panel-button', 'Show Spotlight icon in top bar', 'Toggle the magnifying glass pill on or off in the panel');
		addChoice(general, 'spotlight-panel-position', 'Top bar icon position', 'Which side of the top bar hosts the Spotlight icon', {
			right: 'Right',
			left: 'Left',
		});

		// Interactive shortcut recorder + conflict detector.
		const shortcutRow = new Adw.ActionRow({
			title: 'Global shortcut',
			subtitle: 'Press a key combination to open or close Spotlight',
		});
		const shortcutBadge = new Gtk.Label({
			valign: Gtk.Align.CENTER,
			css_classes: ['dim-label', 'heading'],
		});
		const recordBtn = new Gtk.Button({
			label: 'Set Shortcut…',
			valign: Gtk.Align.CENTER,
		});
		const clearBtn = new Gtk.Button({
			icon_name: 'edit-clear-symbolic',
			valign: Gtk.Align.CENTER,
			css_classes: ['flat'],
			tooltip_text: 'Disable shortcut',
		});

		shortcutRow.add_suffix(shortcutBadge);
		shortcutRow.add_suffix(recordBtn);
		shortcutRow.add_suffix(clearBtn);

		const shortcutPresets = [
			['<Control>space', 'Ctrl + Space'],
			['<Alt>space', 'Alt + Space'],
			['<Super>space', 'Super + Space'],
			['<Super><Shift>space', 'Super + Shift + Space'],
			['<Super>k', 'Super + K'],
			['custom', 'Custom'],
		];
		const presetRow = new Adw.ComboRow({
			title: 'Shortcut preset',
			subtitle: 'Quick pick using canonical Mutter accelerator syntax',
			model: Gtk.StringList.new(shortcutPresets.map(([, label]) => label)),
		});
		let syncingShortcut = false;
		let recording = false;
		let keyController = null;

		const stopRecording = () => {
			recording = false;
			recordBtn.label = 'Set Shortcut…';
			recordBtn.remove_css_class('suggested-action');

			if (keyController) {
				window.remove_controller(keyController);
				keyController = null;
			}
		};

		const syncShortcutUi = () => {
			const current = settings.get_strv('spotlight-shortcut')[0] ?? '';
			const normCurrent = normalizeAccelerator(current);

			shortcutBadge.label = formatAcceleratorLabel(current);
			clearBtn.sensitive = Boolean(current);

			if (!recording) {
				const conflict = current ? findShortcutConflict(current, collectSystemKeybindings()) : null;

				if (conflict) {
					const escaped = GLib.markup_escape_text(conflict, -1);

					shortcutRow.subtitle = `Warning: already used by ${escaped} — pick another shortcut or disable the conflict`;
				} else if (current) {
					shortcutRow.subtitle = 'No conflicts detected with system or custom shortcuts';
				} else {
					shortcutRow.subtitle = 'Shortcut disabled — click Set Shortcut… or use the top bar icon';
				}
			}

			syncingShortcut = true;
			const idx = shortcutPresets.findIndex(([val]) => normalizeAccelerator(val) === normCurrent);

			presetRow.selected = idx >= 0 ? idx : shortcutPresets.length - 1;
			syncingShortcut = false;
		};

		recordBtn.connect('clicked', () => {
			if (recording) {
				stopRecording();
				syncShortcutUi();
				return;
			}

			recording = true;
			recordBtn.label = 'Cancel';
			recordBtn.add_css_class('suggested-action');
			shortcutRow.subtitle = 'Press a key combination now (Esc to cancel, BackSpace to disable)…';

			keyController = new Gtk.EventControllerKey({
				propagation_phase: Gtk.PropagationPhase.CAPTURE,
			});
			keyController.connect('key-pressed', (_ctrl, keyval, _keycode, state) => {
				if (MODIFIER_KEYS.has(keyval)) {
					return Gdk.EVENT_STOP;
				}

				const mods = state & (Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.ALT_MASK
					| Gdk.ModifierType.SUPER_MASK | Gdk.ModifierType.SHIFT_MASK);

				if (mods === 0 && keyval === Gdk.KEY_Escape) {
					stopRecording();
					syncShortcutUi();
					return Gdk.EVENT_STOP;
				}

				if (mods === 0 && (keyval === Gdk.KEY_BackSpace || keyval === Gdk.KEY_Delete)) {
					settings.set_strv('spotlight-shortcut', []);
					stopRecording();
					syncShortcutUi();
					return Gdk.EVENT_STOP;
				}

				// Require at least Ctrl, Alt or Super so normal typing keys cannot lock the keyboard.
				if ((mods & (Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.ALT_MASK | Gdk.ModifierType.SUPER_MASK)) === 0) {
					shortcutRow.subtitle = 'Include Ctrl, Alt, or Super with your key (Esc to cancel)…';
					return Gdk.EVENT_STOP;
				}

				const rawAccel = Gtk.accelerator_name(keyval, mods);
				const accel = canonicalizeAccelerator(rawAccel);

				if (accel) {
					settings.set_strv('spotlight-shortcut', [accel]);
				}

				stopRecording();
				syncShortcutUi();
				return Gdk.EVENT_STOP;
			});
			window.add_controller(keyController);
		});

		clearBtn.connect('clicked', () => {
			stopRecording();
			settings.set_strv('spotlight-shortcut', []);
			syncShortcutUi();
		});
		presetRow.connect('notify::selected', () => {
			if (syncingShortcut) {
				return;
			}

			const [val] = shortcutPresets[presetRow.selected] ?? ['custom'];

			if (val !== 'custom') {
				stopRecording();
				settings.set_strv('spotlight-shortcut', [val]);
			}
		});
		const spotlightSignalIds = [];

		window.connect('close-request', () => {
			stopRecording();

			for (const id of spotlightSignalIds) {
				try {
					settings.disconnect(id);
				} catch {}
			}

			spotlightSignalIds.length = 0;
			return false;
		});
		spotlightSignalIds.push(settings.connect('changed::spotlight-shortcut', syncShortcutUi));
		syncShortcutUi();

		general.add(shortcutRow);
		general.add(presetRow);

		const appearance = new Adw.PreferencesGroup({ title: 'Appearance' });

		addSwitch(appearance, 'spotlight-preview', 'Inspector preview pane', 'Shows details, color swatches, metadata and full calc results');
		addChoice(appearance, 'spotlight-width', 'Window width', 'Horizontal size of the Spotlight card', {
			compact: 'Compact (600 px)',
			normal: 'Normal (720 px)',
			wide: 'Wide (840 px)',
		});
		addSwitch(appearance, 'spotlight-dim-backdrop', 'Dim background', 'Subtle dark scrim behind Spotlight while open');
		addNumber(appearance, 'spotlight-max-results', 'Maximum results', 'Rows displayed per query', 5, 25, 1);

		const providers = new Adw.PreferencesGroup({
			title: 'Search Providers',
			description: 'Turn individual sources on or off anytime — changes apply live',
		});

		addSwitch(providers, 'spotlight-apps', 'Applications', 'Search and launch installed desktop apps');
		addSwitch(providers, 'spotlight-windows', 'Open windows', 'Jump to, tile, minimize or close active windows');
		addSwitch(providers, 'spotlight-calc', 'Calculator, unit &amp; color converter', 'Inline math, base conversion, units, HEX/RGB/HSL and date/time');
		addSwitch(providers, 'spotlight-commands', 'System &amp; window tiling commands', 'Power, Dark/Light mode, Night Light, DND, tiling and Meniscus actions');
		addSwitch(providers, 'spotlight-files', 'Local &amp; recent files', 'Index recently used files and search home folders asynchronously');
		addSwitch(providers, 'spotlight-clipboard', 'Clipboard history', 'Keep a searchable history of copied text, images, and files (c / cb)');
		addNumber(providers, 'spotlight-clipboard-max', 'Clipboard history limit', 'Maximum retained entries', 10, 200, 10);
		addSwitch(providers, 'spotlight-emoji', 'Emoji &amp; developer symbols', 'Quick search and copy emojis, arrows and math symbols');
		addSwitch(providers, 'spotlight-shell', 'Shell command runner ($)', 'Run commands in terminal or silently in the background');
		addSwitch(providers, 'spotlight-web', 'Web search &amp; !bangs', 'Offer web search and bangs like !gh, !yt, !w, !mdn, !so');
		addChoice(providers, 'spotlight-search-engine', 'Default search engine', '', {
			google: 'Google',
			duckduckgo: 'DuckDuckGo',
			bing: 'Bing',
			brave: 'Brave Search',
			kagi: 'Kagi',
		});

		const snippetsGroup = new Adw.PreferencesGroup({
			title: 'Snippets',
			description: 'Use {date}, {time}, {iso} or {clipboard} tokens. Prefix ";" or "s " in Spotlight.',
		});
		const snippetRows = [];
		const nameEntry = new Adw.EntryRow({ title: 'Snippet name (e.g. standup)' });
		const contentEntry = new Adw.EntryRow({ title: 'Expansion text (e.g. Date: {date})' });
		const addBtn = new Gtk.Button({
			label: 'Add',
			valign: Gtk.Align.CENTER,
			css_classes: ['suggested-action'],
		});

		contentEntry.add_suffix(addBtn);

		const rebuildSnippets = () => {
			for (const row of snippetRows) {
				snippetsGroup.remove(row);
			}

			snippetRows.length = 0;
			const entries = settings.get_strv('spotlight-snippets');

			for (const raw of entries) {
				const sep = raw.indexOf('::');
				const label = sep > 0 ? raw.slice(0, sep) : raw;
				const body = sep > 0 ? raw.slice(sep + 2) : '';
				const row = new Adw.ActionRow({
					title: GLib.markup_escape_text(label, -1),
					subtitle: GLib.markup_escape_text(body.replace(/\s+/g, ' '), -1),
				});
				const rm = new Gtk.Button({
					icon_name: 'user-trash-symbolic',
					valign: Gtk.Align.CENTER,
					css_classes: ['flat'],
					tooltip_text: 'Delete snippet',
				});

				rm.connect('clicked', () => {
					settings.set_strv('spotlight-snippets', settings.get_strv('spotlight-snippets').filter(item => item !== raw));
				});
				row.add_suffix(rm);
				snippetsGroup.add(row);
				snippetRows.push(row);
			}
		};

		addBtn.connect('clicked', () => {
			const name = nameEntry.text.trim();
			const body = contentEntry.text;

			if (!name || !body) {
				return;
			}

			const current = settings.get_strv('spotlight-snippets').filter(item => !item.startsWith(`${name}::`));

			settings.set_strv('spotlight-snippets', [...current, `${name}::${body}`]);
			nameEntry.text = '';
			contentEntry.text = '';
		});
		snippetsGroup.add(nameEntry);
		snippetsGroup.add(contentEntry);
		spotlightSignalIds.push(settings.connect('changed::spotlight-snippets', rebuildSnippets));
		rebuildSnippets();

		const prefixGroup = new Adw.PreferencesGroup({
			title: 'Mode Prefixes &amp; Presets',
			description: 'Single-letter aliases use Raycast-style "letter + Space" so normal search is never hijacked.',
		});

		addChoice(prefixGroup, 'spotlight-prefix-preset', 'Prefix preset', 'Switch between Single-Letter, Classic Symbols, or Custom', {
			single: PREFIX_PRESETS.single.label,
			classic: PREFIX_PRESETS.classic.label,
			custom: 'Custom',
		});

		const conflictRow = new Adw.ActionRow({
			title: 'Prefix conflict detected',
			visible: false,
		});

		conflictRow.add_css_class('error');
		prefixGroup.add(conflictRow);

		const prefixEntries = new Map();
		let syncingPrefixUi = false;

		const refRow = new Adw.ActionRow({
			title: 'Prefix shortcuts',
			subtitle: '',
		});

		const buildPrefixSummary = map => {
			const parts = PREFIX_MODES
				.map(({ id }) => {
					const p = map[id] ?? '';

					return p ? `${p} ${id}` : null;
				})
				.filter(Boolean);

			parts.push('/ or ~ browse', '!gh !yt !w !mdn');
			return GLib.markup_escape_text(parts.join('   '), -1);
		};

		const syncPrefixUi = () => {
			const preset = settings.get_string('spotlight-prefix-preset');
			const activeMap = resolvePrefixes(preset, settings.get_strv('spotlight-prefixes'));
			const conflicts = findPrefixConflicts(activeMap);

			syncingPrefixUi = true;

			for (const { id } of PREFIX_MODES) {
				const entry = prefixEntries.get(id);

				if (entry && entry.text !== (activeMap[id] ?? '')) {
					entry.text = activeMap[id] ?? '';
				}
			}

			syncingPrefixUi = false;
			refRow.subtitle = buildPrefixSummary(activeMap);

			if (conflicts.length > 0) {
				const desc = conflicts.map(c => `"${c.prefix}" (${c.modes.join(', ')})`).join('; ');

				conflictRow.subtitle = GLib.markup_escape_text(`Duplicate prefix: ${desc}`, -1);
				conflictRow.visible = true;
			} else {
				conflictRow.visible = false;
			}
		};

		const commitCustomPrefixes = () => {
			if (syncingPrefixUi) {
				return;
			}

			const map = {};

			for (const { id } of PREFIX_MODES) {
				const val = prefixEntries.get(id)?.text.trim().toLowerCase() ?? '';

				if (val) {
					map[id] = val;
				}
			}

			settings.set_strv('spotlight-prefixes', serializePrefixEntries(map));

			if (settings.get_string('spotlight-prefix-preset') !== 'custom') {
				settings.set_string('spotlight-prefix-preset', 'custom');
			} else {
				syncPrefixUi();
			}
		};

		for (const { id, label, hint } of PREFIX_MODES) {
			const row = new Adw.ActionRow({
				title: GLib.markup_escape_text(label, -1),
				subtitle: GLib.markup_escape_text(hint, -1),
			});
			const entry = new Gtk.Entry({
				valign: Gtk.Align.CENTER,
				width_chars: 8,
				max_length: 12,
				placeholder_text: PREFIX_PRESETS.single.prefixes[id] ?? '',
			});

			entry.connect('changed', commitCustomPrefixes);
			row.add_suffix(entry);
			prefixGroup.add(row);
			prefixEntries.set(id, entry);
		}

		spotlightSignalIds.push(settings.connect('changed::spotlight-prefix-preset', syncPrefixUi));
		spotlightSignalIds.push(settings.connect('changed::spotlight-prefixes', syncPrefixUi));
		syncPrefixUi();

		const quickRef = new Adw.PreferencesGroup({ title: 'Quick Reference &amp; Test' });
		const openRow = new Adw.ActionRow({
			title: 'Open Spotlight',
			subtitle: 'Toggles the launcher immediately via D-Bus',
			activatable: true,
		});

		openRow.add_suffix(new Gtk.Image({ icon_name: 'system-search-symbolic' }));
		openRow.connect('activated', () => {
			Gio.DBus.session.call(
				'org.gnome.Shell',
				'/org/gnome/shell/extensions/GlassSurfaces/Spotlight',
				'org.gnome.shell.extensions.GlassSurfaces.Spotlight',
				'Toggle',
				null,
				null,
				Gio.DBusCallFlags.NO_AUTO_START,
				2000,
				null,
				null
			);
		});
		quickRef.add(refRow);
		quickRef.add(openRow);

		return [general, appearance, providers, prefixGroup, snippetsGroup, quickRef];
	}

	/** Built-in Liquid Glass Tiling Assistant and Floating Screenshot HUD + Pin to Screen preferences. */
	_buildWorkspaceGroups(_window, settings, { addSwitch, addNumber, addChoice }, toast) {
		const tiling = new Adw.PreferencesGroup({
			title: 'Tiling Assistant',
			description: 'Built-in Liquid Glass window snapping, 6-preset top-edge Snap Layouts, assistive Tiling Popup, adaptive Shift-drag and synced border resize',
		});

		addSwitch(tiling, 'show-tiling', 'Enable Tiling Assistant', 'Replaces Ubuntu Tiling Assistant with zero idle GPU cost');

		// Detect Ubuntu Tiling Assistant conflict and offer a 1-click disable button.
		try {
			const shellSettings = new Gio.Settings({ schema_id: 'org.gnome.shell' });
			const conflictId = 'tiling-assistant@ubuntu.com';
			const conflictRow = new Adw.ActionRow({
				title: 'Ubuntu Tiling Assistant is enabled',
				subtitle: 'Disable it to avoid duplicate snap previews and shortcut conflicts',
			});
			const disableBtn = new Gtk.Button({
				label: 'Disable Ubuntu TA',
				valign: Gtk.Align.CENTER,
				css_classes: ['destructive-action'],
			});

			const syncConflict = () => {
				const enabled = shellSettings.get_strv('enabled-extensions');

				conflictRow.visible = enabled.includes(conflictId);
			};

			disableBtn.connect('clicked', () => {
				const enabled = shellSettings.get_strv('enabled-extensions').filter(id => id !== conflictId);
				const disabled = shellSettings.get_strv('disabled-extensions');

				shellSettings.set_strv('enabled-extensions', enabled);

				if (!disabled.includes(conflictId)) {
					shellSettings.set_strv('disabled-extensions', [...disabled, conflictId]);
				}

				syncConflict();
				toast('Disabled Ubuntu Tiling Assistant');
			});
			conflictRow.add_suffix(disableBtn);
			shellSettings.connect('changed::enabled-extensions', syncConflict);
			syncConflict();
			tiling.add(conflictRow);
		} catch {}

		addNumber(tiling, 'tiling-window-gap', 'Inner window gap', 'Space in pixels between adjacent tiled windows', 0, 24, 2);
		addNumber(tiling, 'tiling-screen-gap', 'Outer screen gap', 'Margin in pixels from monitor work area edges', 0, 24, 2);
		addSwitch(tiling, 'tiling-layout-picker', 'Top-edge Snap Layouts bar', 'Drag to top-center for 50/50, 65/35, 3-column, Main+Stack, 2×2 and Maximize');
		addSwitch(tiling, 'tiling-popup', 'Assistive Tiling Popup', 'Offer other open windows to fill remaining space after snapping');
		addSwitch(tiling, 'tiling-raise-group', 'Raise tile group together', 'Focusing one tiled window brings its tiled partners forward');
		addSwitch(tiling, 'tiling-maximize-with-gap', 'Gap around maximized windows', 'Keep outer screen gap even when maximizing');

		const shortcutsRow = new Adw.ActionRow({
			title: 'Shortcuts &amp; Gestures',
			subtitle: 'Super+←/→ cycle 50/65/35% · Super+↑/↓ top/bottom/quarter/max · Super+Alt+C center · Ctrl/Shift+Drag adaptive',
		});

		tiling.add(shortcutsRow);

		const pickerTestRow = new Adw.ActionRow({
			title: 'Preview Snap Layouts bar',
			subtitle: 'Briefly shows the top-edge Liquid Glass Snap Layouts bar',
			activatable: true,
		});

		pickerTestRow.add_suffix(new Gtk.Image({ icon_name: 'media-playback-start-symbolic' }));
		pickerTestRow.connect('activated', () => {
			const call = method => Gio.DBus.session.call(
				'org.gnome.Shell',
				'/org/gnome/shell/extensions/GlassSurfaces/Tiling',
				'org.gnome.shell.extensions.GlassSurfaces.Tiling',
				method,
				null,
				null,
				Gio.DBusCallFlags.NO_AUTO_START,
				2000,
				null,
				null
			);

			call('ShowLayoutPicker');
			GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 2600, () => call('HideLayoutPicker'));
		});
		tiling.add(pickerTestRow);

		const shot = new Adw.PreferencesGroup({
			title: 'Floating Screenshot &amp; Pin to Screen',
			description: 'After any GNOME screenshot, shows a floating glass preview for drag-and-drop into chat/browser, 1-click Copy, Delete, or always-on-top Pin to Screen',
		});

		addSwitch(shot, 'show-screenshot', 'Enable Floating Screenshot HUD', 'Event-driven watcher with 0 idle RAM/CPU/GPU');
		addChoice(shot, 'screenshot-position', 'Preview corner', 'Where the floating thumbnail appears', {
			'bottom-right': 'Bottom right',
			'bottom-left': 'Bottom left',
		});
		addNumber(shot, 'screenshot-duration', 'Auto-dismiss duration', 'Seconds before closing (pauses on hover or drag)', 2, 15, 1);
		addSwitch(shot, 'screenshot-suppress-notification', 'Suppress duplicate GNOME banner', 'Hides the stock Screenshot Captured banner when the floating preview opens');
		addNumber(shot, 'screenshot-pin-max', 'Maximum pinned screenshots', 'Oldest pin closes automatically to keep RAM bounded', 1, 12, 1);

		const pinHelpRow = new Adw.ActionRow({
			title: 'Pin to Screen controls',
			subtitle: 'Drag to move · Scroll to zoom · Ctrl+Scroll for opacity · Middle-click to unpin',
		});

		shot.add(pinHelpRow);

		const closePinsRow = new Adw.ActionRow({
			title: 'Unpin all screenshots',
			subtitle: 'Closes every floating pinned reference overlay immediately',
			activatable: true,
		});

		closePinsRow.add_suffix(new Gtk.Image({ icon_name: 'window-close-symbolic' }));
		closePinsRow.connect('activated', () => {
			Gio.DBus.session.call(
				'org.gnome.Shell',
				'/org/gnome/shell/extensions/GlassSurfaces/Screenshot',
				'org.gnome.shell.extensions.GlassSurfaces.Screenshot',
				'CloseAllPins',
				null,
				null,
				Gio.DBusCallFlags.NO_AUTO_START,
				2000,
				null,
				null
			);
			toast('Cleared all pinned screenshots');
		});
		shot.add(closePinsRow);

		return [tiling, shot];
	}

	/** Dedicated top-level Meniscus Link page: devices, sync toggles, custom commands & Nautilus setup. */
	_buildLinkGroups(window, settings, { addSwitch, addText, toast }) {
		const callLink = (method, params = null) => new Promise((resolve, reject) => {
			Gio.DBus.session.call(
				'org.meniscus.Link',
				'/org/meniscus/Link',
				'org.meniscus.Link',
				method,
				params,
				null,
				Gio.DBusCallFlags.NO_AUTO_START,
				4000,
				null,
				(conn, res) => {
					try {
						resolve(conn.call_finish(res)?.deepUnpack?.() ?? null);
					} catch (err) {
						reject(err);
					}
				}
			);
		});

		const general = new Adw.PreferencesGroup({
			title: 'Meniscus Link',
			description: 'Built-in lightweight KDE Connect v7/v8 phone sync — zero extra daemon, zero GTK3',
		});

		// Conflict banner when standalone GSConnect is enabled (both share port 1716).
		try {
			const shellSettings = new Gio.Settings({ schema_id: 'org.gnome.shell' });
			const conflictId = 'gsconnect@andyholmes.github.io';
			const conflictRow = new Adw.ActionRow({
				title: 'GSConnect extension is enabled',
				subtitle: 'Disable GSConnect so Meniscus Link can bind discovery port 1716',
			});
			const disableBtn = new Gtk.Button({
				label: 'Disable GSConnect',
				valign: Gtk.Align.CENTER,
				css_classes: ['destructive-action'],
			});
			const syncConflict = () => {
				conflictRow.visible = shellSettings.get_strv('enabled-extensions').includes(conflictId);
			};

			disableBtn.connect('clicked', () => {
				const enabled = shellSettings.get_strv('enabled-extensions').filter(id => id !== conflictId);
				const disabled = shellSettings.get_strv('disabled-extensions');

				shellSettings.set_strv('enabled-extensions', enabled);
				if (!disabled.includes(conflictId)) {
					shellSettings.set_strv('disabled-extensions', [...disabled, conflictId]);
				}

				syncConflict();
				toast('Disabled GSConnect (log out/in if port 1716 is still busy)');
			});
			conflictRow.add_suffix(disableBtn);
			shellSettings.connect('changed::enabled-extensions', syncConflict);
			syncConflict();
			general.add(conflictRow);
		} catch {}

		addSwitch(general, 'show-link', 'Enable Meniscus Link', 'Run built-in phone integration inside GNOME Shell');
		addText(general, 'link-device-name', 'Desktop name (blank = hostname)');
		addSwitch(general, 'link-panel-pill', 'Show phone battery pill in top bar', 'Appears only while a paired phone is connected');

		const dirRow = new Adw.ActionRow({ title: 'Downloads folder', activatable: true });
		const refreshDir = () => {
			const val = settings.get_string('link-receive-dir');

			dirRow.subtitle = GLib.markup_escape_text(val || 'System Downloads folder', -1);
		};

		dirRow.add_suffix(new Gtk.Image({ icon_name: 'folder-open-symbolic' }));
		dirRow.connect('activated', () => {
			new Gtk.FileDialog({ title: 'Choose Receive Folder' }).select_folder(window, null, (dialog, result) => {
				try {
					const path = dialog.select_folder_finish(result)?.get_path();

					if (path) {
						settings.set_string('link-receive-dir', path);
					}
				} catch {}
			});
		});
		settings.connect('changed::link-receive-dir', refreshDir);
		refreshDir();
		general.add(dirRow);

		// Live Devices group.
		const devicesGroup = new Adw.PreferencesGroup({
			title: 'Devices',
			description: 'Open KDE Connect on Android/iOS on the same Wi-Fi network',
		});
		const scanRow = new Adw.ActionRow({
			title: 'Scan nearby devices',
			subtitle: 'Broadcast discovery &amp; reconnect paired devices',
			activatable: true,
		});

		scanRow.add_suffix(new Gtk.Image({ icon_name: 'view-refresh-symbolic' }));
		devicesGroup.add(scanRow);

		const ipRow = new Adw.EntryRow({
			title: 'Connect by IP (e.g. 192.168.1.42)',
			show_apply_button: true,
		});

		ipRow.connect('apply', () => {
			const addr = ipRow.text.trim();

			if (!addr) {
				return;
			}

			callLink('ConnectHost', new GLib.Variant('(s)', [addr]))
				.then(([ok]) => toast(ok ? `Connecting to ${addr}…` : 'Invalid address or Meniscus Link is off'))
				.catch(() => toast('Enable Meniscus Link first'));
		});
		devicesGroup.add(ipRow);

		const deviceRows = [];
		const rebuildDevices = async () => {
			for (const r of deviceRows) {
				devicesGroup.remove(r);
			}

			deviceRows.length = 0;

			let devices = [];

			try {
				const res = await callLink('ListDevices');

				devices = res ? JSON.parse(res[0]) : [];
			} catch {
				const offlineRow = new Adw.ActionRow({
					title: 'Meniscus Link service is inactive',
					subtitle: 'Turn on Meniscus Link above (or log out &amp; back in after installing)',
				});

				devicesGroup.add(offlineRow);
				deviceRows.push(offlineRow);
				return;
			}

			if (devices.length === 0) {
				const emptyRow = new Adw.ActionRow({
					title: 'No devices found yet',
					subtitle: 'Click Scan above or enter your phone IP address',
				});

				devicesGroup.add(emptyRow);
				deviceRows.push(emptyRow);
				return;
			}

			for (const dev of devices) {
				const parts = [];

				parts.push(dev.connected ? 'Connected' : 'Offline');
				parts.push(dev.paired ? 'Paired' : 'Not paired');
				if (dev.battery >= 0) {
					parts.push(`${dev.battery}%${dev.charging ? ' charging' : ''}`);
				}
				if (dev.pairState === 'incoming' && dev.verificationKey) {
					parts.push(`Code: ${dev.verificationKey}`);
				}

				const row = new Adw.ActionRow({
					title: GLib.markup_escape_text(dev.name || 'Phone', -1),
					subtitle: GLib.markup_escape_text(parts.join(' · '), -1),
				});

				row.add_prefix(new Gtk.Image({
					icon_name: dev.battery >= 0
						? batteryIconName(dev.battery, dev.charging)
						: deviceIconName(dev.type),
				}));

				const addBtn = (label, onClick, styleClass = '') => {
					const btn = new Gtk.Button({ label, valign: Gtk.Align.CENTER });

					if (styleClass) {
						btn.add_css_class(styleClass);
					}
					btn.connect('clicked', onClick);
					row.add_suffix(btn);
				};

				if (dev.pairState === 'incoming') {
					addBtn('Accept', () => callLink('AcceptPair', new GLib.Variant('(s)', [dev.id])).then(rebuildDevices), 'suggested-action');
					addBtn('Reject', () => callLink('RejectPair', new GLib.Variant('(s)', [dev.id])).then(rebuildDevices));
				} else if (!dev.paired && dev.connected) {
					addBtn('Pair', () => callLink('Pair', new GLib.Variant('(s)', [dev.id])).then(rebuildDevices), 'suggested-action');
				} else if (dev.paired) {
					if (dev.connected) {
						addBtn('Ring', () => callLink('Ring', new GLib.Variant('(s)', [dev.id])));
						addBtn('Files', () => callLink('MountSftp', new GLib.Variant('(sb)', [dev.id, true])));
					}
					addBtn('Unpair', () => callLink('Unpair', new GLib.Variant('(s)', [dev.id])).then(rebuildDevices), 'destructive-action');
				}

				devicesGroup.add(row);
				deviceRows.push(row);
			}
		};

		scanRow.connect('activated', () => {
			callLink('Scan')
				.then(() => GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 900, () => rebuildDevices()))
				.catch(() => toast('Enable Meniscus Link first'));
		});
		rebuildDevices();

		// Features group.
		const features = new Adw.PreferencesGroup({ title: 'Sync &amp; Features' });

		addSwitch(features, 'link-clipboard-send', 'Send clipboard to phone', 'Automatically sync copied text from this computer');
		addSwitch(features, 'link-clipboard-receive', 'Receive clipboard from phone', 'Automatically apply text copied on your phone');
		addSwitch(features, 'link-notifications', 'Show phone notifications', 'Includes inline Quick Reply and two-way dismiss');
		addSwitch(features, 'link-send-notifications', 'Forward desktop notifications to phone');
		addSwitch(features, 'link-remote-input', 'Remote touchpad &amp; keyboard', 'Control mouse, scroll, keyboard &amp; presenter via Wayland virtual input');
		addSwitch(features, 'link-media-remote', 'Media remote (MPRIS)', 'Control desktop media playback from your phone');
		addSwitch(features, 'link-system-volume', 'System volume control', 'Adjust desktop audio output volume from your phone');
		addSwitch(features, 'link-telephony-pause', 'Pause media on phone calls', 'Mutes output while ringing and restores afterwards');
		addSwitch(features, 'link-auto-open-urls', 'Auto-open shared URLs', 'Opens single links shared from your phone in your browser');
		addSwitch(features, 'link-sftp-automount', 'Auto-mount phone storage (SFTP)', 'Mounts device storage automatically on connect');
		addSwitch(features, 'link-island-alerts', 'Dynamic Island alerts', 'Shows pairing, transfer progress, calls &amp; notifications in Island');

		// Custom Commands group.
		const commandsGroup = new Adw.PreferencesGroup({
			title: 'Run Commands',
			description: 'Allowlisted commands your phone can trigger on this computer',
		});
		const cmdNameEntry = new Adw.EntryRow({ title: 'Command label' });
		const cmdShellEntry = new Adw.EntryRow({ title: 'Shell command', show_apply_button: true });
		const cmdRows = [];
		const rebuildCommands = () => {
			for (const r of cmdRows) {
				commandsGroup.remove(r);
			}

			cmdRows.length = 0;

			const map = parseCommandsJson(settings.get_string('link-commands'));

			for (const [id, info] of Object.entries(map)) {
				const row = new Adw.ActionRow({
					title: GLib.markup_escape_text(info.name, -1),
					subtitle: GLib.markup_escape_text(info.command, -1),
				});
				const rmBtn = new Gtk.Button({
					icon_name: 'user-trash-symbolic',
					valign: Gtk.Align.CENTER,
					css_classes: ['flat'],
				});

				rmBtn.connect('clicked', () => {
					const next = parseCommandsJson(settings.get_string('link-commands'));

					delete next[id];
					settings.set_string('link-commands', serializeCommandsJson(next));
				});
				row.add_suffix(rmBtn);
				commandsGroup.add(row);
				cmdRows.push(row);
			}
		};

		const addCommand = (name, command) => {
			const n = name.trim();
			const c = command.trim();

			if (!n || !c) {
				return;
			}

			const map = parseCommandsJson(settings.get_string('link-commands'));

			map[GLib.uuid_string_random()] = { name: n, command: c };
			settings.set_string('link-commands', serializeCommandsJson(map));
		};

		cmdShellEntry.connect('apply', () => {
			addCommand(cmdNameEntry.text || 'Command', cmdShellEntry.text);
			cmdNameEntry.text = '';
			cmdShellEntry.text = '';
		});
		commandsGroup.add(cmdNameEntry);
		commandsGroup.add(cmdShellEntry);

		const presetsRow = new Adw.ActionRow({ title: 'Quick presets', subtitle: 'Add common desktop commands' });

		for (const [label, cmd] of [
			['Lock', 'loginctl lock-session'],
			['Suspend', 'systemctl suspend'],
			['Screenshot', 'gnome-screenshot'],
		]) {
			const btn = new Gtk.Button({ label, valign: Gtk.Align.CENTER });

			btn.connect('clicked', () => {
				addCommand(label, cmd);
				toast(`Added command: ${label}`);
			});
			presetsRow.add_suffix(btn);
		}
		commandsGroup.add(presetsRow);
		settings.connect('changed::link-commands', rebuildCommands);
		rebuildCommands();

		// Nautilus integration group.
		const nautilusGroup = new Adw.PreferencesGroup({
			title: 'Files (Nautilus) Integration',
			description: 'Right-click files or folders to Send to Phone, or right-click inside a folder to Browse Storage',
		});
		const extDir = GLib.build_filenamev([GLib.get_user_data_dir(), 'nautilus-python', 'extensions']);
		const targetPath = GLib.build_filenamev([extDir, 'nautilus-meniscus-link.py']);
		const sourcePath = GLib.build_filenamev([this.path, 'nautilus-meniscus-link.py']);

		const nautilusRow = new Adw.ActionRow({ title: 'Nautilus extension' });
		const nautilusBtn = new Gtk.Button({ valign: Gtk.Align.CENTER });

		const syncNautilus = () => {
			const installed = GLib.file_test(targetPath, GLib.FileTest.EXISTS);

			nautilusRow.subtitle = installed
				? 'Installed in ~/.local/share/nautilus-python/extensions/'
				: 'Not installed — click Install to enable right-click actions';
			nautilusBtn.label = installed ? 'Remove' : 'Install';
			nautilusBtn.remove_css_class('destructive-action');
			nautilusBtn.remove_css_class('suggested-action');
			nautilusBtn.add_css_class(installed ? 'destructive-action' : 'suggested-action');
		};

		nautilusBtn.connect('clicked', () => {
			try {
				if (GLib.file_test(targetPath, GLib.FileTest.EXISTS)) {
					Gio.File.new_for_path(targetPath).delete(null);
					toast('Removed Nautilus extension');
				} else {
					GLib.mkdir_with_parents(extDir, 0o755);
					Gio.File.new_for_path(targetPath).make_symbolic_link(sourcePath, null);
					toast('Installed Nautilus extension (click Restart Files below)');
				}
			} catch (err) {
				toast(`Failed: ${err.message}`);
			}
			syncNautilus();
		});
		nautilusRow.add_suffix(nautilusBtn);
		syncNautilus();
		nautilusGroup.add(nautilusRow);

		const restartRow = new Adw.ActionRow({
			title: 'Restart Files (Nautilus)',
			subtitle: 'Reloads Nautilus so context menu changes appear immediately',
			activatable: true,
		});

		restartRow.add_suffix(new Gtk.Image({ icon_name: 'view-refresh-symbolic' }));
		restartRow.connect('activated', () => {
			try {
				GLib.spawn_command_line_async('nautilus -q');
				toast('Restarted Files');
			} catch (err) {
				toast(`Could not restart Files: ${err.message}`);
			}
		});
		nautilusGroup.add(restartRow);

		return [general, devicesGroup, features, commandsGroup, nautilusGroup];
	}

	/** Batteries of the computer, and the one that was chosen even if it is gone. */
	_batteries() {
		const chosen = this.getSettings().get_string('vitals-battery');
		const found = { '': 'The first one' };

		try {
			const entries = Gio.File.new_for_path('/sys/class/power_supply').enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);

			for (const info of entries) {
				const name = info.get_name();

				if (/^(BAT|CMB|macsmc-battery)/.test(name)) {
					found[name] = name;
				}
			}
		} catch {
			// None at all.
		}

		return chosen ? { ...found, [chosen]: chosen } : found;
	}

	/** Picks the file for the logo. Only there when the logo comes from one. */
	_pictureRow(window, settings) {
		const row = new Adw.ActionRow({ title: 'Picture', activatable: true });
		const show = () => {
			row.visible = settings.get_string('logo-icon') === 'file';
			row.subtitle = GLib.markup_escape_text(settings.get_string('logo-file') || 'Choose a file', -1);
		};

		row.add_suffix(new Gtk.Image({ icon_name: 'document-open-symbolic' }));
		row.connect('activated', () => {
			const filter = new Gtk.FileFilter({ name: 'Pictures' });

			filter.add_mime_type('image/*');
			new Gtk.FileDialog({ title: 'Logo', default_filter: filter }).open(window, null, (dialog, result) => {
				try {
					settings.set_string('logo-file', dialog.open_finish(result).get_path() ?? '');
				} catch {
					// Closed without choosing.
				}
			});
		});
		settings.connect('changed', show);
		show();

		return row;
	}
}
