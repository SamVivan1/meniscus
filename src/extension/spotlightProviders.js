// GNOME Shell data providers for Meniscus Spotlight.
// Event-driven clipboard watcher, lazy file/recent indexer, window tiling commands,
// apps, open windows, snippets, and debounced frecency persistence.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { getMixerControl } from 'resource:///org/gnome/shell/ui/status/volume.js';

import {
	ClipboardStore,
	FrecencyStore,
	buildWebSearch,
	detectDirectUrl,
	evaluateColor,
	evaluateDateTime,
	evaluateMath,
	evaluateUnitConversion,
	expandSnippet,
	parseSnippets,
	previewStats,
	scoreEntry,
	searchEmojis,
} from './spotlightData.js';

try {
	Gio._promisify(Gio.File.prototype, 'load_contents_async');
	Gio._promisify(Gio.File.prototype, 'query_info_async');
	Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
	Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
	Gio._promisify(Gio.File.prototype, 'replace_contents_async');
} catch {
	// Already promisified by another module.
}

const MAX_RECENT_FILES = 30;
const MAX_SEARCH_FILES = 25;
const MAX_PATH_ENTRIES = 35;
const SKIP_DIRS = new Set([
	'node_modules', '.git', '.hg', '.svn', 'build', 'dist', 'target', '__pycache__', '.cache',
]);
const FILE_ATTRS = 'standard::name,standard::display-name,standard::type,standard::icon,standard::size,time::modified';

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });
const UTF8_ENCODER = new TextEncoder();

function formatBytes(bytes) {
	if (!Number.isFinite(bytes) || bytes < 0) {
		return '';
	}

	if (bytes < 1024) {
		return `${bytes} B`;
	}

	const units = ['KB', 'MB', 'GB', 'TB'];
	let val = bytes / 1024;
	let i = 0;

	while (val >= 1024 && i < units.length - 1) {
		val /= 1024;
		i++;
	}

	return `${val >= 10 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

function formatMtime(unixSec) {
	if (!Number.isFinite(unixSec) || unixSec <= 0) {
		return '';
	}

	try {
		return new Date(unixSec * 1000).toLocaleString();
	} catch {
		return '';
	}
}

function compactPath(fullPath) {
	const home = GLib.get_home_dir();

	if (home && fullPath.startsWith(home)) {
		return `~${fullPath.slice(home.length)}`;
	}

	return fullPath;
}

function expandHome(path) {
	if (path === '~') {
		return GLib.get_home_dir();
	}

	if (path.startsWith('~/')) {
		return GLib.build_filenamev([GLib.get_home_dir(), path.slice(2)]);
	}

	return path;
}

function launchTerminalCommand(command = '') {
	const hasXdg = Boolean(GLib.find_program_in_path('xdg-terminal-exec'));
	let cmdline;

	if (command) {
		const quoted = GLib.shell_quote(`${command}; exec ${GLib.getenv('SHELL') || 'bash'}`);

		if (hasXdg) {
			cmdline = `xdg-terminal-exec sh -c ${quoted}`;
		} else if (GLib.find_program_in_path('ptyxis')) {
			cmdline = `ptyxis -- sh -c ${quoted}`;
		} else if (GLib.find_program_in_path('kgx')) {
			cmdline = `kgx -- sh -c ${quoted}`;
		} else {
			cmdline = `gnome-terminal -- sh -c ${quoted}`;
		}
	} else if (hasXdg) {
		cmdline = 'xdg-terminal-exec';
	} else if (GLib.find_program_in_path('ptyxis')) {
		cmdline = 'ptyxis';
	} else if (GLib.find_program_in_path('kgx')) {
		cmdline = 'kgx';
	} else {
		cmdline = 'gnome-terminal';
	}

	try {
		Main.overview.hide();
		Gio.AppInfo.create_from_commandline(cmdline, 'Terminal', Gio.AppInfoCreateFlags.NONE)
			.launch([], global.create_app_launch_context(0, -1));
	} catch (error) {
		Main.notifyError('Spotlight', `Could not open terminal: ${error.message}`);
	}
}

function launchUri(uri, fallbackLabel = 'Item') {
	try {
		Main.overview.hide();
		Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context(0, -1));
	} catch (error) {
		Main.notifyError(fallbackLabel, error.message);
	}
}

function copyText(text, toast) {
	St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, String(text ?? ''));
	toast?.('Copied to clipboard');
}

function isRealWindow(win) {
	if (!win || win.is_skip_taskbar()) {
		return false;
	}

	const type = win.get_window_type();

	return type === Meta.WindowType.NORMAL || type === Meta.WindowType.DIALOG;
}

function getWorkAreaForWindow(win) {
	const monitor = win.get_monitor();

	return Main.layoutManager.getWorkAreaForMonitor(monitor >= 0 ? monitor : Main.layoutManager.primaryIndex);
}

function tileWindow(win, preset) {
	if (!win) {
		return false;
	}

	try {
		const area = getWorkAreaForWindow(win);

		if (win.minimized) {
			win.unminimize();
		}

		if (preset === 'maximize') {
			if (win.maximized_horizontally && win.maximized_vertically) {
				win.unmaximize();
			} else {
				win.maximize();
			}

			Main.activateWindow(win);
			return true;
		}

		win.unmaximize();

		let x = area.x;
		let y = area.y;
		let w = area.width;
		let h = area.height;

		switch (preset) {
		case 'left':
			w = Math.floor(area.width / 2);
			break;
		case 'right':
			w = Math.floor(area.width / 2);
			x = area.x + area.width - w;
			break;
		case 'top':
			h = Math.floor(area.height / 2);
			break;
		case 'bottom':
			h = Math.floor(area.height / 2);
			y = area.y + area.height - h;
			break;
		case 'center':
			w = Math.min(w, Math.round(area.width * 0.72));
			h = Math.min(h, Math.round(area.height * 0.78));
			x = area.x + Math.round((area.width - w) / 2);
			y = area.y + Math.round((area.height - h) / 2);
			break;
		}

		win.move_resize_frame(true, x, y, w, h);
		Main.activateWindow(win);
		return true;
	} catch {
		return false;
	}
}

function moveWindowWorkspace(win, delta) {
	if (!win) {
		return false;
	}

	try {
		const manager = global.workspace_manager;
		const current = win.get_workspace()?.index() ?? manager.get_active_workspace_index();
		const targetIdx = Math.max(0, Math.min(manager.n_workspaces - 1, current + delta));
		const ws = manager.get_workspace_by_index(targetIdx);

		if (ws) {
			win.change_workspace(ws);
			ws.activate(global.get_current_time());
			Main.activateWindow(win);
			return true;
		}
	} catch {}

	return false;
}

export class SpotlightProviders {
	constructor(settings, hooks, { onToast, onConfirm, onInvalidate } = {}) {
		this._settings = settings;
		this._hooks = hooks;
		this._onToast = onToast;
		this._onConfirm = onConfirm;
		this._onInvalidate = onInvalidate;

		this._cancellable = new Gio.Cancellable();
		this._fileSearchCancel = null;
		this._frecencySaveId = 0;
		this._recentTimer = 0;
		this._recentEtag = null;
		this._recentFiles = [];
		this._recentLoaded = false;

		this.lastFocusedWindow = null;
		this.frecency = new FrecencyStore();
		this.clipboard = new ClipboardStore(settings.get_int('spotlight-clipboard-max'));
		this._selection = null;
		this._lastClipboardText = '';
		this._ignoreNextClipboard = false;

		this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
		this._colorSettings = new Gio.Settings({ schema_id: 'org.gnome.settings-daemon.plugins.color' });
		this._notifSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.notifications' });

		this._cacheFile = Gio.File.new_for_path(
			GLib.build_filenamev([GLib.get_user_cache_dir(), 'meniscus-spotlight.json'])
		);
		this._recentFile = Gio.File.new_for_path(
			GLib.build_filenamev([GLib.get_user_data_dir(), 'recently-used.xbel'])
		);

		this._loadFrecency();
		this._setupClipboardWatcher();
	}

	/** Captures the currently focused window right before Spotlight grabs modal focus. */
	captureFocusedWindow() {
		const win = global.display.focus_window;

		this.lastFocusedWindow = isRealWindow(win) ? win : null;
	}

	/** Ensures lazy caches (recent files) are populated when Spotlight opens. */
	prepareOpen() {
		if (!this._recentLoaded) {
			this._recentLoaded = true;
			this._loadRecent();
			this._watchRecent();
		}
	}

	syncSettings(key) {
		if (key === 'spotlight-clipboard') {
			this._setupClipboardWatcher();
		} else if (key === 'spotlight-clipboard-max') {
			this.clipboard.setMaxItems(this._settings.get_int('spotlight-clipboard-max'));
		}
	}

	cancelAsync() {
		this._fileSearchCancel?.cancel();
		this._fileSearchCancel = null;
	}

	recordUse(id) {
		if (!id) {
			return;
		}

		this.frecency.record(id);
		this._scheduleFrecencySave();
	}

	destroy() {
		this.cancelAsync();
		this._cancellable.cancel();

		if (this._frecencySaveId) {
			GLib.source_remove(this._frecencySaveId);
			this._frecencySaveId = 0;
		}

		if (this._recentTimer) {
			GLib.source_remove(this._recentTimer);
			this._recentTimer = 0;
		}

		this._recentMonitor?.cancel();
		this._recentMonitor = null;
		this._teardownClipboardWatcher();
		this.lastFocusedWindow = null;
	}

	// -----------------------------------------------------------------------
	// Clipboard Watcher (event-driven, zero polling)
	// -----------------------------------------------------------------------

	_setupClipboardWatcher() {
		this._teardownClipboardWatcher();

		if (!this._settings.get_boolean('spotlight-clipboard')) {
			return;
		}

		try {
			this._selection = global.display.get_selection();
			this._selection.connectObject('owner-changed', (_sel, type) => {
				if (type === Meta.SelectionType.SELECTION_CLIPBOARD) {
					this._readClipboard();
				}
			}, this);
			this._readClipboard();
		} catch (error) {
			console.debug(`glass-surfaces: spotlight clipboard watcher unavailable: ${error.message}`);
			this._selection = null;
		}
	}

	_teardownClipboardWatcher() {
		try {
			this._selection?.disconnectObject(this);
		} catch {}
		this._selection = null;
	}

	_readClipboard() {
		St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
			if (this._cancellable.is_cancelled() || !text || !text.trim()) {
				return;
			}

			if (this._ignoreNextClipboard) {
				this._ignoreNextClipboard = false;
				this._lastClipboardText = text;
				return;
			}

			if (text === this._lastClipboardText) {
				return;
			}

			this._lastClipboardText = text;
			this.clipboard.add(text);
		});
	}

	_copyViaSpotlight(text) {
		this._ignoreNextClipboard = true;
		this._lastClipboardText = String(text ?? '');
		this.clipboard.add(this._lastClipboardText);
		copyText(this._lastClipboardText, this._onToast);
	}

	// -----------------------------------------------------------------------
	// Frecency persistence
	// -----------------------------------------------------------------------

	async _loadFrecency() {
		try {
			const [contents] = await this._cacheFile.load_contents_async(this._cancellable);

			if (!this._cancellable.is_cancelled()) {
				this.frecency.fromJSON(UTF8_DECODER.decode(contents));
			}
		} catch {
			// No cache file yet.
		}
	}

	_scheduleFrecencySave() {
		if (this._frecencySaveId) {
			GLib.source_remove(this._frecencySaveId);
		}

		this._frecencySaveId = GLib.timeout_add_once(GLib.PRIORITY_LOW, 1500, () => {
			this._frecencySaveId = 0;
			this._saveFrecency();
		});
	}

	async _saveFrecency() {
		try {
			const bytes = UTF8_ENCODER.encode(this.frecency.toJSON());

			await this._cacheFile.replace_contents_async(
				bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, this._cancellable
			);
		} catch {
			// Best-effort cache write.
		}
	}

	// -----------------------------------------------------------------------
	// Recent Files Cache
	// -----------------------------------------------------------------------

	_watchRecent() {
		try {
			this._recentMonitor = this._recentFile.monitor_file(Gio.FileMonitorFlags.NONE, this._cancellable);
			this._recentMonitor.connect('changed', () => {
				if (this._recentTimer) {
					GLib.source_remove(this._recentTimer);
				}

				this._recentTimer = GLib.timeout_add_once(GLib.PRIORITY_LOW, 600, () => {
					this._recentTimer = 0;
					this._loadRecent();
				});
			});
		} catch {
			// Fall back to existing snapshot.
		}
	}

	async _loadRecent() {
		try {
			const [contents, etag] = await this._recentFile.load_contents_async(this._cancellable);

			if (etag === this._recentEtag) {
				return;
			}

			this._recentEtag = etag;
			const bookmarks = new GLib.BookmarkFile();

			bookmarks.load_from_data(contents);
			const latest = bookmarks.get_uris()
				.filter(uri => uri.startsWith('file://'))
				.map(uri => [uri, bookmarks.get_modified_date_time(uri).to_unix()])
				.sort(([, a], [, b]) => b - a)
				.slice(0, MAX_RECENT_FILES);

			const found = await Promise.all(latest.map(async ([uri, modified]) => {
				try {
					const file = Gio.File.new_for_uri(uri);
					const info = await file.query_info_async(
						FILE_ATTRS, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, this._cancellable
					);

					return {
						uri,
						path: file.get_path() ?? '',
						name: info.get_display_name(),
						gicon: info.get_icon(),
						size: info.get_size(),
						modified: modified || info.get_attribute_uint64('time::modified'),
						isDir: info.get_file_type() === Gio.FileType.DIRECTORY,
					};
				} catch {
					return null;
				}
			}));

			if (!this._cancellable.is_cancelled()) {
				this._recentFiles = found.filter(Boolean);
			}
		} catch {
			// Missing recently-used.xbel or cancelled.
		}
	}

	// -----------------------------------------------------------------------
	// Query Dispatch
	// -----------------------------------------------------------------------

	/** Returns synchronous results immediately for instant typing response. */
	querySync(parsed) {
		const { mode, text, bang } = parsed;
		const items = [];

		if (mode === 'home') {
			return this._homeItems();
		}

		if (mode === 'calc') {
			if (!this._settings.get_boolean('spotlight-calc')) {
				return [this._makeDisabledItem('calc', 'Calculator & Converters', 'accessories-calculator-symbolic')];
			}

			const calc = evaluateMath(text, true);
			const unit = evaluateUnitConversion(text);
			const color = evaluateColor(text);
			const dt = evaluateDateTime(text);

			if (calc) {
				items.push(this._makeCalcItem(calc, 1400));
			}

			if (unit) {
				items.push(this._makeUnitItem(unit, 1390));
			}

			if (color) {
				items.push(this._makeColorItem(color, 1380));
			}

			if (dt) {
				items.push(this._makeDateTimeItem(dt, 1370));
			}

			return items;
		}

		if (mode === 'commands') {
			if (!this._settings.get_boolean('spotlight-commands')) {
				return [this._makeDisabledItem('commands', 'System & Tiling Commands', 'preferences-system-symbolic')];
			}

			return this._commandItems(text, true);
		}

		if (mode === 'windows') {
			if (!this._settings.get_boolean('spotlight-windows')) {
				return [this._makeDisabledItem('windows', 'Open Windows', 'focus-windows-symbolic')];
			}

			return this._windowItems(text, true);
		}

		if (mode === 'clipboard') {
			return this._clipboardItems(text);
		}

		if (mode === 'emoji') {
			if (!this._settings.get_boolean('spotlight-emoji')) {
				return [this._makeDisabledItem('emoji', 'Emoji & Symbols', 'face-smile-symbolic')];
			}

			return this._emojiItems(text);
		}

		if (mode === 'snippets') {
			return this._snippetItems(text);
		}

		if (mode === 'shell') {
			if (!this._settings.get_boolean('spotlight-shell')) {
				return [this._makeDisabledItem('shell', 'Shell Command Runner', 'utilities-terminal-symbolic')];
			}

			return this._shellItems(text);
		}

		if (mode === 'web') {
			if (!this._settings.get_boolean('spotlight-web')) {
				return [this._makeDisabledItem('web', 'Web Search', 'web-browser-symbolic')];
			}

			return this._webItems(text, bang, true);
		}

		if (mode === 'files') {
			if (!this._settings.get_boolean('spotlight-files')) {
				return [this._makeDisabledItem('files', 'Local & Recent Files', 'system-file-manager-symbolic')];
			}

			return this._recentFileItems(text, true);
		}

		if (mode === 'path') {
			if (!this._settings.get_boolean('spotlight-files')) {
				return [this._makeDisabledItem('path', 'Local & Recent Files', 'system-file-manager-symbolic')];
			}

			// Handled asynchronously in queryAsync().
			return [];
		}

		// Unified 'all' mode: combine high-value inline tools, apps, windows, commands, recent files, snippets & web.
		if (this._settings.get_boolean('spotlight-calc')) {
			const calc = evaluateMath(text, false);

			if (calc) {
				items.push(this._makeCalcItem(calc, 1200));
			}

			const unit = evaluateUnitConversion(text);

			if (unit) {
				items.push(this._makeUnitItem(unit, 1190));
			}

			const color = evaluateColor(text);

			if (color) {
				items.push(this._makeColorItem(color, 1180));
			}

			const dt = evaluateDateTime(text);

			if (dt) {
				items.push(this._makeDateTimeItem(dt, 1160));
			}
		}

		const directUrl = detectDirectUrl(text);

		if (directUrl && this._settings.get_boolean('spotlight-web')) {
			items.push(this._makeUrlItem(directUrl, 960));
		}

		if (this._settings.get_boolean('spotlight-apps')) {
			items.push(...this._appItems(text));
		}

		if (this._settings.get_boolean('spotlight-windows')) {
			items.push(...this._windowItems(text, false));
		}

		if (this._settings.get_boolean('spotlight-commands')) {
			items.push(...this._commandItems(text, false));
		}

		if (this._settings.get_boolean('spotlight-files')) {
			items.push(...this._recentFileItems(text, false));
		}

		items.push(...this._snippetItems(text));

		if (text.length >= 2 && this._settings.get_boolean('spotlight-web')) {
			items.push(...this._webItems(text, null, false));
		}

		return items;
	}

	/** Performs cancellable async file/path lookup and invokes onResults(items). */
	async queryAsync(parsed, onResults) {
		this.cancelAsync();

		const { mode, text } = parsed;

		if (!this._settings.get_boolean('spotlight-files')) {
			return;
		}

		if (mode !== 'path' && mode !== 'files' && !(mode === 'all' && text.length >= 2)) {
			return;
		}

		const cancellable = new Gio.Cancellable();

		this._fileSearchCancel = cancellable;

		try {
			if (mode === 'path') {
				const items = await this._browsePath(text, cancellable);

				if (!cancellable.is_cancelled()) {
					onResults(items);
				}

				return;
			}

			const items = await this._searchFiles(text, cancellable);

			if (!cancellable.is_cancelled() && items.length > 0) {
				onResults(items);
			}
		} catch {
			// Cancelled or unreadable directory.
		} finally {
			if (this._fileSearchCancel === cancellable) {
				this._fileSearchCancel = null;
			}
		}
	}

	// -----------------------------------------------------------------------
	// Item Builders
	// -----------------------------------------------------------------------

	_homeItems() {
		const apps = this._settings.get_boolean('spotlight-apps')
			? this._appItems('')
				.sort((a, b) => this.frecency.bonus(b.id) - this.frecency.bonus(a.id))
				.slice(0, 5)
			: [];
		const hints = [];

		if (this._settings.get_boolean('spotlight-commands')) {
			hints.push(this._makeHintItem('hint-cmd', '>', 'Commands', 'System, power, window tiling & Meniscus controls', 'preferences-system-symbolic', '> '));
		}

		if (this._settings.get_boolean('spotlight-clipboard')) {
			hints.push(this._makeHintItem('hint-cb', 'cb', 'Clipboard History', 'Browse & paste copied text snippets', 'edit-paste-symbolic', 'cb '));
		}

		if (this._settings.get_boolean('spotlight-windows')) {
			hints.push(this._makeHintItem('hint-win', 'w', 'Open Windows', 'Jump to or manage active windows', 'focus-windows-symbolic', 'w '));
		}

		if (this._settings.get_boolean('spotlight-files')) {
			hints.push(this._makeHintItem('hint-files', 'f', 'Search Files', 'Find files & folders in your home directories', 'system-file-manager-symbolic', 'f '));
		}

		if (this._settings.get_boolean('spotlight-emoji')) {
			hints.push(this._makeHintItem('hint-emoji', ':', 'Emoji & Symbols', 'Quick insert emojis and developer symbols', 'face-smile-symbolic', ':'));
		}

		if (this._settings.get_boolean('spotlight-shell')) {
			hints.push(this._makeHintItem('hint-shell', '$', 'Run Shell Command', 'Execute commands in terminal or background', 'utilities-terminal-symbolic', '$ '));
		}

		return [...apps, ...hints];
	}

	_makeDisabledItem(idSuffix, label, iconName) {
		return {
			id: `disabled:${idSuffix}`,
			section: 'Commands',
			score: 100,
			title: `${label} is disabled`,
			subtitle: 'Turn it back on in Glass Surfaces → Spotlight preferences',
			badge: 'Off',
			iconName,
			preview: {
				kind: 'info',
				title: `${label} Disabled`,
				category: 'Provider Off',
				iconName,
				body: `Enable ${label} in the Spotlight tab of Glass Surfaces preferences to use this mode.`,
				meta: [],
			},
			actions: [
				{
					id: 'open-prefs',
					label: 'Open Spotlight Preferences',
					iconName: 'preferences-system-symbolic',
					run: () => this._hooks?.openPrefs?.(),
				},
			],
		};
	}

	_makeHintItem(id, prefix, title, subtitle, iconName, fillQuery) {
		return {
			id,
			section: 'Commands',
			score: 50,
			title,
			subtitle,
			badge: prefix,
			iconName,
			keepOpen: true,
			fillQuery,
			preview: {
				kind: 'info',
				title,
				category: 'Quick Mode',
				iconName,
				body: `${subtitle}\nType "${prefix}" in Spotlight to activate this mode directly.`,
				meta: [['Prefix', prefix]],
			},
			actions: [
				{ id: 'enter-mode', label: `Open ${title}`, iconName, run: () => ({ fillQuery }) },
			],
		};
	}

	_makeCalcItem(calc, score) {
		const meta = [['Expression', calc.expression]];

		if (calc.details) {
			meta.push(['DEC', calc.details.dec]);
			meta.push(['HEX', calc.details.hex]);
			meta.push(['BIN', calc.details.bin]);
			meta.push(['OCT', calc.details.oct]);
		}

		const actions = [
			{ id: 'copy', label: 'Copy Result', iconName: 'edit-copy-symbolic', run: () => copyText(calc.formatted, this._onToast) },
		];

		if (calc.details) {
			actions.push(
				{ id: 'copy-hex', label: `Copy Hex (${calc.details.hex})`, iconName: 'edit-copy-symbolic', run: () => copyText(calc.details.hex, this._onToast) },
				{ id: 'copy-bin', label: `Copy Binary (${calc.details.bin})`, iconName: 'edit-copy-symbolic', run: () => copyText(calc.details.bin, this._onToast) },
			);
		}

		return {
			id: `calc:${calc.expression}`,
			section: 'Calculator',
			score,
			title: calc.formatted,
			subtitle: calc.expression,
			badge: 'Calc',
			iconName: 'accessories-calculator-symbolic',
			preview: {
				kind: 'hero',
				heroText: calc.formatted,
				title: calc.expression,
				category: 'Calculator',
				meta,
			},
			actions,
		};
	}

	_makeUnitItem(unit, score) {
		return {
			id: `unit:${unit.expression}`,
			section: 'Converter',
			score,
			title: unit.formatted,
			subtitle: `${unit.expression} · ${unit.category}`,
			badge: unit.category,
			iconName: 'accessories-calculator-symbolic',
			preview: {
				kind: 'hero',
				heroText: unit.formatted,
				title: unit.expression,
				category: `${unit.category} Conversion`,
				meta: [
					['From', unit.fromLabel],
					['To', unit.toLabel],
					['Value', unit.formatted],
				],
			},
			actions: [
				{ id: 'copy', label: 'Copy Result', iconName: 'edit-copy-symbolic', run: () => copyText(unit.formatted, this._onToast) },
				{ id: 'copy-num', label: 'Copy Number Only', iconName: 'edit-copy-symbolic', run: () => copyText(String(unit.value), this._onToast) },
			],
		};
	}

	_makeColorItem(color, score) {
		return {
			id: `color:${color.hex}`,
			section: 'Color',
			score,
			title: color.hex,
			subtitle: `${color.rgb} · ${color.hsl}`,
			badge: 'Color',
			swatchColor: color.cssColor,
			preview: {
				kind: 'color',
				swatchColor: color.cssColor,
				title: color.hex,
				category: 'Color Converter',
				meta: [
					['HEX', color.hex],
					['RGB', color.rgb],
					['HSL', color.hsl],
				],
			},
			actions: [
				{ id: 'copy-hex', label: `Copy HEX (${color.hex})`, iconName: 'edit-copy-symbolic', run: () => copyText(color.hex, this._onToast) },
				{ id: 'copy-rgb', label: `Copy RGB (${color.rgb})`, iconName: 'edit-copy-symbolic', run: () => copyText(color.rgb, this._onToast) },
				{ id: 'copy-hsl', label: `Copy HSL (${color.hsl})`, iconName: 'edit-copy-symbolic', run: () => copyText(color.hsl, this._onToast) },
			],
		};
	}

	_makeDateTimeItem(dt, score) {
		return {
			id: `dt:${dt.copyValue}`,
			section: 'Date & Time',
			score,
			title: dt.title,
			subtitle: dt.subtitle,
			badge: 'Time',
			iconName: 'preferences-system-time-symbolic',
			preview: {
				kind: 'hero',
				heroText: dt.title,
				title: dt.subtitle,
				category: 'Date & Time',
				meta: Object.entries(dt.details ?? {}),
			},
			actions: [
				{ id: 'copy', label: 'Copy Value', iconName: 'edit-copy-symbolic', run: () => copyText(dt.copyValue, this._onToast) },
				...Object.entries(dt.details ?? {}).map(([label, val]) => ({
					id: `copy-${label}`,
					label: `Copy ${label}`,
					iconName: 'edit-copy-symbolic',
					run: () => copyText(val, this._onToast),
				})),
			],
		};
	}

	_appItems(query) {
		const appSys = Shell.AppSystem.get_default();
		const installed = appSys.get_installed();
		const items = [];

		for (const appInfo of installed) {
			if (!appInfo?.should_show?.()) {
				continue;
			}

			let id;

			try {
				id = appInfo.get_id();
			} catch {
				// Skip desktop entries with invalid encodings.
				continue;
			}

			if (!id) {
				continue;
			}

			const app = appSys.lookup_app(id);
			const name = app?.get_name?.() ?? appInfo.get_name();

			if (!name) {
				continue;
			}

			const description = app?.get_description?.() ?? appInfo.get_description?.() ?? '';
			const keywords = appInfo.get_keywords?.() ?? [];
			const exec = appInfo.get_executable?.() ?? '';
			const gicon = app?.get_icon?.() ?? appInfo.get_icon?.() ?? null;
			const running = Boolean(app && app.state === Shell.AppState.RUNNING);
			const winCount = running ? app.get_n_windows() : 0;

			let score = 0;

			if (query) {
				score = scoreEntry(query, {
					title: name,
					subtitle: description,
					id,
					keywords: [...keywords, exec],
				});

				if (score <= 0) {
					continue;
				}
			} else {
				score = running ? 200 : 120;
			}

			score += this.frecency.bonus(`app:${id}`);

			const actions = [
				{
					id: 'open',
					label: running ? 'Switch to App' : 'Open Application',
					iconName: 'application-x-executable-symbolic',
					run: () => {
						Main.overview.hide();

						if (app) {
							app.activate();
						} else {
							appInfo.launch([], global.create_app_launch_context(0, -1));
						}
					},
				},
			];

			if (app?.can_open_new_window?.()) {
				actions.push({
					id: 'new-window',
					label: 'Open New Window',
					iconName: 'window-new-symbolic',
					run: () => {
						Main.overview.hide();
						app.open_new_window(-1);
					},
				});
			}

			actions.push({
				id: 'copy-id',
				label: 'Copy App ID',
				iconName: 'edit-copy-symbolic',
				run: () => copyText(id, this._onToast),
			});

			if (running && app) {
				actions.push({
					id: 'force-quit',
					label: 'Force Quit App',
					iconName: 'process-stop-symbolic',
					run: () => this._onConfirm?.(
						`Force “${name}” to Quit?`,
						'Any unsaved changes in open windows will be lost.',
						'Force Quit',
						() => app.get_windows().forEach(w => w.kill())
					),
				});
			}

			items.push({
				id: `app:${id}`,
				section: 'Applications',
				score,
				title: name,
				subtitle: description || (running ? `${winCount} open window${winCount === 1 ? '' : 's'}` : id),
				badge: running ? 'Running' : 'App',
				running,
				gicon,
				preview: {
					kind: 'info',
					title: name,
					category: running ? `Running · ${winCount} window${winCount === 1 ? '' : 's'}` : 'Application',
					gicon,
					body: description || 'Launch or switch to this application.',
					meta: [
						['App ID', id],
						...(exec ? [['Executable', exec]] : []),
					],
				},
				actions,
			});
		}

		return items;
	}

	_windowItems(query, showAll) {
		const tracker = Shell.WindowTracker.get_default();
		const items = [];

		for (const actor of global.get_window_actors()) {
			const win = actor.meta_window;

			if (!isRealWindow(win)) {
				continue;
			}

			const title = win.get_title() || 'Untitled Window';
			const app = tracker.get_window_app(win);
			const appName = app?.get_name() ?? '';
			const wsIdx = (win.get_workspace()?.index() ?? 0) + 1;
			let score = 0;

			if (query) {
				score = scoreEntry(query, {
					title,
					subtitle: appName,
					keywords: [appName, `workspace ${wsIdx}`],
				});

				if (score <= 0) {
					continue;
				}
			} else if (showAll) {
				score = win === this.lastFocusedWindow ? 300 : 180;
			} else {
				continue;
			}

			const id = `win:${win.get_id()}`;

			score += Math.round(this.frecency.bonus(id) * 0.5) + (showAll ? 0 : -40);

			items.push({
				id,
				section: 'Open Windows',
				score,
				title,
				subtitle: `${appName || 'Window'} · Workspace ${wsIdx}${win.minimized ? ' (Minimized)' : ''}`,
				badge: `WS ${wsIdx}`,
				gicon: app?.get_icon() ?? null,
				iconName: app ? null : 'focus-windows-symbolic',
				preview: {
					kind: 'info',
					title,
					category: `Open Window · Workspace ${wsIdx}`,
					gicon: app?.get_icon() ?? null,
					body: appName ? `Window belonging to ${appName}.` : 'Active desktop window.',
					meta: [
						['App', appName || 'Unknown'],
						['Workspace', `Workspace ${wsIdx}`],
						['State', win.minimized ? 'Minimized' : (win.maximized_horizontally && win.maximized_vertically ? 'Maximized' : 'Normal')],
					],
				},
				actions: [
					{
						id: 'focus',
						label: 'Focus Window',
						iconName: 'focus-windows-symbolic',
						run: () => Main.activateWindow(win),
					},
					{
						id: 'move-current',
						label: 'Move to Current Workspace',
						iconName: 'go-jump-symbolic',
						run: () => {
							const ws = global.workspace_manager.get_active_workspace();

							win.change_workspace(ws);
							Main.activateWindow(win);
						},
					},
					{
						id: 'toggle-min',
						label: win.minimized ? 'Unminimize Window' : 'Minimize Window',
						iconName: 'window-minimize-symbolic',
						run: () => win.minimized ? win.unminimize() : win.minimize(),
					},
					{
						id: 'toggle-max',
						label: (win.maximized_horizontally && win.maximized_vertically) ? 'Restore Window' : 'Maximize Window',
						iconName: 'window-maximize-symbolic',
						run: () => tileWindow(win, 'maximize'),
					},
					{
						id: 'close',
						label: 'Close Window',
						iconName: 'window-close-symbolic',
						run: () => win.delete(global.get_current_time()),
					},
				],
			});
		}

		return items;
	}

	_recentFileItems(query, showAll) {
		const items = [];

		for (const file of this._recentFiles) {
			let score = 0;

			if (query) {
				score = scoreEntry(query, {
					title: file.name,
					subtitle: compactPath(file.path),
				});

				if (score <= 0) {
					continue;
				}
			} else if (showAll) {
				score = 150;
			} else {
				continue;
			}

			items.push(this._makeFileItem(file, score + (showAll ? 0 : -60)));
		}

		return items;
	}

	_makeFileItem(file, score) {
		const shortPath = compactPath(file.path);
		const parentPath = GLib.path_get_dirname(file.path);
		const parentUri = GLib.filename_to_uri(parentPath, null);
		const meta = [['Path', shortPath]];

		if (!file.isDir && file.size > 0) {
			meta.push(['Size', formatBytes(file.size)]);
		}

		if (file.modified > 0) {
			meta.push(['Modified', formatMtime(file.modified)]);
		}

		return {
			id: `file:${file.path}`,
			section: 'Files & Folders',
			score,
			title: file.name,
			subtitle: shortPath,
			badge: file.isDir ? 'Folder' : 'File',
			gicon: file.gicon,
			isDir: file.isDir,
			path: file.path,
			preview: {
				kind: 'info',
				title: file.name,
				category: file.isDir ? 'Folder' : 'File',
				gicon: file.gicon,
				body: shortPath,
				meta,
			},
			actions: [
				{
					id: 'open',
					label: file.isDir ? 'Open Folder' : 'Open File',
					iconName: file.isDir ? 'folder-open-symbolic' : 'document-open-symbolic',
					run: () => launchUri(file.uri, file.name),
				},
				{
					id: 'open-parent',
					label: 'Open Containing Folder',
					iconName: 'folder-open-symbolic',
					run: () => parentUri && launchUri(parentUri, 'Folder'),
				},
				{
					id: 'copy-path',
					label: 'Copy Full Path',
					iconName: 'edit-copy-symbolic',
					run: () => copyText(file.path, this._onToast),
				},
				{
					id: 'terminal',
					label: 'Open Folder in Terminal',
					iconName: 'utilities-terminal-symbolic',
					run: () => launchTerminalCommand(`cd ${GLib.shell_quote(file.isDir ? file.path : parentPath)}`),
				},
			],
		};
	}

	async _browsePath(rawPath, cancellable) {
		const expanded = expandHome(rawPath);
		const endsWithSlash = expanded.endsWith('/');
		const dirPath = endsWithSlash ? expanded : GLib.path_get_dirname(expanded);
		const prefix = endsWithSlash ? '' : GLib.path_get_basename(expanded).toLowerCase();
		const dirFile = Gio.File.new_for_path(dirPath);
		const enumerator = await dirFile.enumerate_children_async(
			FILE_ATTRS, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable
		);
		const entries = [];

		try {
			while (entries.length < MAX_PATH_ENTRIES && !cancellable.is_cancelled()) {
				const infos = await enumerator.next_files_async(25, GLib.PRIORITY_DEFAULT, cancellable);

				if (!infos || infos.length === 0) {
					break;
				}

				for (const info of infos) {
					const name = info.get_name();

					if (name.startsWith('.') && !prefix.startsWith('.')) {
						continue;
					}

					if (prefix && !name.toLowerCase().includes(prefix)) {
						continue;
					}

					const fullPath = GLib.build_filenamev([dirPath, name]);
					const isDir = info.get_file_type() === Gio.FileType.DIRECTORY;

					entries.push({
						uri: GLib.filename_to_uri(fullPath, null),
						path: fullPath,
						name: info.get_display_name(),
						gicon: info.get_icon(),
						size: info.get_size(),
						modified: info.get_attribute_uint64('time::modified'),
						isDir,
					});
				}
			}
		} finally {
			enumerator.close(null);
		}

		entries.sort((a, b) => (Number(b.isDir) - Number(a.isDir)) || a.name.localeCompare(b.name));
		return entries.slice(0, MAX_PATH_ENTRIES).map((file, idx) =>
			this._makeFileItem(file, 900 - idx)
		);
	}

	async _searchFiles(query, cancellable) {
		const q = query.trim().toLowerCase();

		if (q.length < 2) {
			return [];
		}

		const home = GLib.get_home_dir();
		const roots = [
			[home, 1],
			[GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP), 2],
			[GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOCUMENTS), 3],
			[GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD), 3],
			[GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES), 2],
			[GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_MUSIC), 2],
			[GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_VIDEOS), 2],
		].filter(([dir]) => dir && GLib.file_test(dir, GLib.FileTest.IS_DIR));

		const seenDirs = new Set();
		const queue = [];

		for (const [dir, depth] of roots) {
			if (!seenDirs.has(dir)) {
				seenDirs.add(dir);
				queue.push([dir, depth]);
			}
		}

		const matches = [];

		while (queue.length > 0 && matches.length < MAX_SEARCH_FILES && !cancellable.is_cancelled()) {
			const [dirPath, depthLeft] = queue.shift();
			let enumerator = null;

			try {
				enumerator = await Gio.File.new_for_path(dirPath).enumerate_children_async(
					FILE_ATTRS, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancellable
				);

				while (matches.length < MAX_SEARCH_FILES && !cancellable.is_cancelled()) {
					const infos = await enumerator.next_files_async(30, GLib.PRIORITY_LOW, cancellable);

					if (!infos || infos.length === 0) {
						break;
					}

					for (const info of infos) {
						const name = info.get_name();

						if (name.startsWith('.')) {
							continue;
						}

						const isDir = info.get_file_type() === Gio.FileType.DIRECTORY;
						const fullPath = GLib.build_filenamev([dirPath, name]);

						if (isDir && depthLeft > 1 && !SKIP_DIRS.has(name) && !seenDirs.has(fullPath)) {
							seenDirs.add(fullPath);
							queue.push([fullPath, depthLeft - 1]);
						}

						const score = scoreEntry(q, { title: name });

						if (score > 0) {
							matches.push(this._makeFileItem({
								uri: GLib.filename_to_uri(fullPath, null),
								path: fullPath,
								name: info.get_display_name(),
								gicon: info.get_icon(),
								size: info.get_size(),
								modified: info.get_attribute_uint64('time::modified'),
								isDir,
							}, Math.round(score * 0.72)));
						}
					}
				}
			} catch {
				// Skip unreadable folder.
			} finally {
				enumerator?.close(null);
			}
		}

		return matches;
	}

	_clipboardItems(query) {
		if (!this._settings.get_boolean('spotlight-clipboard')) {
			return [{
				id: 'cb-disabled',
				section: 'Clipboard',
				score: 100,
				title: 'Clipboard History is Off',
				subtitle: 'Enable it in Glass Surfaces → Spotlight preferences',
				badge: 'Off',
				iconName: 'edit-paste-symbolic',
				preview: {
					kind: 'info',
					title: 'Clipboard History Disabled',
					category: 'Clipboard',
					iconName: 'edit-paste-symbolic',
					body: 'Turn on Clipboard History in Spotlight settings to keep a searchable history ring buffer.',
					meta: [],
				},
				actions: [
					{
						id: 'open-prefs',
						label: 'Open Preferences',
						iconName: 'preferences-system-symbolic',
						run: () => this._hooks?.openPrefs?.(),
					},
				],
			}];
		}

		return this.clipboard.search(query).map(entry => {
			const stats = previewStats(entry.text);

			return {
				id: entry.id,
				section: 'Clipboard',
				score: entry.score,
				title: stats.summary || '(empty)',
				subtitle: `${entry.pinned ? 'Pinned · ' : ''}${stats.chars} chars · ${stats.lines} line${stats.lines === 1 ? '' : 's'}`,
				badge: entry.pinned ? 'Pinned' : 'Clip',
				iconName: entry.pinned ? 'view-pin-symbolic' : 'edit-paste-symbolic',
				preview: {
					kind: 'text',
					title: entry.pinned ? 'Pinned Clipboard Entry' : 'Clipboard Entry',
					category: 'Clipboard',
					body: entry.text.slice(0, 1200),
					meta: [
						['Characters', String(stats.chars)],
						['Lines', String(stats.lines)],
						['Copied', new Date(entry.timestamp).toLocaleTimeString()],
					],
				},
				actions: [
					{
						id: 'copy',
						label: 'Copy to Clipboard',
						iconName: 'edit-copy-symbolic',
						run: () => this._copyViaSpotlight(entry.text),
					},
					{
						id: 'pin',
						label: entry.pinned ? 'Unpin Entry' : 'Pin Entry',
						iconName: 'view-pin-symbolic',
						keepOpen: true,
						run: () => {
							this.clipboard.togglePin(entry.id);
							this._onToast?.(entry.pinned ? 'Unpinned entry' : 'Pinned entry');
							this._onInvalidate?.();
						},
					},
					{
						id: 'delete',
						label: 'Delete Entry',
						iconName: 'user-trash-symbolic',
						keepOpen: true,
						run: () => {
							this.clipboard.remove(entry.id);
							this._onInvalidate?.();
						},
					},
					{
						id: 'clear',
						label: 'Clear Unpinned History',
						iconName: 'edit-clear-all-symbolic',
						keepOpen: true,
						run: () => {
							this.clipboard.clearUnpinned();
							this._onToast?.('Cleared unpinned history');
							this._onInvalidate?.();
						},
					},
				],
			};
		});
	}

	_emojiItems(query) {
		return searchEmojis(query, 20).map(entry => ({
			id: `emoji:${entry.char}`,
			section: 'Emoji',
			score: entry.score + 200,
			title: entry.name,
			subtitle: entry.keywords,
			badge: entry.char,
			emoji: entry.char,
			preview: {
				kind: 'hero',
				heroText: entry.char,
				title: entry.name,
				category: 'Emoji & Symbol',
				meta: [
					['Character', entry.char],
					['Keywords', entry.keywords],
				],
			},
			actions: [
				{
					id: 'copy',
					label: `Copy ${entry.char}`,
					iconName: 'edit-copy-symbolic',
					run: () => copyText(entry.char, this._onToast),
				},
			],
		}));
	}

	_snippetItems(query) {
		const snippets = parseSnippets(this._settings.get_strv('spotlight-snippets'));
		const items = [];

		for (const snippet of snippets) {
			let score = 0;

			if (query) {
				score = scoreEntry(query, { title: snippet.name, subtitle: snippet.content });

				if (score <= 0) {
					continue;
				}
			} else {
				score = 180;
			}

			const expanded = expandSnippet(snippet.content, { clipboard: this._lastClipboardText });

			items.push({
				id: `snippet:${snippet.name}`,
				section: 'Snippets',
				score: score + 40,
				title: snippet.name,
				subtitle: expanded.replace(/\s+/g, ' ').slice(0, 80),
				badge: 'Snippet',
				iconName: 'accessories-text-editor-symbolic',
				preview: {
					kind: 'text',
					title: snippet.name,
					category: 'Snippet Expansion',
					body: expanded,
					meta: [
						['Template', snippet.content],
						['Length', `${expanded.length} chars`],
					],
				},
				actions: [
					{
						id: 'copy',
						label: 'Copy Expanded Snippet',
						iconName: 'edit-copy-symbolic',
						run: () => copyText(expanded, this._onToast),
					},
					{
						id: 'copy-raw',
						label: 'Copy Raw Template',
						iconName: 'edit-copy-symbolic',
						run: () => copyText(snippet.content, this._onToast),
					},
				],
			});
		}

		return items;
	}

	_shellItems(command) {
		const cmd = command.trim();

		if (!cmd) {
			return [{
				id: 'shell:empty',
				section: 'Shell',
				score: 500,
				title: 'Type a shell command…',
				subtitle: 'Press Enter to run in terminal, Ctrl+Enter for background',
				badge: 'Shell',
				iconName: 'utilities-terminal-symbolic',
				preview: {
					kind: 'info',
					title: 'Shell Runner',
					category: 'Shell',
					iconName: 'utilities-terminal-symbolic',
					body: 'Run quick shell commands directly from Spotlight.\nEnter opens your default terminal; Ctrl+Enter runs silently in the background.',
					meta: [['Example', '$ htop']],
				},
				actions: [],
			}];
		}

		return [{
			id: `shell:${cmd}`,
			section: 'Shell',
			score: 1200,
			title: cmd,
			subtitle: 'Run in terminal (Enter) · Run in background (Ctrl+Enter)',
			badge: 'Shell',
			iconName: 'utilities-terminal-symbolic',
			preview: {
				kind: 'text',
				title: 'Shell Command',
				category: 'Shell',
				body: `$ ${cmd}`,
				meta: [
					['Primary', 'Run in Terminal'],
					['Secondary', 'Run in Background'],
				],
			},
			actions: [
				{
					id: 'terminal',
					label: 'Run in Terminal',
					iconName: 'utilities-terminal-symbolic',
					run: () => launchTerminalCommand(cmd),
				},
				{
					id: 'bg',
					label: 'Run in Background',
					iconName: 'media-playback-start-symbolic',
					run: () => {
						try {
							Gio.Subprocess.new(['sh', '-c', cmd], Gio.SubprocessFlags.NONE);
							this._onToast?.(`Started: ${cmd}`);
						} catch (error) {
							Main.notifyError('Spotlight Shell', error.message);
						}
					},
				},
				{
					id: 'copy',
					label: 'Copy Command',
					iconName: 'edit-copy-symbolic',
					run: () => copyText(cmd, this._onToast),
				},
			],
		}];
	}

	_makeUrlItem(url, score) {
		return {
			id: `url:${url}`,
			section: 'Web',
			score,
			title: url,
			subtitle: 'Open link in default browser',
			badge: 'URL',
			iconName: 'web-browser-symbolic',
			preview: {
				kind: 'info',
				title: url,
				category: 'Direct Link',
				iconName: 'web-browser-symbolic',
				body: 'Open this URL in your default web browser or copy it to the clipboard.',
				meta: [['URL', url]],
			},
			actions: [
				{ id: 'open', label: 'Open URL', iconName: 'web-browser-symbolic', run: () => launchUri(url, 'Browser') },
				{ id: 'copy', label: 'Copy URL', iconName: 'edit-copy-symbolic', run: () => copyText(url, this._onToast) },
			],
		};
	}

	_webItems(query, bang, explicitMode) {
		if (!query && !bang) {
			return [];
		}

		const defaultEngine = this._settings.get_string('spotlight-search-engine');
		const target = buildWebSearch(query, defaultEngine, bang);
		const title = query ? `Search ${target.name} for “${query}”` : `Open ${target.name}`;

		return [{
			id: `web:${target.engine}:${query}`,
			section: 'Web',
			score: explicitMode ? 1100 : 120,
			title,
			subtitle: target.url,
			badge: bang ? `!${bang}` : target.name,
			iconName: 'web-browser-symbolic',
			preview: {
				kind: 'info',
				title,
				category: `Web Search · ${target.name}`,
				iconName: 'web-browser-symbolic',
				body: target.url,
				meta: [
					['Engine', target.name],
					['Bangs', '!g !gh !yt !w !mdn !npm !so !ddg !tr !maps'],
				],
			},
			actions: [
				{ id: 'open', label: `Search on ${target.name}`, iconName: 'web-browser-symbolic', run: () => launchUri(target.url, target.name) },
				{ id: 'copy-url', label: 'Copy Search URL', iconName: 'edit-copy-symbolic', run: () => copyText(target.url, this._onToast) },
			],
		}];
	}

	_commandItems(query, showAll) {
		const systemActions = SystemActions.getDefault();

		systemActions.forceUpdate();
		const targetWin = this.lastFocusedWindow;
		const mixerControl = getMixerControl();
		const dark = this._interfaceSettings.get_string('color-scheme') === 'prefer-dark';
		const nightLight = this._colorSettings.get_boolean('night-light-enabled');
		const showBanners = this._notifSettings.get_boolean('show-banners');

		const defs = [
			// Power & Session
			{
				id: 'cmd:lock', title: 'Lock Screen', subtitle: 'Lock the current session',
				keywords: ['lock', 'sleep', 'screen', 'power'], icon: 'system-lock-screen-symbolic',
				run: () => systemActions.activateAction('lock-screen'),
			},
			{
				id: 'cmd:suspend', title: 'Suspend', subtitle: 'Put computer to sleep',
				keywords: ['sleep', 'suspend', 'hibernate', 'power'], icon: 'media-playback-pause-symbolic',
				run: () => systemActions.activateAction('suspend'),
			},
			{
				id: 'cmd:logout', title: 'Log Out', subtitle: 'End your session',
				keywords: ['logout', 'sign out', 'exit', 'power'], icon: 'system-log-out-symbolic',
				run: () => systemActions.activateAction('logout'),
			},
			{
				id: 'cmd:restart', title: 'Restart', subtitle: 'Reboot the computer',
				keywords: ['reboot', 'restart', 'power'], icon: 'system-reboot-symbolic',
				run: () => systemActions.activateAction('restart'),
			},
			{
				id: 'cmd:poweroff', title: 'Power Off', subtitle: 'Shut down the computer',
				keywords: ['shutdown', 'power off', 'turn off'], icon: 'system-shutdown-symbolic',
				run: () => systemActions.activateAction('power-off'),
			},
			// Desktop & System
			{
				id: 'cmd:theme', title: dark ? 'Switch to Light Mode' : 'Switch to Dark Mode',
				subtitle: 'Toggle GNOME color scheme',
				keywords: ['dark', 'light', 'theme', 'appearance', 'mode'], icon: 'weather-clear-night-symbolic',
				run: () => this._interfaceSettings.set_string('color-scheme', dark ? 'default' : 'prefer-dark'),
			},
			{
				id: 'cmd:nightlight', title: nightLight ? 'Turn Off Night Light' : 'Turn On Night Light',
				subtitle: 'Toggle warm display color temperature',
				keywords: ['night', 'warm', 'blue light', 'display'], icon: 'night-light-symbolic',
				run: () => this._colorSettings.set_boolean('night-light-enabled', !nightLight),
			},
			{
				id: 'cmd:dnd', title: showBanners ? 'Enable Do Not Disturb' : 'Disable Do Not Disturb',
				subtitle: 'Toggle notification banners',
				keywords: ['dnd', 'mute notifications', 'focus', 'silent', 'banners'], icon: 'notifications-disabled-symbolic',
				run: () => this._notifSettings.set_boolean('show-banners', !showBanners),
			},
			{
				id: 'cmd:mute-audio', title: 'Toggle Audio Mute', subtitle: 'Mute or unmute default output',
				keywords: ['sound', 'volume', 'mute', 'speaker', 'audio'], icon: 'audio-volume-muted-symbolic',
				run: () => {
					const sink = mixerControl?.get_default_sink();

					if (sink) {
						sink.change_is_muted(!sink.is_muted);
						this._onToast?.(sink.is_muted ? 'Audio muted' : 'Audio unmuted');
					}
				},
			},
			{
				id: 'cmd:mute-mic', title: 'Toggle Microphone Mute', subtitle: 'Mute or unmute default input',
				keywords: ['mic', 'microphone', 'mute', 'input'], icon: 'microphone-sensitivity-muted-symbolic',
				run: () => {
					const source = mixerControl?.get_default_source();

					if (source) {
						source.change_is_muted(!source.is_muted);
						this._onToast?.(source.is_muted ? 'Mic muted' : 'Mic unmuted');
					}
				},
			},
			{
				id: 'cmd:screenshot', title: 'Take Screenshot', subtitle: 'Open GNOME Screenshot overlay',
				keywords: ['capture', 'screen', 'snip', 'record', 'photo'], icon: 'camera-photo-symbolic',
				run: () => Main.screenshotUI.open(),
			},
			{
				id: 'cmd:terminal', title: 'Open Terminal', subtitle: 'Launch default terminal emulator',
				keywords: ['console', 'shell', 'bash', 'cli', 'ptyxis'], icon: 'utilities-terminal-symbolic',
				run: () => launchTerminalCommand(''),
			},
			{
				id: 'cmd:settings', title: 'System Settings', subtitle: 'Open GNOME Settings',
				keywords: ['preferences', 'control center', 'config'], icon: 'preferences-system-symbolic',
				run: () => Shell.AppSystem.get_default().lookup_app('org.gnome.Settings.desktop')?.activate(),
			},
			{
				id: 'cmd:trash', title: 'Empty Trash', subtitle: 'Permanently delete items in Trash',
				keywords: ['bin', 'delete', 'clean', 'empty'], icon: 'user-trash-symbolic',
				run: () => this._onConfirm?.(
					'Empty Trash?',
					'All files in Trash will be permanently deleted.',
					'Empty Trash',
					() => this._emptyTrash()
				),
			},
			// Meniscus Controls
			{
				id: 'cmd:prefs', title: 'Meniscus Preferences', subtitle: 'Configure Glass Surfaces & Spotlight',
				keywords: ['meniscus', 'glass', 'spotlight', 'extension', 'settings'], icon: 'preferences-desktop-appearance-symbolic',
				run: () => this._hooks?.openPrefs?.(),
			},
			{
				id: 'cmd:pomodoro', title: 'Start 25m Pomodoro Timer', subtitle: 'Launch live countdown in Dynamic Island',
				keywords: ['timer', 'focus', 'pomodoro', 'countdown', 'island'], icon: 'alarm-symbolic',
				run: () => {
					this._hooks?.startIslandTimer?.(1500, 'Focus');
					this._onToast?.('Started 25m Focus timer');
				},
			},
			{
				id: 'cmd:timer5', title: 'Start 5m Timer', subtitle: 'Launch 5 minute countdown in Dynamic Island',
				keywords: ['timer', 'break', 'countdown', 'island'], icon: 'alarm-symbolic',
				run: () => {
					this._hooks?.startIslandTimer?.(300, 'Break');
					this._onToast?.('Started 5m Break timer');
				},
			},
			{
				id: 'cmd:timer-stop', title: 'Stop Active Timer', subtitle: 'Clear Dynamic Island countdown',
				keywords: ['timer', 'stop', 'cancel', 'island'], icon: 'process-stop-symbolic',
				run: () => {
					this._hooks?.stopIslandTimer?.();
					this._onToast?.('Stopped active timer');
				},
			},
			{
				id: 'cmd:focus-work', title: 'Focus Mode: Work', subtitle: 'Activate Work profile',
				keywords: ['focus', 'work', 'profile', 'meniscus'], icon: 'preferences-system-notifications-symbolic',
				run: () => this._settings.set_string('focus-profile', 'work'),
			},
			{
				id: 'cmd:focus-gaming', title: 'Focus Mode: Gaming', subtitle: 'Activate Gaming profile (frugal glass)',
				keywords: ['focus', 'gaming', 'game', 'profile', 'meniscus'], icon: 'input-gaming-symbolic',
				run: () => this._settings.set_string('focus-profile', 'gaming'),
			},
			{
				id: 'cmd:focus-deep', title: 'Focus Mode: Deep', subtitle: 'Activate Deep Focus profile',
				keywords: ['focus', 'deep', 'dnd', 'profile', 'meniscus'], icon: 'weather-clear-night-symbolic',
				run: () => this._settings.set_string('focus-profile', 'deep'),
			},
			{
				id: 'cmd:focus-off', title: 'Focus Mode: Off', subtitle: 'Disable active Focus profile',
				keywords: ['focus', 'off', 'normal', 'profile', 'meniscus'], icon: 'notifications-symbolic',
				run: () => this._settings.set_string('focus-profile', 'off'),
			},
			{
				id: 'cmd:clear-clip', title: 'Clear Clipboard History', subtitle: 'Remove all unpinned clipboard items',
				keywords: ['clipboard', 'clear', 'history', 'wipe'], icon: 'edit-clear-all-symbolic',
				run: () => {
					this.clipboard.clearUnpinned();
					this._onToast?.('Cleared unpinned clipboard history');
				},
			},
		];

		// Window Management commands (act on lastFocusedWindow)
		if (targetWin) {
			defs.push(
				{
					id: 'cmd:win-left', title: 'Tile Window Left Half', subtitle: targetWin.get_title() || 'Active window',
					keywords: ['tile', 'left', 'half', 'split', 'window'], icon: 'pan-start-symbolic',
					run: () => tileWindow(targetWin, 'left'),
				},
				{
					id: 'cmd:win-right', title: 'Tile Window Right Half', subtitle: targetWin.get_title() || 'Active window',
					keywords: ['tile', 'right', 'half', 'split', 'window'], icon: 'pan-end-symbolic',
					run: () => tileWindow(targetWin, 'right'),
				},
				{
					id: 'cmd:win-top', title: 'Tile Window Top Half', subtitle: targetWin.get_title() || 'Active window',
					keywords: ['tile', 'top', 'half', 'split', 'window'], icon: 'pan-up-symbolic',
					run: () => tileWindow(targetWin, 'top'),
				},
				{
					id: 'cmd:win-bottom', title: 'Tile Window Bottom Half', subtitle: targetWin.get_title() || 'Active window',
					keywords: ['tile', 'bottom', 'half', 'split', 'window'], icon: 'pan-down-symbolic',
					run: () => tileWindow(targetWin, 'bottom'),
				},
				{
					id: 'cmd:win-max', title: 'Maximize / Restore Window', subtitle: targetWin.get_title() || 'Active window',
					keywords: ['maximize', 'restore', 'fullscreen', 'window'], icon: 'window-maximize-symbolic',
					run: () => tileWindow(targetWin, 'maximize'),
				},
				{
					id: 'cmd:win-center', title: 'Center Window', subtitle: targetWin.get_title() || 'Active window',
					keywords: ['center', 'middle', 'resize', 'window'], icon: 'view-restore-symbolic',
					run: () => tileWindow(targetWin, 'center'),
				},
				{
					id: 'cmd:win-ws-next', title: 'Move Window to Next Workspace', subtitle: targetWin.get_title() || 'Active window',
					keywords: ['move', 'workspace', 'next', 'window'], icon: 'go-next-symbolic',
					run: () => moveWindowWorkspace(targetWin, 1),
				},
				{
					id: 'cmd:win-ws-prev', title: 'Move Window to Previous Workspace', subtitle: targetWin.get_title() || 'Active window',
					keywords: ['move', 'workspace', 'previous', 'prev', 'window'], icon: 'go-previous-symbolic',
					run: () => moveWindowWorkspace(targetWin, -1),
				},
			);
		}

		const items = [];

		for (const def of defs) {
			let score = 0;

			if (query) {
				score = scoreEntry(query, {
					title: def.title,
					subtitle: def.subtitle,
					keywords: def.keywords,
				});

				if (score <= 0) {
					continue;
				}
			} else if (showAll) {
				score = 220;
			} else {
				continue;
			}

			score += this.frecency.bonus(def.id) + (showAll ? 60 : -30);

			items.push({
				id: def.id,
				section: 'Commands',
				score,
				title: def.title,
				subtitle: def.subtitle,
				badge: 'Command',
				iconName: def.icon,
				preview: {
					kind: 'info',
					title: def.title,
					category: 'System Command',
					iconName: def.icon,
					body: def.subtitle,
					meta: [['Keywords', def.keywords.join(', ')]],
				},
				actions: [
					{ id: 'run', label: def.title, iconName: def.icon, run: def.run },
				],
			});
		}

		return items;
	}

	_emptyTrash() {
		try {
			const trash = Gio.File.new_for_uri('trash:///');
			const enumerator = trash.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
			let info;

			while ((info = enumerator.next_file(null)) !== null) {
				try {
					trash.get_child(info.get_name()).delete(null);
				} catch {}
			}

			enumerator.close(null);
			this._onToast?.('Trash emptied');
		} catch (error) {
			Main.notifyError('Empty Trash', error.message);
		}
	}
}
