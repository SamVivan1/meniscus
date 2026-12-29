import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { MAX_PRESET_BYTES, parsePreset, serializePreset } from './presetData.js';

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
		addPart(bar, 'show-vitals', 'Vitals', 'Processor, memory, heat and more. Pin what you want to see from its card', page => {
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
				title: 'Test & Preview',
				description: 'Trigger sample alerts right in the top bar without disconnecting hardware',
			});

			addSwitch(behavior, 'island-hover-expand', 'Expand on hover', 'Opens a glass card with details and quick actions');
			addSwitch(behavior, 'island-disconnected', 'Disconnected alerts', 'Shows a short alert when a device disconnects or unplugs');

			addSwitch(features, 'island-osd', 'Unified OSD', 'Shows volume, brightness and keyboard light inside the Island');
			addSwitch(features, 'island-privacy', 'Privacy indicators', 'Live dots for camera, mic and screen share with quick Mute/Stop');
			addSwitch(features, 'island-live-activities', 'Live activities', 'Countdown timers, Pomodoro, screen recording and download progress');
			addSwitch(features, 'island-notifications', 'Notification morph-in', 'Shows new notifications in the Island before Notification Center');
			addSwitch(features, 'island-shelf', 'Drop Shelf', 'Drag files, links or text to the top bar to hold them across apps');

			addSwitch(devices, 'island-bluetooth', 'Bluetooth', 'TWS, headphones, mice, keyboards and live battery');
			addSwitch(devices, 'island-power', 'Power & 2.4GHz dongles', 'Charger plug/unplug and UPower wireless devices');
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
			addTestButton('Charger & Wireless Mouse', 'Queues UPower charger and 2.4GHz mouse battery', () => {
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

		addSwitch(general, 'follow-style', 'Follow Dark Style', 'Switches the Shell and older apps along');
		addChoice(general, 'save-power', 'Save power', 'Only the wallpaper shows through windows',
			{ never: 'Never', battery: 'On battery', always: 'Always' });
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
			title: 'Backup & Presets',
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

		for (const [title, icon_name, groups] of [
			['Glass', 'preferences-desktop-appearance-symbolic', [general, ...(AMBIENT_WALLPAPER_ENABLED ? [wallpaper] : []), blur, motion, presets]],
			['Dock', 'view-app-grid-symbolic', [dock, items, stacks]],
			['Top bar', 'focus-top-bar-symbolic', [look, bar]],
		]) {
			const page = new Adw.PreferencesPage({ title, icon_name });

			groups.forEach(group => page.add(group));
			window.add(page);
		}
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
