// Spotlight / Raycast-style Liquid Glass command launcher for Meniscus.
// Zero idle GPU cost: UI and GlassPane are built lazily on first open().
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import { motion, motionAllowed } from './motion.js';
import { GlassPane } from './pane.js';
import { MODE_LABELS, formatPrefixInput, parseQuery, rankAndGroup, resolvePrefixes } from './spotlightData.js';
import { SpotlightProviders } from './spotlightProviders.js';

const DBUS_PATH = '/org/gnome/shell/extensions/GlassSurfaces/Spotlight';
const DBUS_IFACE = `<node>
  <interface name="org.gnome.shell.extensions.GlassSurfaces.Spotlight">
    <method name="Toggle"/>
    <method name="Open">
      <arg type="s" direction="in" name="initialQuery"/>
    </method>
    <method name="Close"/>
    <method name="IsOpen">
      <arg type="b" direction="out" name="open"/>
    </method>
  </interface>
</node>`;

const MODE_CYCLE_ORDER = ['commands', 'clipboard', 'windows', 'files', 'emoji', 'snippets', 'shell', 'web'];
const CARD_WIDTHS = {
	compact: 600,
	normal: 720,
	wide: 840,
};
const ASYNC_DEBOUNCE_MS = 140;
const TOAST_MS = 1800;

export class Spotlight {
	constructor(settings, _path, _locked, hooks = null) {
		this._settings = settings;
		this._hooks = hooks;
		this._open = false;
		this._grab = null;
		this._overlay = null;
		this._card = null;
		this._pane = null;
		this._panelButton = null;
		this._panelPosition = null;
		this._shortcutBound = false;
		this._dialog = null;

		this._items = [];
		this._rowActors = [];
		this._selectedIndex = 0;
		this._actionMenuOpen = false;
		this._actionIndex = 0;
		this._actionActors = [];
		this._currentParsed = { mode: 'home', text: '', bang: null };
		this._syncResults = [];
		this._asyncResults = [];

		this._debounceId = 0;
		this._toastId = 0;
		this._closing = false;

		this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
		this._providers = new SpotlightProviders(settings, hooks, {
			onToast: msg => this._showToast(msg),
			onConfirm: (title, desc, label, onYes) => this._confirm(title, desc, label, onYes),
			onInvalidate: () => {
				if (this._open) {
					this._refresh(false);
				}
			},
		});

		this._prefixes = resolvePrefixes(
			settings.get_string('spotlight-prefix-preset'),
			settings.get_strv('spotlight-prefixes')
		);
		this._bindShortcut();
		this._syncPanelButton();
		this._exportDbus();

		const refreshIfOpen = () => {
			if (this._open) {
				this._refresh(false);
			}
		};
		const syncPrefixes = () => {
			this._prefixes = resolvePrefixes(
				settings.get_string('spotlight-prefix-preset'),
				settings.get_strv('spotlight-prefixes')
			);
			refreshIfOpen();
		};

		settings.connectObject(
			'changed::spotlight-shortcut', () => this._bindShortcut(),
			'changed::spotlight-panel-button', () => this._syncPanelButton(),
			'changed::spotlight-panel-position', () => this._syncPanelButton(),
			'changed::spotlight-width', () => {
				if (this._open) {
					this._positionCard();
				}
			},
			'changed::spotlight-dim-backdrop', () => this._applyBackdropDim(),
			'changed::spotlight-clipboard', () => this._providers.syncSettings('spotlight-clipboard'),
			'changed::spotlight-clipboard-max', () => this._providers.syncSettings('spotlight-clipboard-max'),
			'changed::spotlight-preview', () => {
				if (this._open) {
					this._positionCard();
					this._renderPreview();
				}
			},
			'changed::spotlight-apps', refreshIfOpen,
			'changed::spotlight-windows', refreshIfOpen,
			'changed::spotlight-calc', refreshIfOpen,
			'changed::spotlight-commands', refreshIfOpen,
			'changed::spotlight-emoji', refreshIfOpen,
			'changed::spotlight-shell', refreshIfOpen,
			'changed::spotlight-files', refreshIfOpen,
			'changed::spotlight-web', refreshIfOpen,
			'changed::spotlight-search-engine', refreshIfOpen,
			'changed::spotlight-max-results', refreshIfOpen,
			'changed::spotlight-snippets', refreshIfOpen,
			'changed::spotlight-prefix-preset', syncPrefixes,
			'changed::spotlight-prefixes', syncPrefixes,
			this
		);
	}

	_bindShortcut() {
		if (this._shortcutBound) {
			try {
				Main.wm.removeKeybinding('spotlight-shortcut');
			} catch {}
			this._shortcutBound = false;
		}

		const shortcuts = this._settings.get_strv('spotlight-shortcut').filter(s => typeof s === 'string' && s.trim());

		if (shortcuts.length === 0) {
			return;
		}

		const action = Main.wm.addKeybinding(
			'spotlight-shortcut',
			this._settings,
			Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
			Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
			() => this.toggle()
		);

		this._shortcutBound = action !== Meta.KeyBindingAction.NONE;

		if (!this._shortcutBound) {
			console.warn(`glass-surfaces: Spotlight shortcut failed to bind: ${shortcuts.join(', ')}`);
		}
	}

	destroy() {
		this.close(true);
		this._cancelTimers();

		if (this._dbus) {
			try {
				this._dbus.unexport();
			} catch {}
			this._dbus = null;
		}

		if (this._shortcutBound) {
			try {
				Main.wm.removeKeybinding('spotlight-shortcut');
			} catch {}
			this._shortcutBound = false;
		}

		this._settings?.disconnectObject(this);
		this._panelButton?.destroy();
		this._panelButton = null;
		this._dialog?.destroy();
		this._dialog = null;
		this._providers?.destroy();
		this._providers = null;
		this._pane = null;
		this._card = null;
		this._overlay?.destroy();
		this._overlay = null;
		this._listBox = null;
		this._previewPane = null;
		this._actionDrawer = null;
		this._rowActors = [];
		this._actionActors = [];
		this._items = [];
		this._syncResults = [];
		this._asyncResults = [];
		this._interfaceSettings = null;
		this._settings = null;
		this._hooks = null;
		Main.panel.statusArea.dateMenu?._glassPillsRedraw?.();
	}

	toggle() {
		if (this._open) {
			this.close(false);
		} else {
			this.open('');
		}
	}

	open(initialQuery = '') {
		if (this._open) {
			if (typeof initialQuery === 'string' && initialQuery.length > 0) {
				this._setQueryText(initialQuery);
				this._refresh(true);
			}

			global.stage.set_key_focus(this._entry?.clutter_text ?? null);
			this._entry?.grab_key_focus();
			return;
		}

		this._providers.captureFocusedWindow();
		this._providers.prepareOpen();
		this._ensureUI();
		this._ensurePane();
		this._applyThemeClass();
		this._applyBackdropDim();
		this._positionCard();

		this._open = true;
		this._closing = false;
		this._actionMenuOpen = false;
		this._actionDrawer.visible = false;
		this._overlay.visible = true;
		Main.layoutManager.uiGroup.set_child_above_sibling(this._overlay, null);

		if (!this._grab) {
			this._grab = Main.pushModal(this._overlay, { actionMode: Shell.ActionMode.POPUP });
		}

		const startText = typeof initialQuery === 'string' ? initialQuery : '';

		this._setQueryText(startText);
		this._refresh(true);
		global.stage.set_key_focus(this._entry.clutter_text);
		this._entry.grab_key_focus();

		this._card.remove_all_transitions();
		this._overlay.remove_all_transitions();
		this._card.set_pivot_point(0.5, 0.25);

		if (motionAllowed()) {
			const strength = Math.max(0.2, motion.strength);

			this._overlay.opacity = 0;
			this._overlay.ease({
				opacity: 255,
				duration: 140,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			});
			this._card.opacity = 0;
			this._card.scale_x = 1 - 0.045 * Math.min(1.3, strength);
			this._card.scale_y = 1 - 0.045 * Math.min(1.3, strength);
			this._card.translation_y = -14 * Math.min(1.3, strength);
			this._card.ease({
				opacity: 255,
				scale_x: 1,
				scale_y: 1,
				translation_y: 0,
				duration: 190,
				mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
			});
		} else {
			this._overlay.opacity = 255;
			this._card.opacity = 255;
			this._card.scale_x = 1;
			this._card.scale_y = 1;
			this._card.translation_y = 0;
		}
	}

	close(immediate = false) {
		if (!this._open && !this._overlay?.visible) {
			return;
		}

		this._open = false;
		this._actionMenuOpen = false;
		this._providers?.cancelAsync();
		this._cancelTimers();

		if (this._grab) {
			try {
				Main.popModal(this._grab);
			} catch {}
			this._grab = null;
		}

		if (!this._overlay) {
			return;
		}

		this._overlay.remove_all_transitions();
		this._card?.remove_all_transitions();

		const finish = () => {
			this._closing = false;

			if (this._overlay && !this._open) {
				this._overlay.visible = false;
				this._overlay.opacity = 255;
			}

			if (this._card && !this._open) {
				this._card.opacity = 255;
				this._card.scale_x = 1;
				this._card.scale_y = 1;
				this._card.translation_y = 0;
			}

			if (!this._open) {
				this._listBox?.destroy_all_children();
				this._previewPane?.destroy_all_children();
				this._actionDrawer?.destroy_all_children();
				this._rowActors = [];
				this._actionActors = [];
				this._items = [];
				this._syncResults = [];
				this._asyncResults = [];
				this._providers?.clearFocusedWindow?.();
			}
		};

		if (immediate || !motionAllowed()) {
			finish();
			return;
		}

		this._closing = true;
		this._overlay.ease({
			opacity: 0,
			duration: 120,
			mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			onComplete: finish,
		});
		this._card.ease({
			opacity: 0,
			scale_x: 0.96,
			scale_y: 0.96,
			translation_y: -8,
			duration: 120,
			mode: Clutter.AnimationMode.EASE_OUT_QUAD,
		});
	}

	// -----------------------------------------------------------------------
	// Panel Button & D-Bus
	// -----------------------------------------------------------------------

	_syncPanelButton() {
		const want = this._settings.get_boolean('spotlight-panel-button');
		const position = this._settings.get_string('spotlight-panel-position') === 'left' ? 'left' : 'right';

		if (this._panelButton && (!want || this._panelPosition !== position)) {
			this._panelButton.disconnectObject(this);
			this._panelButton.destroy();
			this._panelButton = null;
			this._panelPosition = null;
			Main.panel.statusArea.dateMenu?._glassPillsRedraw?.();
		}

		if (want && !this._panelButton) {
			const button = new PanelMenu.Button(0.5, 'Spotlight', true);

			button.add_style_class_name('glass-spotlight-panel-btn');
			button.add_child(new St.Icon({
				style_class: 'system-status-icon',
				icon_name: 'system-search-symbolic',
			}));
			button.connectObject('button-release-event', (_actor, event) => {
				if (event.get_button() === Clutter.BUTTON_PRIMARY) {
					this.toggle();
					return Clutter.EVENT_STOP;
				}

				return Clutter.EVENT_PROPAGATE;
			}, this);
			this._panelButton = button;
			this._panelPosition = position;
			Main.panel.addToStatusArea('glass-surfaces-spotlight', button, position === 'left' ? 1 : 0, position);
			Main.panel.statusArea.dateMenu?._glassPillsRedraw?.();
		}
	}

	_exportDbus() {
		try {
			this._dbus = Gio.DBusExportedObject.wrapJSObject(DBUS_IFACE, {
				Toggle: () => this.toggle(),
				Open: initialQuery => this.open(initialQuery),
				Close: () => this.close(false),
				IsOpen: () => this._open,
			});
			this._dbus.export(Gio.DBus.session, DBUS_PATH);
		} catch (error) {
			console.warn(`glass-surfaces: Spotlight D-Bus export failed: ${error.message}`);
			this._dbus = null;
		}
	}

	// -----------------------------------------------------------------------
	// UI Construction (lazy)
	// -----------------------------------------------------------------------

	_ensureUI() {
		if (this._overlay) {
			return;
		}

		this._overlay = new St.Widget({
			style_class: 'glass-spotlight-overlay',
			layout_manager: new Clutter.FixedLayout(),
			reactive: true,
			visible: false,
			x: 0,
			y: 0,
			width: global.screen_width,
			height: global.screen_height,
		});
		this._overlay.connect('button-press-event', (_actor, event) => {
			const [px, py] = event.get_coords();
			const [cx, cy] = this._card.get_transformed_position();

			if (px < cx || px > cx + this._card.width || py < cy || py > cy + this._card.height) {
				this.close(false);
				return Clutter.EVENT_STOP;
			}

			return Clutter.EVENT_PROPAGATE;
		});
		// Intercept keys in the capture phase so Return, Tab, Up/Down and Esc work before Clutter.Text consumes them.
		this._overlay.connect('captured-event', (_actor, event) => {
			if (event.type() === Clutter.EventType.KEY_PRESS) {
				return this._onKeyPress(event);
			}

			return Clutter.EVENT_PROPAGATE;
		});

		this._card = new St.BoxLayout({
			style_class: 'glass-spotlight-card',
			orientation: Clutter.Orientation.VERTICAL,
			reactive: true,
			clip_to_allocation: false,
		});

		// Header row: search icon, optional mode badge, St.Entry, clear button
		const header = new St.BoxLayout({
			style_class: 'glass-spotlight-header',
			y_align: Clutter.ActorAlign.CENTER,
		});

		this._searchIcon = new St.Icon({
			style_class: 'glass-spotlight-search-icon',
			icon_name: 'system-search-symbolic',
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._modeChip = new St.Label({
			style_class: 'glass-spotlight-mode-chip',
			y_align: Clutter.ActorAlign.CENTER,
			visible: false,
		});
		this._entry = new St.Entry({
			style_class: 'glass-spotlight-entry',
			hint_text: 'Search apps, files, commands, calc, clipboard…',
			can_focus: true,
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._clearBtn = new St.Button({
			style_class: 'glass-spotlight-clear-btn',
			child: new St.Icon({ icon_name: 'edit-clear-symbolic', icon_size: 15 }),
			can_focus: false,
			visible: false,
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._clearBtn.connect('clicked', () => {
			this._setQueryText('');
			this._entry.grab_key_focus();
		});

		this._entry.clutter_text.connect('text-changed', () => {
			if (!this._suppressTextChanged) {
				this._actionMenuOpen = false;
				this._actionDrawer.visible = false;
				this._refresh(true);
			}
		});

		header.add_child(this._searchIcon);
		header.add_child(this._modeChip);
		header.add_child(this._entry);
		header.add_child(this._clearBtn);
		this._card.add_child(header);

		// Body split row: result list + optional preview pane
		const body = new St.BoxLayout({
			style_class: 'glass-spotlight-body',
			x_expand: true,
		});

		this._listBox = new St.BoxLayout({
			style_class: 'glass-spotlight-list',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
		});
		this._scroll = new St.ScrollView({
			style_class: 'glass-spotlight-scroll',
			child: this._listBox,
			x_expand: true,
			hscrollbar_policy: St.PolicyType.NEVER,
			vscrollbar_policy: St.PolicyType.AUTOMATIC,
			overlay_scrollbars: true,
		});
		this._previewPane = new St.BoxLayout({
			style_class: 'glass-spotlight-preview',
			orientation: Clutter.Orientation.VERTICAL,
			visible: false,
		});

		body.add_child(this._scroll);
		body.add_child(this._previewPane);
		this._card.add_child(body);

		// Inline Contextual Action Drawer (Ctrl+K)
		this._actionDrawer = new St.BoxLayout({
			style_class: 'glass-spotlight-actions-drawer',
			orientation: Clutter.Orientation.VERTICAL,
			visible: false,
			x_expand: true,
		});
		this._card.add_child(this._actionDrawer);

		// Footer bar
		const footer = new St.BoxLayout({
			style_class: 'glass-spotlight-footer',
			y_align: Clutter.ActorAlign.CENTER,
			x_expand: true,
		});

		this._statusLabel = new St.Label({
			style_class: 'glass-spotlight-status',
			text: 'Spotlight',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._statusLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
		footer.add_child(this._statusLabel);

		const hints = new St.BoxLayout({
			style_class: 'glass-spotlight-hints',
			y_align: Clutter.ActorAlign.CENTER,
		});

		for (const [keyText, desc] of [
			['↵', 'Open'],
			['Ctrl+K', 'Actions'],
			['Tab', 'Mode'],
			['Esc', 'Close'],
		]) {
			hints.add_child(new St.Label({ style_class: 'glass-spotlight-kbd', text: keyText, y_align: Clutter.ActorAlign.CENTER }));
			hints.add_child(new St.Label({ style_class: 'glass-spotlight-hint-text', text: desc, y_align: Clutter.ActorAlign.CENTER }));
		}

		footer.add_child(hints);
		this._card.add_child(footer);

		this._overlay.add_child(this._card);
		Main.layoutManager.uiGroup.add_child(this._overlay);
	}

	_ensurePane() {
		if (this._pane || !this._card || St.Settings.get().high_contrast) {
			return;
		}

		try {
			this._pane = new GlassPane(this._card);
			this._pane.connect('destroy', () => {
				this._pane = null;
			});
			this._card.insert_child_at_index(this._pane, 0);
		} catch (error) {
			console.warn(`glass-surfaces: no glass for Spotlight: ${error.message}`);
			this._pane = null;
		}
	}

	_applyThemeClass() {
		if (!this._card) {
			return;
		}

		// macOS Adaptive keeps Spotlight in sleek dark clear glass regardless of light/dark theme.
		const macStyle = this._settings.get_string('glass-style') === 'mac';
		const isLight = !macStyle && this._interfaceSettings.get_string('color-scheme') !== 'prefer-dark';

		if (isLight) {
			this._card.add_style_class_name('light');
		} else {
			this._card.remove_style_class_name('light');
		}
	}

	_applyBackdropDim() {
		if (!this._overlay) {
			return;
		}

		if (this._settings.get_boolean('spotlight-dim-backdrop')) {
			this._overlay.remove_style_class_name('no-dim');
		} else {
			this._overlay.add_style_class_name('no-dim');
		}
	}

	_positionCard() {
		const monitor = Main.layoutManager.currentMonitor ?? Main.layoutManager.primaryMonitor;

		if (!monitor || !this._overlay || !this._card) {
			return;
		}

		const widthKey = this._settings.get_string('spotlight-width');
		const baseWidth = CARD_WIDTHS[widthKey] ?? CARD_WIDTHS.normal;
		const width = this._settings.get_boolean('spotlight-preview') ? baseWidth : Math.min(baseWidth, 640);

		this._overlay.set_position(0, 0);
		this._overlay.set_size(global.screen_width, global.screen_height);
		this._card.width = Math.min(width, monitor.width - 48);
		this._card.set_position(
			Math.round(monitor.x + (monitor.width - this._card.width) / 2),
			Math.round(monitor.y + Math.max(72, monitor.height * 0.16))
		);
	}

	// -----------------------------------------------------------------------
	// Query & Rendering
	// -----------------------------------------------------------------------

	_setQueryText(text) {
		this._suppressTextChanged = true;
		this._entry.set_text(text);
		this._entry.clutter_text.set_cursor_position(text.length);
		this._suppressTextChanged = false;
	}

	_refresh(resetSelection = true) {
		const raw = this._entry.get_text();
		const parsed = parseQuery(raw, this._prefixes);

		this._currentParsed = parsed;
		this._clearBtn.visible = raw.length > 0;
		this._modeChip.visible = parsed.mode !== 'home' && parsed.mode !== 'all';
		this._modeChip.text = MODE_LABELS[parsed.mode] ?? parsed.mode;

		this._syncResults = this._providers.querySync(parsed);
		this._asyncResults = [];
		this._applyMergedResults(resetSelection);

		if (this._debounceId) {
			GLib.source_remove(this._debounceId);
			this._debounceId = 0;
		}

		this._debounceId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ASYNC_DEBOUNCE_MS, () => {
			this._debounceId = 0;

			if (!this._open) {
				return;
			}

			this._providers.queryAsync(parsed, items => {
				if (!this._open || this._currentParsed !== parsed) {
					return;
				}

				this._asyncResults = items;
				this._applyMergedResults(false);
			});
		});
	}

	_applyMergedResults(resetSelection) {
		const maxResults = this._settings.get_int('spotlight-max-results');
		const combined = [...this._syncResults, ...this._asyncResults];
		const limit = this._currentParsed.mode === 'path' || this._currentParsed.mode === 'emoji'
			? Math.max(maxResults, 20)
			: maxResults;
		const { items, groups } = rankAndGroup(combined, limit, this._currentParsed.mode);
		const prevId = !resetSelection ? this._items[this._selectedIndex]?.id : null;

		this._items = items;

		if (prevId) {
			const idx = this._items.findIndex(item => item.id === prevId);

			this._selectedIndex = idx >= 0 ? idx : 0;
		} else {
			this._selectedIndex = 0;
		}

		this._renderList(groups);
		this._renderPreview();
		this._updateStatus();
	}

	_renderList(groups) {
		this._listBox.destroy_all_children();
		this._rowActors = [];

		if (this._items.length === 0) {
			const emptyText = this._currentParsed.mode === 'clipboard'
				? 'Clipboard history is empty'
				: this._currentParsed.mode === 'path'
					? 'No matching files or folders'
					: 'No results found';
			const empty = new St.Label({
				style_class: 'glass-spotlight-empty',
				text: emptyText,
				x_align: Clutter.ActorAlign.CENTER,
			});

			this._listBox.add_child(empty);
			return;
		}

		let flatIndex = 0;

		for (const group of groups) {
			const section = new St.Label({
				style_class: 'glass-spotlight-section',
				text: group.title,
			});

			this._listBox.add_child(section);

			for (const item of group.items) {
				const idx = flatIndex++;
				const row = this._buildRow(item, idx);

				this._rowActors.push(row);
				this._listBox.add_child(row);
			}
		}

		this._syncSelectedVisual();
	}

	_buildRow(item, index) {
		const row = new St.BoxLayout({
			style_class: 'glass-spotlight-row',
			reactive: true,
			track_hover: true,
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});

		// Leading icon, emoji, image thumbnail, or color swatch dot
		let thumbActor = null;

		if (item.thumbnailPath) {
			try {
				const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
				const file = Gio.File.new_for_path(item.thumbnailPath);

				thumbActor = St.TextureCache.get_default().load_file_async(file, 24, 24, scale, 1);
			} catch {
				thumbActor = null;
			}
		}

		if (item.swatchColor) {
			row.add_child(new St.Widget({
				style_class: 'glass-spotlight-swatch-dot',
				style: `background-color: ${item.swatchColor};`,
				y_align: Clutter.ActorAlign.CENTER,
			}));
		} else if (thumbActor) {
			row.add_child(new St.Bin({
				style_class: 'glass-spotlight-row-thumb',
				clip_to_allocation: true,
				x_align: Clutter.ActorAlign.CENTER,
				y_align: Clutter.ActorAlign.CENTER,
				child: thumbActor,
			}));
		} else if (item.emoji) {
			row.add_child(new St.Label({
				style_class: 'glass-spotlight-emoji',
				text: item.emoji,
				y_align: Clutter.ActorAlign.CENTER,
			}));
		} else {
			const icon = new St.Icon({
				style_class: 'glass-spotlight-row-icon',
				icon_size: 22,
				y_align: Clutter.ActorAlign.CENTER,
			});

			if (item.gicon) {
				icon.gicon = item.gicon;
			} else {
				icon.icon_name = item.iconName || 'application-x-executable-symbolic';
			}

			row.add_child(icon);
		}

		const textCol = new St.BoxLayout({
			style_class: 'glass-spotlight-row-text',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		const title = new St.Label({
			style_class: 'glass-spotlight-row-title',
			text: item.title || '',
		});

		title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
		textCol.add_child(title);

		if (item.subtitle) {
			const subtitle = new St.Label({
				style_class: 'glass-spotlight-row-subtitle',
				text: item.subtitle,
			});

			subtitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
			textCol.add_child(subtitle);
		}

		row.add_child(textCol);

		if (item.running) {
			row.add_child(new St.Widget({
				style_class: 'glass-spotlight-running-dot',
				y_align: Clutter.ActorAlign.CENTER,
			}));
		}

		const badgeText = index < 9 ? `Alt+${index + 1}` : (item.badge || '');

		if (badgeText) {
			row.add_child(new St.Label({
				style_class: 'glass-spotlight-badge',
				text: badgeText,
				y_align: Clutter.ActorAlign.CENTER,
			}));
		}

		row.connect('enter-event', () => {
			if (!this._actionMenuOpen && this._selectedIndex !== index) {
				this._selectedIndex = index;
				this._syncSelectedVisual();
				this._renderPreview();
				this._updateStatus();
			}
		});
		row.connect('button-release-event', (_actor, event) => {
			this._selectedIndex = index;
			this._syncSelectedVisual();

			if (event.get_button() === Clutter.BUTTON_SECONDARY) {
				this._renderPreview();
				this._toggleActionDrawer();
				return Clutter.EVENT_STOP;
			}

			if (event.get_button() === Clutter.BUTTON_PRIMARY) {
				this._executeItemAction(item, 0);
				return Clutter.EVENT_STOP;
			}

			return Clutter.EVENT_PROPAGATE;
		});

		return row;
	}

	_syncSelectedVisual() {
		for (let i = 0; i < this._rowActors.length; i++) {
			const actor = this._rowActors[i];

			if (i === this._selectedIndex) {
				actor.add_style_class_name('selected');
			} else {
				actor.remove_style_class_name('selected');
			}
		}

		this._ensureSelectedVisible();
	}

	_ensureSelectedVisible() {
		const row = this._rowActors[this._selectedIndex];

		if (!row || !this._scroll || !row.has_allocation()) {
			return;
		}

		const adj = this._scroll.vadjustment ?? this._scroll.get_vadjustment?.();

		if (!adj) {
			return;
		}

		const rowTop = row.allocation.y1;
		const rowBottom = row.allocation.y2;

		if (rowBottom <= rowTop) {
			return;
		}

		const viewTop = adj.value;
		const viewBottom = viewTop + adj.page_size;

		if (rowTop < viewTop) {
			adj.value = Math.max(0, rowTop - 8);
		} else if (rowBottom > viewBottom) {
			adj.value = Math.min(adj.upper - adj.page_size, rowBottom - adj.page_size + 8);
		}
	}

	_renderPreview() {
		const showPreview = this._settings.get_boolean('spotlight-preview');
		const item = this._items[this._selectedIndex];

		this._previewPane.destroy_all_children();

		if (!showPreview || !item?.preview) {
			this._previewPane.visible = false;
			return;
		}

		const p = item.preview;

		this._previewPane.visible = true;

		if (p.kind === 'color' && p.swatchColor) {
			this._previewPane.add_child(new St.Widget({
				style_class: 'glass-spotlight-swatch',
				style: `background-color: ${p.swatchColor};`,
			}));
		} else if (p.kind === 'image' && p.imagePath) {
			let imageActor = null;

			try {
				const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
				const file = Gio.File.new_for_path(p.imagePath);

				imageActor = St.TextureCache.get_default().load_file_async(file, 228, 150, scale, 1);
			} catch {
				imageActor = null;
			}

			if (imageActor) {
				this._previewPane.add_child(new St.Bin({
					style_class: 'glass-spotlight-preview-image',
					clip_to_allocation: true,
					x_expand: true,
					x_align: Clutter.ActorAlign.CENTER,
					y_align: Clutter.ActorAlign.CENTER,
					child: imageActor,
				}));
			} else {
				this._previewPane.add_child(new St.Icon({
					style_class: 'glass-spotlight-preview-icon',
					icon_name: 'image-x-generic-symbolic',
					icon_size: 48,
					x_align: Clutter.ActorAlign.CENTER,
				}));
			}
		} else if (p.kind === 'hero') {
			const hero = new St.Label({
				style_class: 'glass-spotlight-calc-hero',
				text: p.heroText || item.title,
				x_align: Clutter.ActorAlign.CENTER,
			});

			hero.clutter_text.line_wrap = true;
			hero.clutter_text.ellipsize = Pango.EllipsizeMode.END;
			this._previewPane.add_child(hero);
		} else if (p.gicon || p.iconName) {
			const bigIcon = new St.Icon({
				style_class: 'glass-spotlight-preview-icon',
				icon_size: 48,
				x_align: Clutter.ActorAlign.CENTER,
			});

			if (p.gicon) {
				bigIcon.gicon = p.gicon;
			} else {
				bigIcon.icon_name = p.iconName;
			}

			this._previewPane.add_child(bigIcon);
		}

		if (p.category) {
			this._previewPane.add_child(new St.Label({
				style_class: 'glass-spotlight-preview-cat',
				text: p.category.toUpperCase(),
			}));
		}

		const pTitle = new St.Label({
			style_class: 'glass-spotlight-preview-title',
			text: p.title || item.title,
		});

		pTitle.clutter_text.line_wrap = true;
		pTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
		this._previewPane.add_child(pTitle);

		if (p.body) {
			const body = new St.Label({
				style_class: 'glass-spotlight-preview-body',
				text: p.body,
			});

			body.clutter_text.line_wrap = true;
			body.clutter_text.ellipsize = Pango.EllipsizeMode.END;
			this._previewPane.add_child(body);
		}

		if (Array.isArray(p.meta) && p.meta.length > 0) {
			const metaBox = new St.BoxLayout({
				style_class: 'glass-spotlight-meta',
				orientation: Clutter.Orientation.VERTICAL,
			});

			for (const [k, v] of p.meta) {
				const row = new St.BoxLayout({ style_class: 'glass-spotlight-meta-row' });
				const keyLbl = new St.Label({ style_class: 'glass-spotlight-meta-key', text: k });
				const valLbl = new St.Label({
					style_class: 'glass-spotlight-meta-val',
					text: String(v ?? ''),
					x_expand: true,
					x_align: Clutter.ActorAlign.END,
				});

				valLbl.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
				row.add_child(keyLbl);
				row.add_child(valLbl);
				metaBox.add_child(row);
			}

			this._previewPane.add_child(metaBox);
		}
	}

	_updateStatus() {
		if (this._toastId) {
			return;
		}

		const item = this._items[this._selectedIndex];

		if (!item) {
			this._statusLabel.text = MODE_LABELS[this._currentParsed.mode] ?? 'Spotlight';
			return;
		}

		const primary = item.actions?.[0]?.label ?? '';

		this._statusLabel.text = primary ? `${item.badge || item.section} · ${primary}` : (item.badge || item.section);
	}

	_showToast(message) {
		if (this._toastId) {
			GLib.source_remove(this._toastId);
			this._toastId = 0;
		}

		if (this._statusLabel) {
			this._statusLabel.text = message;
		}

		this._toastId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, TOAST_MS, () => {
			this._toastId = 0;
			this._updateStatus();
		});
	}

	// -----------------------------------------------------------------------
	// Contextual Action Panel (Ctrl+K)
	// -----------------------------------------------------------------------

	_toggleActionDrawer() {
		const item = this._items[this._selectedIndex];

		if (!item || !item.actions?.length) {
			return;
		}

		this._actionMenuOpen = !this._actionMenuOpen;
		this._actionDrawer.visible = this._actionMenuOpen;

		if (this._actionMenuOpen) {
			this._actionIndex = 0;
			this._renderActionDrawer(item);
		}
	}

	_renderActionDrawer(item) {
		this._actionDrawer.destroy_all_children();
		this._actionActors = [];

		const header = new St.Label({
			style_class: 'glass-spotlight-section',
			text: `Actions for “${item.title}”`,
		});

		this._actionDrawer.add_child(header);

		item.actions.forEach((action, idx) => {
			const row = new St.BoxLayout({
				style_class: 'glass-spotlight-action-row',
				reactive: true,
				track_hover: true,
				x_expand: true,
				y_align: Clutter.ActorAlign.CENTER,
			});

			row.add_child(new St.Icon({
				style_class: 'glass-spotlight-action-icon',
				icon_name: action.iconName || 'emblem-system-symbolic',
				icon_size: 16,
				y_align: Clutter.ActorAlign.CENTER,
			}));
			row.add_child(new St.Label({
				style_class: 'glass-spotlight-action-label',
				text: action.label,
				x_expand: true,
				y_align: Clutter.ActorAlign.CENTER,
			}));
			row.connect('enter-event', () => {
				this._actionIndex = idx;
				this._syncActionVisual();
			});
			row.connect('button-release-event', (_actor, event) => {
				if (event.get_button() === Clutter.BUTTON_PRIMARY) {
					this._executeItemAction(item, idx);
					return Clutter.EVENT_STOP;
				}

				return Clutter.EVENT_PROPAGATE;
			});

			this._actionActors.push(row);
			this._actionDrawer.add_child(row);
		});

		this._syncActionVisual();
	}

	_syncActionVisual() {
		for (let i = 0; i < this._actionActors.length; i++) {
			if (i === this._actionIndex) {
				this._actionActors[i].add_style_class_name('selected');
			} else {
				this._actionActors[i].remove_style_class_name('selected');
			}
		}
	}

	// -----------------------------------------------------------------------
	// Keyboard & Execution
	// -----------------------------------------------------------------------

	_onKeyPress(event) {
		const sym = event.get_key_symbol();
		const state = event.get_state();
		const ctrl = Boolean(state & Clutter.ModifierType.CONTROL_MASK);
		const shift = Boolean(state & Clutter.ModifierType.SHIFT_MASK);
		const alt = Boolean(state & Clutter.ModifierType.MOD1_MASK);

		if (sym === Clutter.KEY_Escape) {
			if (this._actionMenuOpen) {
				this._actionMenuOpen = false;
				this._actionDrawer.visible = false;
			} else {
				this.close(false);
			}

			return Clutter.EVENT_STOP;
		}

		if (ctrl && (sym === Clutter.KEY_k || sym === Clutter.KEY_K)) {
			this._toggleActionDrawer();
			return Clutter.EVENT_STOP;
		}

		if (ctrl && (sym === Clutter.KEY_l || sym === Clutter.KEY_L)) {
			this._setQueryText('');
			return Clutter.EVENT_STOP;
		}

		if (alt && sym >= Clutter.KEY_1 && sym <= Clutter.KEY_9) {
			const target = sym - Clutter.KEY_1;

			if (this._items[target]) {
				this._executeItemAction(this._items[target], 0);
				return Clutter.EVENT_STOP;
			}
		}

		if (this._actionMenuOpen) {
			const item = this._items[this._selectedIndex];
			const count = item?.actions?.length ?? 0;

			if (count > 0 && (sym === Clutter.KEY_Down || (ctrl && (sym === Clutter.KEY_n || sym === Clutter.KEY_N)))) {
				this._actionIndex = (this._actionIndex + 1) % count;
				this._syncActionVisual();
				return Clutter.EVENT_STOP;
			}

			if (count > 0 && (sym === Clutter.KEY_Up || (ctrl && (sym === Clutter.KEY_p || sym === Clutter.KEY_P)))) {
				this._actionIndex = (this._actionIndex - 1 + count) % count;
				this._syncActionVisual();
				return Clutter.EVENT_STOP;
			}

			if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter) {
				this._executeItemAction(item, this._actionIndex);
				return Clutter.EVENT_STOP;
			}

			return Clutter.EVENT_PROPAGATE;
		}

		if (sym === Clutter.KEY_Down || (ctrl && (sym === Clutter.KEY_n || sym === Clutter.KEY_N))) {
			this._moveSelection(1);
			return Clutter.EVENT_STOP;
		}

		if (sym === Clutter.KEY_Up || (ctrl && (sym === Clutter.KEY_p || sym === Clutter.KEY_P))) {
			this._moveSelection(-1);
			return Clutter.EVENT_STOP;
		}

		if (sym === Clutter.KEY_Page_Down) {
			this._moveSelection(5);
			return Clutter.EVENT_STOP;
		}

		if (sym === Clutter.KEY_Page_Up) {
			this._moveSelection(-5);
			return Clutter.EVENT_STOP;
		}

		if (sym === Clutter.KEY_Tab) {
			this._handleTab(1);
			return Clutter.EVENT_STOP;
		}

		if (sym === Clutter.KEY_ISO_Left_Tab) {
			this._handleTab(-1);
			return Clutter.EVENT_STOP;
		}

		if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter) {
			const item = this._items[this._selectedIndex];

			if (item) {
				const actionIdx = (ctrl || shift) && item.actions?.length > 1 ? 1 : 0;

				this._executeItemAction(item, actionIdx);
			}

			return Clutter.EVENT_STOP;
		}

		return Clutter.EVENT_PROPAGATE;
	}

	_moveSelection(delta) {
		if (this._items.length === 0) {
			return;
		}

		const len = this._items.length;

		this._selectedIndex = ((this._selectedIndex + delta) % len + len) % len;
		this._syncSelectedVisual();
		this._renderPreview();
		this._updateStatus();
	}

	_handleTab(direction = 1) {
		const item = this._items[this._selectedIndex];

		// In path mode, Tab autocompletes the highlighted folder path.
		if (direction > 0 && this._currentParsed.mode === 'path' && item?.isDir && item.path) {
			const next = item.path.endsWith('/') ? item.path : `${item.path}/`;

			this._setQueryText(next);
			this._refresh(true);
			return;
		}

		// Otherwise cycle quick mode prefixes using active user preset.
		const cycle = ['', ...MODE_CYCLE_ORDER.map(mode => formatPrefixInput(this._prefixes?.[mode])).filter(Boolean)];
		const current = this._entry.get_text();
		let idx = cycle.findIndex(prefix => prefix && current.startsWith(prefix));

		if (idx < 0) {
			idx = 0;
		}

		idx = (idx + direction + cycle.length) % cycle.length;
		this._setQueryText(cycle[idx]);
		this._refresh(true);
	}

	_executeItemAction(item, actionIndex = 0) {
		if (!item) {
			return;
		}

		if (item.fillQuery) {
			this._setQueryText(item.fillQuery);
			this._refresh(true);
			this._entry.grab_key_focus();
			return;
		}

		const action = item.actions?.[actionIndex];

		if (!action) {
			return;
		}

		this._providers.recordUse(item.id);
		this._actionMenuOpen = false;
		this._actionDrawer.visible = false;

		if (!action.keepOpen && !item.keepOpen) {
			this.close(false);
		}

		try {
			const result = action.run();

			if (result?.fillQuery) {
				this._setQueryText(result.fillQuery);
				this._refresh(true);
			}
		} catch (error) {
			Main.notifyError('Spotlight', error.message);
		}
	}

	_confirm(title, description, confirmLabel, onConfirm) {
		this._dialog?.destroy();

		const dialog = new ModalDialog.ModalDialog();

		dialog.contentLayout.add_child(new Dialog.MessageDialogContent({ title, description }));
		dialog.setButtons([
			{ label: 'Cancel', action: () => dialog.close(), key: Clutter.KEY_Escape, default: true },
			{
				label: confirmLabel,
				action: () => {
					dialog.close();
					onConfirm();
				},
			},
		]);
		dialog.connect('destroy', () => {
			if (this._dialog === dialog) {
				this._dialog = null;
			}
		});
		this._dialog = dialog;
		dialog.open();
	}

	_cancelTimers() {
		if (this._debounceId) {
			GLib.source_remove(this._debounceId);
			this._debounceId = 0;
		}

		if (this._toastId) {
			GLib.source_remove(this._toastId);
			this._toastId = 0;
		}
	}
}
