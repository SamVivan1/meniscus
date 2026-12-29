// Built-in Liquid Glass Tiling Assistant for Meniscus.
// Mirrors Ubuntu Tiling Assistant's proven behavior (landscape & vertical/portrait top-bottom splits,
// 150ms monitor-switch grace period, 600ms top-edge hold toggle, titlebar corner assist, Ctrl/Shift adaptive
// tiling, assistive Tiling Popup, synchronized tile-group resizing, and top-edge Snap Layouts bar)
// with zero-lag 1-quad frosted glass Snap Preview and per-frame BEFORE_REDRAW drag coalescing.
// Zero idle CPU/GPU cost: 100% event-driven with lazy UI creation and complete cleanup on destroy().
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { motionAllowed } from './motion.js';
import { GlassPane } from './pane.js';
import { SHOT_HUD_APP_ID } from './screenshot.js';
import {
	ZONE_DEFS,
	computeCenterRect,
	computeFreeRect,
	computeSyncedNeighborResize,
	computeZoneRect,
	detectAdaptiveSnap,
	detectEdgeSnap,
	getLayoutPresets,
	isPortraitWorkArea,
	nextCycleZone,
	rectsEqualApprox,
} from './tilingData.js';

const DBUS_PATH = '/org/gnome/shell/extensions/GlassSurfaces/Tiling';
const DBUS_IFACE = `<node>
  <interface name="org.gnome.shell.extensions.GlassSurfaces.Tiling">
    <method name="TileFocused">
      <arg type="s" direction="in" name="zoneId"/>
    </method>
    <method name="CenterFocused"/>
    <method name="RestoreFocused"/>
    <method name="ShowPreview">
      <arg type="i" direction="in" name="x"/>
      <arg type="i" direction="in" name="y"/>
      <arg type="i" direction="in" name="w"/>
      <arg type="i" direction="in" name="h"/>
    </method>
    <method name="HidePreview"/>
    <method name="ShowLayoutPicker"/>
    <method name="HideLayoutPicker"/>
    <method name="OpenTilingPopup"/>
    <method name="CloseTilingPopup"/>
    <method name="GetState">
      <arg type="s" direction="out" name="json"/>
    </method>
  </interface>
</node>`;

const MOVE_OPS = new Set([
	Meta.GrabOp.MOVING,
	Meta.GrabOp.MOVING_UNCONSTRAINED,
	Meta.GrabOp.KEYBOARD_MOVING,
]);

const RESIZE_OPS = new Set([
	Meta.GrabOp.RESIZING_N,
	Meta.GrabOp.RESIZING_S,
	Meta.GrabOp.RESIZING_E,
	Meta.GrabOp.RESIZING_W,
	Meta.GrabOp.RESIZING_NE,
	Meta.GrabOp.RESIZING_NW,
	Meta.GrabOp.RESIZING_SE,
	Meta.GrabOp.RESIZING_SW,
]);

const KEYBINDING_ACTIONS = [
	['tiling-left', 'cycle-left'],
	['tiling-right', 'cycle-right'],
	['tiling-up', 'cycle-up'],
	['tiling-down', 'cycle-down'],
	['tiling-center', 'center'],
	['tiling-top-left', 'top-left'],
	['tiling-top-right', 'top-right'],
	['tiling-bottom-left', 'bottom-left'],
	['tiling-bottom-right', 'bottom-right'],
	['tiling-top-half', 'top-50'],
	['tiling-bottom-half', 'bottom-50'],
];

const PICKER_CARD_W = 76;
const PICKER_CARD_H = 48;
const PICKER_CARD_PORTRAIT_W = 48;
const PICKER_CARD_PORTRAIT_H = 68;
const PICKER_PAD = 4;
const MONITOR_GRACE_MS = 150;
const TOP_HOLD_TOGGLE_MS = 600;

function isDarkStyle() {
	return St.Settings.get().color_scheme === St.SystemColorScheme.PREFER_DARK;
}

function isTileableWindow(win) {
	if (!win || win.is_skip_taskbar() || win.is_override_redirect()) {
		return false;
	}

	if (win._meniscusShotHud || win.get_gtk_application_id?.() === SHOT_HUD_APP_ID) {
		return false;
	}

	if (win.get_window_type() !== Meta.WindowType.NORMAL) {
		return false;
	}

	if (win.get_monitor() < 0) {
		return false;
	}

	return Boolean(win.resizeable || win.can_maximize());
}

function frameToObj(rect) {
	return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

/**
 * Safely overrides conflicting GNOME Mutter/WM tiling settings and restores original user values on destroy().
 */
class SystemOverrides {
	constructor(extSettings) {
		this._extSettings = extSettings;
		this._applied = [];
		this._apply();
	}

	_readSaved() {
		try {
			const raw = this._extSettings.get_string('tiling-overridden-settings');

			return raw ? JSON.parse(raw) : {};
		} catch {
			return {};
		}
	}

	_writeSaved(map) {
		try {
			this._extSettings.set_string('tiling-overridden-settings', Object.keys(map).length ? JSON.stringify(map) : '');
		} catch {}
	}

	_override(schemaId, key, variant) {
		try {
			const schema = Gio.SettingsSchemaSource.get_default()?.lookup(schemaId, true);

			if (!schema || !schema.has_key(key)) {
				return;
			}

			const gs = new Gio.Settings({ schema_id: schemaId });
			const saved = this._readSaved();
			const id = `${schemaId}::${key}`;

			if (!(id in saved)) {
				const userVal = gs.get_user_value(key);

				saved[id] = userVal ? userVal.print(true) : null;
				this._writeSaved(saved);
			}

			gs.set_value(key, variant);
			this._applied.push({ gs, key, id });
		} catch (error) {
			console.warn(`glass-surfaces: tiling override ${schemaId}.${key} failed: ${error.message}`);
		}
	}

	_apply() {
		this._override('org.gnome.mutter', 'edge-tiling', new GLib.Variant('b', false));

		const empty = new GLib.Variant('as', []);
		const hasLeft = this._extSettings.get_strv('tiling-left').includes('<Super>Left');
		const hasRight = this._extSettings.get_strv('tiling-right').includes('<Super>Right');
		const hasUp = this._extSettings.get_strv('tiling-up').includes('<Super>Up');
		const hasDown = this._extSettings.get_strv('tiling-down').includes('<Super>Down');

		if (hasLeft) {
			this._override('org.gnome.mutter.keybindings', 'toggle-tiled-left', empty);
		}

		if (hasRight) {
			this._override('org.gnome.mutter.keybindings', 'toggle-tiled-right', empty);
		}

		if (hasUp) {
			this._override('org.gnome.desktop.wm.keybindings', 'maximize', empty);
		}

		if (hasDown) {
			this._override('org.gnome.desktop.wm.keybindings', 'unmaximize', empty);
		}
	}

	destroy() {
		const saved = this._readSaved();

		for (const [id, printed] of Object.entries(saved)) {
			const [schemaId, key] = id.split('::');

			if (!schemaId || !key) {
				continue;
			}

			try {
				const gs = new Gio.Settings({ schema_id: schemaId });

				if (printed === null) {
					gs.reset(key);
				} else {
					gs.set_value(key, GLib.Variant.parse(null, printed, null, null));
				}
			} catch {}
		}

		this._writeSaved({});
		this._applied = [];
		this._extSettings = null;
	}
}

/**
 * Ultra-lightweight 1-quad frosted glass snap zone preview placed right below the dragged window
 * inside global.window_group (exact Ubuntu Tiling Assistant layering, zero offscreen blur FBOs,
 * zero Clutter.Clone overhead -> silky 120fps even during ultra-fast cursor flicks).
 */
class SnapPreview {
	constructor() {
		this._actor = null;
		this._visible = false;
		this._rect = null;
		this._darkCache = null;
	}

	get visible() {
		return this._visible;
	}

	get rect() {
		return this._rect;
	}

	_ensure() {
		if (this._actor) {
			return;
		}

		this._darkCache = isDarkStyle();
		this._actor = new St.Widget({
			style_class: this._darkCache ? 'glass-tile-preview' : 'glass-tile-preview light',
			reactive: false,
			visible: false,
			opacity: 0,
		});

		global.window_group.add_child(this._actor);
	}

	show(rect, sourceWindow = null) {
		this._ensure();

		const dark = isDarkStyle();

		if (dark !== this._darkCache) {
			this._darkCache = dark;
			this._actor.style_class = dark ? 'glass-tile-preview' : 'glass-tile-preview light';
		}

		const winActor = sourceWindow?.get_compositor_private?.();

		if (winActor && winActor.get_parent() === global.window_group) {
			global.window_group.set_child_below_sibling(this._actor, winActor);
		} else {
			global.window_group.set_child_above_sibling(this._actor, null);
		}

		if (this._visible && rectsEqualApprox(this._rect, rect, 2)) {
			return;
		}

		const wasVisible = this._visible;

		this._visible = true;
		this._rect = { ...rect };
		this._actor.remove_all_transitions();

		if (!wasVisible) {
			// Start smoothly from the dragged window frame (Ubuntu TA feel) or slightly inset rect.
			const startFrame = sourceWindow?.get_frame_rect?.();

			if (motionAllowed() && startFrame && startFrame.width > 40 && startFrame.height > 40) {
				this._actor.set_position(startFrame.x, startFrame.y);
				this._actor.set_size(startFrame.width, startFrame.height);
				this._actor.opacity = 0;
				this._actor.visible = true;
				this._actor.ease({
					x: rect.x,
					y: rect.y,
					width: rect.width,
					height: rect.height,
					opacity: 255,
					duration: 145,
					mode: Clutter.AnimationMode.EASE_OUT_QUAD,
				});
			} else if (motionAllowed()) {
				this._actor.set_position(rect.x, rect.y);
				this._actor.set_size(rect.width, rect.height);
				this._actor.opacity = 0;
				this._actor.visible = true;
				this._actor.ease({
					opacity: 255,
					duration: 130,
					mode: Clutter.AnimationMode.EASE_OUT_QUAD,
				});
			} else {
				this._actor.set_position(rect.x, rect.y);
				this._actor.set_size(rect.width, rect.height);
				this._actor.opacity = 255;
				this._actor.visible = true;
			}

			return;
		}

		if (motionAllowed()) {
			this._actor.ease({
				x: rect.x,
				y: rect.y,
				width: rect.width,
				height: rect.height,
				opacity: 255,
				duration: 120,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			});
		} else {
			this._actor.set_position(rect.x, rect.y);
			this._actor.set_size(rect.width, rect.height);
			this._actor.opacity = 255;
		}
	}

	hide(immediate = false) {
		if (!this._actor || !this._visible) {
			return;
		}

		this._visible = false;
		this._rect = null;
		this._actor.remove_all_transitions();

		if (immediate || !motionAllowed()) {
			this._actor.opacity = 0;
			this._actor.visible = false;
			return;
		}

		this._actor.ease({
			opacity: 0,
			duration: 95,
			mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			onStopped: () => {
				if (this._actor && !this._visible) {
					this._actor.visible = false;
				}
			},
		});
	}

	destroy() {
		this._visible = false;
		this._rect = null;
		this._actor?.destroy();
		this._actor = null;
	}
}

/**
 * Top-Edge Liquid Glass Snap Layouts Bar (illustration-only, automatically adapts between
 * Landscape presets and Portrait/Vertical presets including Top/Bottom 50-50 split).
 * Lazy-built on first drag to top edge and hidden completely when idle.
 */
class SnapLayoutPicker {
	constructor() {
		this._root = null;
		this._pane = null;
		this._visible = false;
		this._zoneActors = [];
		this._hoveredZone = null;
		this._monitorIdx = -1;
		this._builtPortrait = null;
		this._darkCache = null;
	}

	get visible() {
		return this._visible;
	}

	get hoveredZone() {
		return this._hoveredZone;
	}

	_ensure(workArea) {
		const portrait = isPortraitWorkArea(workArea);

		if (this._root && this._builtPortrait === portrait) {
			return;
		}

		if (this._root) {
			this._pane = null;
			this._root.destroy();
			this._root = null;
		}

		this._builtPortrait = portrait;
		this._darkCache = isDarkStyle();
		this._root = new St.BoxLayout({
			style_class: this._darkCache ? 'glass-tile-picker' : 'glass-tile-picker light',
			reactive: false,
			visible: false,
			opacity: 0,
		});

		const presets = getLayoutPresets(workArea);
		const cardW = portrait ? PICKER_CARD_PORTRAIT_W : PICKER_CARD_W;
		const cardH = portrait ? PICKER_CARD_PORTRAIT_H : PICKER_CARD_H;

		this._zoneActors = [];

		for (const preset of presets) {
			const preview = new St.Widget({
				style_class: 'glass-tile-picker-grid',
				width: cardW,
				height: cardH,
				reactive: false,
				accessible_name: preset.name,
			});

			for (const zone of preset.zones) {
				const innerW = cardW - PICKER_PAD * 2;
				const innerH = cardH - PICKER_PAD * 2;
				const gap = 3;
				const zx = Math.round(PICKER_PAD + zone.x * innerW + (zone.x > 0.01 ? gap / 2 : 0));
				const zy = Math.round(PICKER_PAD + zone.y * innerH + (zone.y > 0.01 ? gap / 2 : 0));
				const zx2 = Math.round(PICKER_PAD + (zone.x + zone.w) * innerW - (zone.x + zone.w < 0.99 ? gap / 2 : 0));
				const zy2 = Math.round(PICKER_PAD + (zone.y + zone.h) * innerH - (zone.y + zone.h < 0.99 ? gap / 2 : 0));

				const cell = new St.Widget({
					style_class: 'glass-tile-picker-zone',
					x: zx,
					y: zy,
					width: Math.max(8, zx2 - zx),
					height: Math.max(8, zy2 - zy),
					reactive: false,
				});

				preview.add_child(cell);
				this._zoneActors.push({ actor: cell, zone, presetId: preset.id });
			}

			this._root.add_child(preview);
		}

		Main.layoutManager.uiGroup.add_child(this._root);

		if (!St.Settings.get().high_contrast) {
			try {
				this._pane = new GlassPane(this._root);
				this._root.insert_child_at_index(this._pane, 0);
			} catch {
				this._pane = null;
			}
		}
	}

	show(monitorIdx) {
		const workArea = Main.layoutManager.getWorkAreaForMonitor(monitorIdx);

		this._ensure(workArea);

		const dark = isDarkStyle();

		if (dark !== this._darkCache) {
			this._darkCache = dark;
			this._root.style_class = dark ? 'glass-tile-picker' : 'glass-tile-picker light';
		}

		if (this._visible && this._monitorIdx === monitorIdx) {
			return;
		}

		this._monitorIdx = monitorIdx;
		const [, natW] = this._root.get_preferred_width(-1);
		const x = Math.round(workArea.x + (workArea.width - natW) / 2);
		const y = Math.round(workArea.y + 10);

		this._root.set_position(x, y);
		this._root.visible = true;
		Main.layoutManager.uiGroup.set_child_above_sibling(this._root, null);
		this._visible = true;
		this._root.remove_all_transitions();

		if (motionAllowed()) {
			this._root.opacity = 0;
			this._root.translation_y = -18;
			this._root.ease({
				opacity: 255,
				translation_y: 0,
				duration: 150,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			});
		} else {
			this._root.opacity = 255;
			this._root.translation_y = 0;
		}
	}

	/**
	 * Hit-tests pointer coordinates against every zone cell in the top picker.
	 * Returns the hovered normalized zone `{ id, x, y, w, h, maximize? }` or null.
	 */
	updateHover(pointerX, pointerY) {
		if (!this._visible || !this._root) {
			return null;
		}

		let hit = null;

		for (const entry of this._zoneActors) {
			const [ax, ay] = entry.actor.get_transformed_position();
			const [aw, ah] = entry.actor.get_transformed_size();
			const inside = pointerX >= ax - 2 && pointerX <= ax + aw + 2
				&& pointerY >= ay - 2 && pointerY <= ay + ah + 2;

			if (inside && !hit) {
				hit = entry.zone;
				entry.actor.add_style_class_name('active');
			} else {
				entry.actor.remove_style_class_name('active');
			}
		}

		this._hoveredZone = hit;
		return hit;
	}

	/** Returns true if pointer is still inside or right above the picker bar (with hysteresis margin). */
	isPointerNear(pointerX, pointerY) {
		if (!this._visible || !this._root) {
			return false;
		}

		const [rx, ry] = this._root.get_transformed_position();
		const [rw, rh] = this._root.get_transformed_size();

		return pointerX >= rx - 36 && pointerX <= rx + rw + 36
			&& pointerY >= ry - 60 && pointerY <= ry + rh + 24;
	}

	hide(immediate = false) {
		if (!this._root || !this._visible) {
			return;
		}

		this._visible = false;
		this._hoveredZone = null;

		for (const entry of this._zoneActors) {
			entry.actor.remove_style_class_name('active');
		}

		this._root.remove_all_transitions();

		if (immediate || !motionAllowed()) {
			this._root.opacity = 0;
			this._root.translation_y = 0;
			this._root.visible = false;
			return;
		}

		this._root.ease({
			opacity: 0,
			translation_y: -14,
			duration: 110,
			mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			onStopped: () => {
				if (this._root && !this._visible) {
					this._root.visible = false;
					this._root.translation_y = 0;
				}
			},
		});
	}

	destroy() {
		this._visible = false;
		this._hoveredZone = null;
		this._zoneActors = [];
		this._builtPortrait = null;
		this._pane = null;
		this._root?.destroy();
		this._root = null;
	}
}

/**
 * Liquid Glass Tiling Popup: appears centered in the remaining free zone after tiling a window,
 * letting the user 1-click (or keyboard-pick) another open window to fill the remaining half/space.
 */
class TilingPopup {
	constructor({ onPick }) {
		this._onPick = onPick;
		this._overlay = null;
		this._card = null;
		this._pane = null;
		this._list = null;
		this._grab = null;
		this._open = false;
		this._items = [];
		this._selected = 0;
		this._targetRect = null;
		this._monitorIdx = 0;
	}

	get open() {
		return this._open;
	}

	_ensure() {
		if (this._overlay) {
			return;
		}

		this._overlay = new St.Widget({
			style_class: 'glass-tile-popup-backdrop',
			reactive: true,
			visible: false,
			x: 0,
			y: 0,
		});

		this._overlay.connect('button-press-event', (_actor, event) => {
			const [px, py] = event.get_coords();
			const [cx, cy] = this._card.get_transformed_position();
			const [cw, ch] = this._card.get_transformed_size();

			if (px < cx || px > cx + cw || py < cy || py > cy + ch) {
				this.close();
				return Clutter.EVENT_STOP;
			}

			return Clutter.EVENT_PROPAGATE;
		});

		this._overlay.connect('key-press-event', (_actor, event) => this._onKeyPress(event));

		this._card = new St.BoxLayout({
			style_class: isDarkStyle() ? 'glass-tile-popup' : 'glass-tile-popup light',
			orientation: Clutter.Orientation.VERTICAL,
			reactive: true,
		});

		const header = new St.BoxLayout({ style_class: 'glass-tile-popup-head' });

		header.add_child(new St.Icon({
			icon_name: 'view-grid-symbolic',
			icon_size: 15,
			y_align: Clutter.ActorAlign.CENTER,
		}));
		header.add_child(new St.Label({
			text: 'Snap window here',
			style_class: 'glass-tile-popup-title',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		}));
		header.add_child(new St.Label({
			text: 'Esc',
			style_class: 'glass-tile-popup-hint',
			y_align: Clutter.ActorAlign.CENTER,
		}));

		this._list = new St.BoxLayout({
			style_class: 'glass-tile-popup-list',
			x_align: Clutter.ActorAlign.CENTER,
		});

		this._card.add_child(header);
		this._card.add_child(this._list);
		this._overlay.add_child(this._card);

		Main.layoutManager.uiGroup.add_child(this._overlay);

		if (!St.Settings.get().high_contrast) {
			try {
				this._pane = new GlassPane(this._card);
				this._card.insert_child_at_index(this._pane, 0);
			} catch {
				this._pane = null;
			}
		}
	}

	show(candidates, targetRect, monitorIdx) {
		if (!candidates.length) {
			return;
		}

		this._ensure();
		this.close(true);

		this._card.style_class = isDarkStyle() ? 'glass-tile-popup' : 'glass-tile-popup light';
		this._overlay.set_size(global.screen_width, global.screen_height);
		this._targetRect = { ...targetRect };
		this._monitorIdx = monitorIdx;
		this._items = [];
		this._selected = 0;

		const tracker = Shell.WindowTracker.get_default();
		const shown = candidates.slice(0, 6);

		this._list.destroy_all_children();

		shown.forEach((win, idx) => {
			const app = tracker.get_window_app(win);
			const icon = app
				? app.create_icon_texture(42)
				: new St.Icon({ icon_name: 'application-x-executable-symbolic', icon_size: 42 });
			const rawTitle = (win.get_title() || app?.get_name() || 'Window').trim();
			const shortTitle = rawTitle.length > 18 ? `${rawTitle.slice(0, 17)}…` : rawTitle;

			const box = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, style_class: 'glass-tile-popup-item-box' });

			box.add_child(new St.Bin({ child: icon, x_align: Clutter.ActorAlign.CENTER }));
			box.add_child(new St.Label({
				text: shortTitle,
				style_class: 'glass-tile-popup-item-label',
				x_align: Clutter.ActorAlign.CENTER,
			}));

			const btn = new St.Button({
				style_class: idx === 0 ? 'glass-tile-popup-item selected' : 'glass-tile-popup-item',
				child: box,
				can_focus: true,
			});

			btn.connect('clicked', () => this._choose(idx));
			btn.connect('notify::hover', () => {
				if (btn.hover) {
					this._select(idx);
				}
			});
			this._list.add_child(btn);
			this._items.push({ win, btn });
		});

		this._overlay.visible = true;
		Main.layoutManager.uiGroup.set_child_above_sibling(this._overlay, null);

		const [, natW] = this._card.get_preferred_width(-1);
		const [, natH] = this._card.get_preferred_height(-1);
		const cardX = Math.round(targetRect.x + (targetRect.width - natW) / 2);
		const cardY = Math.round(targetRect.y + (targetRect.height - natH) / 2);

		this._card.set_position(
			Math.max(12, Math.min(cardX, global.screen_width - natW - 12)),
			Math.max(40, Math.min(cardY, global.screen_height - natH - 12))
		);

		this._open = true;

		try {
			this._grab = Main.pushModal(this._overlay, { actionMode: Shell.ActionMode.POPUP });
		} catch {
			this._grab = null;
		}

		global.stage.set_key_focus(this._overlay);
		this._card.remove_all_transitions();

		if (motionAllowed()) {
			this._card.set_pivot_point(0.5, 0.5);
			this._card.opacity = 0;
			this._card.scale_x = 0.92;
			this._card.scale_y = 0.92;
			this._card.ease({
				opacity: 255,
				scale_x: 1,
				scale_y: 1,
				duration: 150,
				mode: Clutter.AnimationMode.EASE_OUT_BACK,
			});
		} else {
			this._card.opacity = 255;
			this._card.scale_x = 1;
			this._card.scale_y = 1;
		}
	}

	_select(idx) {
		if (!this._items.length) {
			return;
		}

		this._selected = (idx + this._items.length) % this._items.length;
		this._items.forEach((entry, i) => {
			if (i === this._selected) {
				entry.btn.add_style_class_name('selected');
			} else {
				entry.btn.remove_style_class_name('selected');
			}
		});
	}

	_choose(idx) {
		const entry = this._items[idx];
		const rect = this._targetRect;
		const mon = this._monitorIdx;

		this.close(true);

		if (entry?.win && rect) {
			this._onPick?.(entry.win, rect, mon);
		}
	}

	_onKeyPress(event) {
		const sym = event.get_key_symbol();

		if (sym === Clutter.KEY_Escape) {
			this.close();
			return Clutter.EVENT_STOP;
		}

		if (sym === Clutter.KEY_Left || sym === Clutter.KEY_Up) {
			this._select(this._selected - 1);
			return Clutter.EVENT_STOP;
		}

		if (sym === Clutter.KEY_Right || sym === Clutter.KEY_Down || sym === Clutter.KEY_Tab) {
			this._select(this._selected + 1);
			return Clutter.EVENT_STOP;
		}

		if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_space) {
			this._choose(this._selected);
			return Clutter.EVENT_STOP;
		}

		if (sym >= Clutter.KEY_1 && sym <= Clutter.KEY_9) {
			const idx = sym - Clutter.KEY_1;

			if (idx < this._items.length) {
				this._choose(idx);
			}

			return Clutter.EVENT_STOP;
		}

		return Clutter.EVENT_STOP;
	}

	close(immediate = false) {
		if (this._grab) {
			try {
				Main.popModal(this._grab);
			} catch {}
			this._grab = null;
		}

		if (!this._overlay || !this._open) {
			return;
		}

		this._open = false;
		this._items = [];
		this._targetRect = null;
		this._card?.remove_all_transitions();

		if (immediate || !motionAllowed()) {
			this._overlay.visible = false;
			this._list?.destroy_all_children();
			return;
		}

		this._card.ease({
			opacity: 0,
			scale_x: 0.95,
			scale_y: 0.95,
			duration: 100,
			mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			onStopped: () => {
				if (this._overlay && !this._open) {
					this._overlay.visible = false;
					this._list?.destroy_all_children();
				}
			},
		});
	}

	destroy() {
		this.close(true);
		this._pane = null;
		this._card = null;
		this._list = null;
		this._overlay?.destroy();
		this._overlay = null;
	}
}

export class TilingAssistant {
	constructor(settings, _path, _locked, _hooks = null) {
		this._settings = settings;
		// windowId -> { zoneId, tiledRect, untiledRect, monitorIdx }
		this._states = new Map();
		// windowId -> Set<windowId>
		this._groups = new Map();
		this._boundKeys = [];
		this._overrides = null;

		this._dragWindow = null;
		this._dragSprite = null;
		this._dragPosId = 0;
		this._dragLaterId = 0;
		this._dragMonitorIdx = 0;
		this._lastMonitorIdx = 0;
		this._monitorGraceTimerId = 0;
		this._topHoldTimerId = 0;
		this._topHoldZoneId = null;
		this._pendingSnap = null;
		this._pendingSplit = null;
		this._dragStartedTiled = false;
		this._dragUntiledRect = null;
		this._dragStartPos = null;

		this._resizeWindow = null;
		this._resizeSizeId = 0;
		this._resizeBefore = null;
		this._resizeNeighbors = [];
		this._syncingResize = false;
		this._raisingGroup = false;
		this._popupTimerId = 0;

		this._preview = new SnapPreview();
		this._picker = new SnapLayoutPicker();
		this._popup = new TilingPopup({
			onPick: (win, rect, mon) => this._applyTileRect(win, rect, {
				monitorIdx: mon,
				zoneId: null,
				openPopup: false,
				partnerWindow: this._lastTiledWindow,
			}),
		});
		this._lastTiledWindow = null;

		this._overrides = new SystemOverrides(settings);
		this._bindKeybindings();
		this._connectDisplay();
		this._hookPanelDrag();
		this._exportDbus();
	}

	_gaps() {
		return {
			inner: Math.max(0, this._settings.get_int('tiling-window-gap')),
			outer: Math.max(0, this._settings.get_int('tiling-screen-gap')),
			maxWithGap: this._settings.get_boolean('tiling-maximize-with-gap'),
		};
	}

	_hookPanelDrag() {
		// Mirror Ubuntu TA: allow grabbing top-tiled windows by dragging down from the top bar.
		const orig = Main.panel._getDraggableWindowForPosition;

		if (typeof orig !== 'function') {
			return;
		}

		this._origPanelDraggable = orig;
		const self = this;

		Main.panel._getDraggableWindowForPosition = function (stageX) {
			const hit = orig.call(this, stageX);

			if (hit) {
				return hit;
			}

			const ws = global.workspace_manager.get_active_workspace();
			const stacked = global.display.sort_windows_by_stacking(ws.list_windows()).reverse();

			return stacked.find(w => {
				if (!w.is_on_primary_monitor() || !w.showing_on_its_workspace() || !self._states?.has(w.get_id())) {
					return false;
				}

				const rect = w.get_frame_rect();
				const workArea = w.get_work_area_current_monitor();

				return rect.y <= workArea.y + 28 && stageX > rect.x && stageX < rect.x + rect.width;
			}) ?? null;
		};
	}

	_bindKeybindings() {
		this._unbindKeybindings();

		for (const [key, actionName] of KEYBINDING_ACTIONS) {
			const accels = this._settings.get_strv(key).filter(s => typeof s === 'string' && s.trim());

			if (!accels.length) {
				continue;
			}

			const action = Main.wm.addKeybinding(
				key,
				this._settings,
				Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
				Shell.ActionMode.NORMAL,
				() => this._runKeyAction(actionName)
			);

			if (action !== Meta.KeyBindingAction.NONE) {
				this._boundKeys.push(key);
			}
		}
	}

	_unbindKeybindings() {
		for (const key of this._boundKeys) {
			try {
				Main.wm.removeKeybinding(key);
			} catch {}
		}

		this._boundKeys = [];
	}

	_connectDisplay() {
		for (const win of global.display.list_all_windows()) {
			this._watchWindow(win);
		}

		global.display.connectObject(
			'window-created', (_display, win) => this._watchWindow(win),
			'grab-op-begin', (_display, win, rawOp, sprite) => this._onGrabBegin(win, rawOp, sprite),
			'grab-op-end', (_display, win, rawOp) => this._onGrabEnd(win, rawOp),
			'notify::focus-window', () => this._onFocusChanged(),
			this
		);
	}

	_watchWindow(win) {
		if (!win) {
			return;
		}

		const id = win.get_id();

		win.connectObject('unmanaging', () => {
			win.disconnectObject(this);

			if (this._dragWindow === win) {
				this._cleanupDrag();
			}

			if (this._resizeWindow === win) {
				this._cleanupResize();
			}

			if (this._lastTiledWindow === win) {
				this._lastTiledWindow = null;
			}

			this._removeWindowState(id);
		}, this);
	}

	_removeWindowState(id) {
		this._states.delete(id);
		const group = this._groups.get(id);

		if (group) {
			for (const peerId of group) {
				this._groups.get(peerId)?.delete(id);
			}

			this._groups.delete(id);
		}
	}

	_setTileGroup(windowIds) {
		const unique = [...new Set(windowIds)].filter(id => this._states.has(id));

		if (unique.length < 2) {
			return;
		}

		for (const id of unique) {
			this._groups.set(id, new Set(unique));
		}
	}

	_getWindowById(id) {
		return global.display.list_all_windows().find(w => w.get_id() === id) ?? null;
	}

	_tiledWindowsOnActive(excludeId = -1, monitorIdx = null) {
		const activeWs = global.workspace_manager.get_active_workspace();
		const windows = activeWs.list_windows();
		const out = [];

		for (const w of windows) {
			const id = w.get_id();

			if (id === excludeId || w.minimized || !w.showing_on_its_workspace()) {
				continue;
			}

			const state = this._states.get(id);

			if (!state || state.zoneId === 'maximize') {
				continue;
			}

			if (monitorIdx !== null && w.get_monitor() !== monitorIdx) {
				continue;
			}

			out.push({ win: w, id, state, rect: frameToObj(w.get_frame_rect()) });
		}

		return out;
	}

	_onFocusChanged() {
		if (this._raisingGroup || !this._settings.get_boolean('tiling-raise-group')) {
			return;
		}

		const focused = global.display.focus_window;

		if (!focused) {
			return;
		}

		const id = focused.get_id();
		const group = this._groups.get(id);

		if (!group || group.size < 2) {
			return;
		}

		this._raisingGroup = true;

		try {
			for (const peerId of group) {
				if (peerId === id) {
					continue;
				}

				const peer = this._getWindowById(peerId);

				if (peer && !peer.minimized && peer.showing_on_its_workspace()) {
					peer.raise();
				}
			}

			focused.raise();
		} finally {
			this._raisingGroup = false;
		}
	}

	_pointerCoords(sprite) {
		const coords = sprite?.get_coords?.();

		if (coords) {
			return [coords.x, coords.y];
		}

		const [px, py] = global.get_pointer();

		return [px, py];
	}

	_onGrabBegin(win, rawOp, sprite) {
		const op = rawOp & ~1024; // strip META_GRAB_OP_WINDOW_FLAG_UNCONSTRAINED

		if (!isTileableWindow(win)) {
			return;
		}

		this._popup.close(true);

		if (MOVE_OPS.has(op)) {
			this._startMoveGrab(win, sprite);
		} else if (RESIZE_OPS.has(op)) {
			this._startResizeGrab(win);
		}
	}

	_onGrabEnd(win, rawOp) {
		const op = rawOp & ~1024;

		if (this._dragWindow && (win === this._dragWindow || MOVE_OPS.has(op))) {
			this._finishMoveGrab();
		}

		if (this._resizeWindow && (win === this._resizeWindow || RESIZE_OPS.has(op))) {
			this._finishResizeGrab();
		}
	}

	_startMoveGrab(win, sprite) {
		this._cleanupDrag();
		this._dragWindow = win;
		this._dragSprite = sprite ?? null;
		this._pendingSnap = null;
		this._pendingSplit = null;
		this._dragMonitorIdx = global.display.get_current_monitor();
		this._lastMonitorIdx = this._dragMonitorIdx;

		const id = win.get_id();
		const state = this._states.get(id);

		this._dragStartedTiled = Boolean(state);
		this._dragUntiledRect = state?.untiledRect ? { ...state.untiledRect } : null;
		this._dragStartPos = this._pointerCoords(sprite);

		// Coalesce high-frequency mouse moves to at most 1 evaluation per frame (BEFORE_REDRAW).
		this._dragPosId = win.connect('position-changed', () => this._queueDragUpdate());
	}

	_queueDragUpdate() {
		if (this._dragLaterId || !this._dragWindow) {
			return;
		}

		this._dragLaterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
			this._dragLaterId = 0;
			this._onDragging();
			return GLib.SOURCE_REMOVE;
		});
	}

	_clearTopHoldTimer() {
		if (this._topHoldTimerId) {
			GLib.source_remove(this._topHoldTimerId);
			this._topHoldTimerId = 0;
		}

		this._topHoldZoneId = null;
	}

	_clearMonitorGraceTimer() {
		if (this._monitorGraceTimerId) {
			GLib.source_remove(this._monitorGraceTimerId);
			this._monitorGraceTimerId = 0;
		}
	}

	_resolveDragMonitor() {
		const curr = global.display.get_current_monitor();

		if (curr !== this._lastMonitorIdx) {
			// Ubuntu TA 150ms monitor-switch grace period so edge snapping works cleanly across dual monitors.
			this._lastMonitorIdx = curr;
			this._clearMonitorGraceTimer();
			this._monitorGraceTimerId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, MONITOR_GRACE_MS, () => {
				this._monitorGraceTimerId = 0;
				this._dragMonitorIdx = global.display.get_current_monitor();

				if (this._dragWindow) {
					this._queueDragUpdate();
				}
			});
		}

		return this._dragMonitorIdx;
	}

	_onDragging() {
		const win = this._dragWindow;

		if (!win) {
			return;
		}

		const [px, py] = this._pointerCoords(this._dragSprite);
		const [, , mods] = global.get_pointer();
		// Support both Ctrl (Ubuntu TA default) and Shift for adaptive tiling.
		const adaptiveHeld = Boolean(mods & (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.SHIFT_MASK));
		const monitorIdx = this._resolveDragMonitor();
		const workArea = Main.layoutManager.getWorkAreaForMonitor(monitorIdx);
		const { inner, outer, maxWithGap } = this._gaps();
		const pickerEnabled = this._settings.get_boolean('tiling-layout-picker');

		// Ubuntu TA untile restore: once dragged >12px away from a tiled spot, restore pre-tiled size cleanly.
		if (this._dragStartedTiled && this._dragStartPos) {
			const dist = Math.hypot(px - this._dragStartPos[0], py - this._dragStartPos[1]);

			if (dist > 12) {
				this._dragStartedTiled = false;
				this._removeWindowState(win.get_id());

				if (this._dragUntiledRect) {
					const r = this._dragUntiledRect;
					const newX = Math.round(px - r.width / 2);
					const newY = Math.round(Math.max(workArea.y, py - 18));

					this._dragUntiledRect = null;
					win.move_resize_frame(true, newX, newY, r.width, r.height);
				}
			}
		}

		// 1. If Top-Edge Layout Picker is visible and pointer is inside/near it, hit-test its zones.
		if (this._picker.visible) {
			if (this._picker.isPointerNear(px, py)) {
				this._clearTopHoldTimer();
				const hovered = this._picker.updateHover(px, py);

				if (hovered) {
					const rect = computeZoneRect(workArea, hovered, inner, outer, maxWithGap);

					this._pendingSnap = { rect, zoneId: hovered.id, monitorIdx };
					this._pendingSplit = null;
					this._preview.show(rect, win);
					return;
				}
			} else {
				this._picker.hide();
			}
		}

		// 2. Adaptive Tiling mode (Ctrl or Shift while dragging): fill free space or split existing tile.
		if (adaptiveHeld) {
			this._clearTopHoldTimer();
			const tiled = this._tiledWindowsOnActive(win.get_id(), monitorIdx)
				.map(t => ({ id: t.id, ...t.rect }));
			const adaptive = detectAdaptiveSnap(px, py, workArea, tiled, inner, outer);

			if (adaptive) {
				this._pendingSnap = { rect: adaptive.rect, zoneId: null, monitorIdx };
				this._pendingSplit = adaptive.splitTarget;
				this._preview.show(adaptive.rect, win);
				return;
			}
		}

		// 3. Edge & corner snap detection (Ubuntu TA behavior: landscape + portrait top/bottom split).
		const winFrame = frameToObj(win.get_frame_rect());
		const edge = detectEdgeSnap(px, py, workArea, 18, 0.16, pickerEnabled, winFrame);

		if (edge) {
			if (edge.pickerTrigger && pickerEnabled) {
				this._picker.show(monitorIdx);
			}

			// If already holding at top edge and toggled to holdZoneId, keep that toggled zone.
			if (edge.holdZoneId && this._topHoldZoneId === edge.holdZoneId) {
				const heldRect = computeZoneRect(workArea, ZONE_DEFS[edge.holdZoneId], inner, outer, maxWithGap);

				this._pendingSnap = { rect: heldRect, zoneId: edge.holdZoneId, monitorIdx };
				this._pendingSplit = null;
				this._preview.show(heldRect, win);
				return;
			}

			const zone = ZONE_DEFS[edge.zoneId];
			const rect = computeZoneRect(workArea, zone, inner, outer, maxWithGap);

			this._pendingSnap = { rect, zoneId: edge.zoneId, monitorIdx };
			this._pendingSplit = null;
			this._preview.show(rect, win);

			// Ubuntu TA 600ms top-edge hold toggle (Maximize <-> Top Half on landscape/portrait).
			if (edge.holdZoneId && !edge.pickerTrigger) {
				if (!this._topHoldTimerId) {
					const targetHoldId = edge.holdZoneId;

					this._topHoldTimerId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, TOP_HOLD_TOGGLE_MS, () => {
						this._topHoldTimerId = 0;

						if (!this._dragWindow || !this._preview.visible) {
							return;
						}

						this._topHoldZoneId = targetHoldId;
						const holdArea = Main.layoutManager.getWorkAreaForMonitor(this._dragMonitorIdx);
						const g = this._gaps();
						const altRect = computeZoneRect(holdArea, ZONE_DEFS[targetHoldId], g.inner, g.outer, g.maxWithGap);

						this._pendingSnap = { rect: altRect, zoneId: targetHoldId, monitorIdx: this._dragMonitorIdx };
						this._preview.show(altRect, this._dragWindow);
					});
				}
			} else {
				this._clearTopHoldTimer();
			}
		} else {
			this._clearTopHoldTimer();
			this._pendingSnap = null;
			this._pendingSplit = null;
			this._preview.hide();
		}
	}

	_finishMoveGrab() {
		const win = this._dragWindow;
		const snap = this._pendingSnap;
		const split = this._pendingSplit;

		this._cleanupDrag();

		if (!win) {
			return;
		}

		if (snap) {
			let partner = null;

			if (split) {
				const targetWin = this._getWindowById(split.id);

				if (targetWin) {
					this._applyTileRect(targetWin, split.rect, {
						monitorIdx: snap.monitorIdx,
						zoneId: null,
						openPopup: false,
					});
					partner = targetWin;
				}
			}

			this._applyTileRect(win, snap.rect, {
				monitorIdx: snap.monitorIdx,
				zoneId: snap.zoneId,
				openPopup: !split && snap.zoneId !== 'maximize',
				partnerWindow: partner,
			});
		}
	}

	_cleanupDrag() {
		if (this._dragLaterId) {
			global.compositor.get_laters().remove(this._dragLaterId);
			this._dragLaterId = 0;
		}

		this._clearMonitorGraceTimer();
		this._clearTopHoldTimer();

		if (this._dragWindow && this._dragPosId) {
			try {
				this._dragWindow.disconnect(this._dragPosId);
			} catch {}
		}

		this._dragPosId = 0;
		this._dragWindow = null;
		this._dragSprite = null;
		this._pendingSnap = null;
		this._pendingSplit = null;
		this._dragStartedTiled = false;
		this._dragUntiledRect = null;
		this._dragStartPos = null;
		this._preview.hide();
		this._picker.hide();
	}

	_startResizeGrab(win) {
		this._cleanupResize();
		const id = win.get_id();

		if (!this._states.has(id)) {
			return;
		}

		const monitorIdx = win.get_monitor();
		const neighbors = this._tiledWindowsOnActive(id, monitorIdx)
			.map(t => ({ id: t.id, win: t.win, rect: t.rect }));

		if (!neighbors.length) {
			return;
		}

		this._resizeWindow = win;
		this._resizeBefore = frameToObj(win.get_frame_rect());
		this._resizeNeighbors = neighbors;
		this._resizeSizeId = win.connect('size-changed', () => this._onResizing());
	}

	_onResizing() {
		if (this._syncingResize || !this._resizeWindow || !this._resizeBefore) {
			return;
		}

		const after = frameToObj(this._resizeWindow.get_frame_rect());
		const { inner } = this._gaps();
		const updates = computeSyncedNeighborResize(this._resizeBefore, after, this._resizeNeighbors, inner);

		if (!updates.length) {
			return;
		}

		this._syncingResize = true;

		try {
			for (const upd of updates) {
				const entry = this._resizeNeighbors.find(n => n.id === upd.id);

				if (!entry?.win) {
					continue;
				}

				entry.win.move_resize_frame(true, upd.rect.x, upd.rect.y, upd.rect.width, upd.rect.height);
				const st = this._states.get(upd.id);

				if (st) {
					st.tiledRect = { ...upd.rect };
				}
			}

			const selfState = this._states.get(this._resizeWindow.get_id());

			if (selfState) {
				selfState.tiledRect = { ...after };
			}
		} finally {
			this._syncingResize = false;
		}
	}

	_finishResizeGrab() {
		const win = this._resizeWindow;

		if (win) {
			const st = this._states.get(win.get_id());

			if (st) {
				st.tiledRect = frameToObj(win.get_frame_rect());
			}
		}

		this._cleanupResize();
	}

	_cleanupResize() {
		if (this._resizeWindow && this._resizeSizeId) {
			try {
				this._resizeWindow.disconnect(this._resizeSizeId);
			} catch {}
		}

		this._resizeSizeId = 0;
		this._resizeWindow = null;
		this._resizeBefore = null;
		this._resizeNeighbors = [];
	}

	_runKeyAction(actionName) {
		const win = global.display.focus_window;

		if (!isTileableWindow(win)) {
			return;
		}

		this._popup.close(true);

		if (actionName === 'center') {
			this.centerWindow(win);
			return;
		}

		if (actionName.startsWith('cycle-')) {
			const dir = actionName.slice(6);
			const state = this._states.get(win.get_id());
			const currentZone = win.is_maximized() ? 'maximize' : state?.zoneId ?? null;
			const workArea = Main.layoutManager.getWorkAreaForMonitor(win.get_monitor());
			const nextZone = nextCycleZone(currentZone, dir, isPortraitWorkArea(workArea));

			if (nextZone === 'restore') {
				this.restoreWindow(win);
			} else if (nextZone && ZONE_DEFS[nextZone]) {
				this.tileWindowToZone(win, nextZone, true);
			}

			return;
		}

		if (ZONE_DEFS[actionName]) {
			this.tileWindowToZone(win, actionName, true);
		}
	}

	tileWindowToZone(win, zoneId, openPopup = true) {
		const zone = ZONE_DEFS[zoneId];

		if (!isTileableWindow(win) || !zone) {
			return false;
		}

		const monitorIdx = win.get_monitor();
		const workArea = Main.layoutManager.getWorkAreaForMonitor(monitorIdx);
		const { inner, outer, maxWithGap } = this._gaps();
		const rect = computeZoneRect(workArea, zone, inner, outer, maxWithGap);

		this._applyTileRect(win, rect, {
			monitorIdx,
			zoneId,
			openPopup: openPopup && zoneId !== 'maximize',
		});
		return true;
	}

	centerWindow(win) {
		if (!isTileableWindow(win)) {
			return false;
		}

		const monitorIdx = win.get_monitor();
		const workArea = Main.layoutManager.getWorkAreaForMonitor(monitorIdx);
		const rect = computeCenterRect(workArea);

		if (win.get_maximize_flags() !== Meta.MaximizeFlags.NONE) {
			win.unmaximize();
		}

		this._removeWindowState(win.get_id());
		win.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
		return true;
	}

	restoreWindow(win) {
		if (!isTileableWindow(win)) {
			return false;
		}

		const id = win.get_id();
		const state = this._states.get(id);

		if (win.get_maximize_flags() !== Meta.MaximizeFlags.NONE) {
			win.unmaximize();
		}

		if (state?.untiledRect) {
			const r = state.untiledRect;

			this._removeWindowState(id);
			win.move_resize_frame(true, r.x, r.y, r.width, r.height);
			return true;
		}

		this._removeWindowState(id);
		return true;
	}

	_applyTileRect(win, rect, { monitorIdx, zoneId = null, openPopup = false, partnerWindow = null } = {}) {
		const id = win.get_id();
		const prev = this._states.get(id);
		const untiledRect = prev?.untiledRect
			?? (win.get_maximize_flags() === Meta.MaximizeFlags.NONE ? frameToObj(win.get_frame_rect()) : null);

		if (rect.maximize) {
			win.maximize();
		} else {
			if (win.get_maximize_flags() !== Meta.MaximizeFlags.NONE) {
				win.unmaximize();
			}

			win.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
		}

		this._states.set(id, {
			zoneId: rect.maximize ? 'maximize' : zoneId,
			tiledRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
			untiledRect,
			monitorIdx,
		});

		this._lastTiledWindow = win;

		const peers = this._tiledWindowsOnActive(id, monitorIdx).map(t => t.id);

		if (partnerWindow) {
			peers.push(partnerWindow.get_id());
		}

		if (peers.length > 0 && !rect.maximize) {
			this._setTileGroup([id, ...peers]);
		}

		if (openPopup && this._settings.get_boolean('tiling-popup') && !rect.maximize) {
			this._scheduleTilingPopup(win, monitorIdx);
		}
	}

	_scheduleTilingPopup(justTiledWin, monitorIdx) {
		if (this._popupTimerId) {
			GLib.source_remove(this._popupTimerId);
			this._popupTimerId = 0;
		}

		this._popupTimerId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 80, () => {
			this._popupTimerId = 0;
			this._maybeOpenTilingPopup(justTiledWin, monitorIdx);
		});
	}

	_maybeOpenTilingPopup(justTiledWin, monitorIdx) {
		const workArea = Main.layoutManager.getWorkAreaForMonitor(monitorIdx);
		const { inner, outer } = this._gaps();
		const tiled = this._tiledWindowsOnActive(-1, monitorIdx);
		const tiledIds = new Set(tiled.map(t => t.id));
		const freeRect = computeFreeRect(workArea, tiled.map(t => t.rect), inner, outer);

		if (!freeRect) {
			return false;
		}

		const activeWs = global.workspace_manager.get_active_workspace();
		const stacked = global.display.sort_windows_by_stacking(activeWs.list_windows()).reverse();
		const candidates = stacked.filter(w => {
			if (!isTileableWindow(w) || w.minimized || !w.showing_on_its_workspace()) {
				return false;
			}

			if (w === justTiledWin || tiledIds.has(w.get_id())) {
				return false;
			}

			return true;
		});

		if (!candidates.length) {
			return false;
		}

		this._popup.show(candidates, freeRect, monitorIdx);
		return true;
	}

	getState() {
		return {
			tiledCount: this._states.size,
			groupCount: this._groups.size,
			previewVisible: this._preview.visible,
			pickerVisible: this._picker.visible,
			popupOpen: this._popup.open,
			tiledIds: [...this._states.keys()],
		};
	}

	_exportDbus() {
		try {
			const service = {
				TileFocused: zoneId => {
					const win = global.display.focus_window;

					if (win) {
						this.tileWindowToZone(win, zoneId, false);
					}
				},
				CenterFocused: () => {
					const win = global.display.focus_window;

					if (win) {
						this.centerWindow(win);
					}
				},
				RestoreFocused: () => {
					const win = global.display.focus_window;

					if (win) {
						this.restoreWindow(win);
					}
				},
				ShowPreview: (x, y, w, h) => this._preview.show({ x, y, width: w, height: h }),
				HidePreview: () => this._preview.hide(true),
				ShowLayoutPicker: () => this._picker.show(Main.layoutManager.primaryIndex),
				HideLayoutPicker: () => this._picker.hide(true),
				OpenTilingPopup: () => {
					const win = global.display.focus_window;
					const mon = win?.get_monitor?.() >= 0 ? win.get_monitor() : Main.layoutManager.primaryIndex;

					this._maybeOpenTilingPopup(win, mon);
				},
				CloseTilingPopup: () => this._popup.close(true),
				GetState: () => JSON.stringify(this.getState()),
			};

			this._dbus = Gio.DBusExportedObject.wrapJSObject(DBUS_IFACE, service);
			this._dbus.export(Gio.DBus.session, DBUS_PATH);
		} catch (error) {
			console.warn(`glass-surfaces: Tiling D-Bus export failed: ${error.message}`);
			this._dbus = null;
		}
	}

	destroy() {
		if (this._popupTimerId) {
			GLib.source_remove(this._popupTimerId);
			this._popupTimerId = 0;
		}

		if (this._origPanelDraggable) {
			Main.panel._getDraggableWindowForPosition = this._origPanelDraggable;
			this._origPanelDraggable = null;
		}

		if (this._dbus) {
			try {
				this._dbus.unexport();
			} catch {}
			this._dbus = null;
		}

		this._cleanupDrag();
		this._cleanupResize();
		this._unbindKeybindings();

		global.display.disconnectObject(this);

		for (const win of global.display.list_all_windows()) {
			win.disconnectObject(this);
		}

		this._preview?.destroy();
		this._preview = null;
		this._picker?.destroy();
		this._picker = null;
		this._popup?.destroy();
		this._popup = null;

		this._overrides?.destroy();
		this._overrides = null;

		this._states.clear();
		this._groups.clear();
		this._lastTiledWindow = null;
		this._settings = null;
	}
}
