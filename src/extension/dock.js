import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Dash from 'resource:///org/gnome/shell/ui/dash.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { DownloadsItem, DriveItem, TrashItem, sharpIcon } from './dockItems.js';
import { Spring, bell, wave } from './liquid.js';

const ICON_SIZES = [56, 48, 40, 32, 24]; // to fall back on when the chosen one does not fit
const MAX_WIDTH = 0.9; // of the monitor
const REACH = 2.4; // icons to each side of the pointer that grow along
const DROP_RISE = 13;
const DROP_SIZE = 0.66; // of an icon

const EDGE_SIZE = 2;
const EDGE_DWELL = 180;
const CHECK_DELAY = 150;

const COVERING_TYPES = [
	Meta.WindowType.NORMAL,
	Meta.WindowType.DIALOG,
	Meta.WindowType.MODAL_DIALOG,
	Meta.WindowType.UTILITY,
];

/**
 * The Shell's own dash (favorites, running apps, menus, drag and drop), floating on the desktop
 * as liquid glass. The overview keeps the built-in dash, so this one leaves while it is open.
 */
export const LiquidDock = GObject.registerClass(
	class GlassSurfacesDock extends Dash.Dash {
		/** @param {Gio.Settings} settings read once: the extension makes a new dock when they change */
		_init(settings) {
			this._settings = settings;
			this._grow = settings.get_int('magnification') / 100;
			this._springs = {
				shown: new Spring(0, 260, 0.72),
				focus: new Spring(0, 220, 1),
				dropX: new Spring(0, 240, 0.62),
				dropRise: new Spring(-DROP_RISE, 320, 0.42),
				dropSize: new Spring(0, 260, 0.6),
			};
			this._pane = null;
			this._pointer = 0;
			this._menuOpen = false;
			this._dragging = false;
			this._peek = false;
			this._inOverview = Main.overview.visible;
			this._wanted = false;

			super._init();

			this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
			// The stock dash is painted offscreen and clipped, which would cut grown icons off.
			this.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
			this._box.clip_to_allocation = false;
			this.track_hover = true;
			this.x_expand = true;
			this.y_expand = true;
			this.x_align = Clutter.ActorAlign.CENTER;
			this.y_align = Clutter.ActorAlign.END;
			this.visible = false;

			this._addPlaces();
			this._setUpAppsButton();
			this._addToScreen();
			this._watch();
			this._watchDrives();

			this.connect('destroy', () => this._onDestroy());
			this._queueCheck();
		}

		/** Room the glass needs around the resting dock for its growth, the drop and the shadow. */
		get glassMargin() {
			return Math.ceil(this._settings.get_int('icon-size') * 1.3 * this._grow * REACH) + 40;
		}

		/** @param {?GlassPane} pane glass to shape; without one the dock stays still and solid */
		setPane(pane) {
			this._pane = pane;
			pane?.connect('destroy', () => (this._pane = null));
			this._wake();
		}

		// ---- content ----

		_addPlaces() {
			const downloads = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD);

			this._places = [];

			if (downloads && this._settings.get_boolean('show-downloads')) {
				this._addPlace(new DownloadsItem(downloads, this._grow));
			}

			if (this._settings.get_boolean('show-trash')) {
				this._addPlace(new TrashItem(this._grow));
			}
		}

		_addPlace(item, index = this._places.length) {
			this._dashContainer.insert_child_below(item, this._places[index] ?? this._showAppsIcon);
			this._places.splice(index, 0, item);
			item.icon.setIconSize(this.iconSize);
			item.show(false);
			item.connect('menu-state-changed', (_item, opened) => this._itemMenuStateChanged(item, opened));
			this._hookUpLabel(item);
		}

		_watchDrives() {
			if (!this._settings.get_boolean('show-drives')) {
				return;
			}

			this._volumes = Gio.VolumeMonitor.get();
			this._volumes.connectObject(
				'mount-added', () => this._syncDrives(),
				'mount-removed', () => this._syncDrives(),
				this._root);
			this._syncDrives();
		}

		_syncDrives() {
			// Holds the mounts of gvfs and the document portal, which are no drives.
			const internal = Gio.File.new_for_path(GLib.get_user_runtime_dir());
			const mounts = new Map(this._volumes.get_mounts()
				.filter(mount => !mount.is_shadowed() && !mount.get_root().has_prefix(internal))
				.map(mount => [mount.get_root().get_uri(), mount]));

			for (const item of this._places.filter(place => place instanceof DriveItem)) {
				if (!mounts.delete(item.uri)) {
					this._places.splice(this._places.indexOf(item), 1);
					item.destroy();
				}
			}

			// Drives go right before the Trash.
			for (const mount of mounts.values()) {
				const item = new DriveItem(mount, this._grow);
				const trash = this._places.findIndex(place => place instanceof TrashItem);

				this._addPlace(item, trash === -1 ? this._places.length : trash);
				this._motion(item).scale.value = 0;
			}

			this._adjustIconSize();
		}

		// ---- badges ----

		_watchNotifications() {
			const sync = () => this._box.get_children().forEach(item => this._syncBadge(item));
			const track = source => {
				source.connectObject('notify::count', sync, this._root);
				sync();
			};

			Main.messageTray.connectObject(
				'source-added', (_tray, source) => track(source),
				'source-removed', sync,
				this._root);
			Main.messageTray.getSources().forEach(track);
		}

		_syncBadge(item) {
			const app = item.child?.app;

			if (!app || !this._settings.get_boolean('show-badges')) {
				return;
			}

			// The two notification services of the Shell name their app differently.
			const count = Main.messageTray.getSources()
				.filter(source => (source.app ?? source._app)?.get_id() === app.get_id())
				.reduce((sum, source) => sum + source.count, 0);

			if (!item._badge) {
				item._badge = new St.Label({
					style_class: 'dock-badge',
					x_expand: true, x_align: Clutter.ActorAlign.END,
					y_expand: true, y_align: Clutter.ActorAlign.START,
				});
				item.child._iconContainer.add_child(item._badge);
			}

			item._badge.text = count > 99 ? '99+' : `${count}`;
			item._badge.visible = count > 0;
		}

		_setUpAppsButton() {
			this.showAppsButton.toggle_mode = false;
			this.showAppsButton.connect('clicked', () => Main.overview.showApps());
		}

		_createAppItem(app) {
			const item = super._createAppItem(app);
			const { icon } = item.child;

			icon.createIcon = size => sharpIcon(size, this._grow, big => app.create_icon_texture(big));
			icon.update();
			// New apps well up out of the glass.
			this._motion(item).scale.value = 0;
			this._syncBadge(item);
			this._wake();

			return item;
		}

		_hookUpLabel(item, appIcon) {
			super._hookUpLabel(item, appIcon);
			item.child.connect('clicked', () => this._splash(item));
		}

		_itemMenuStateChanged(item, opened) {
			super._itemMenuStateChanged(item, opened);
			this._menuOpen = opened;

			if (opened) {
				// The keyboard opens menus too, with the pointer anywhere.
				this._pointer = this._row().find(entry => entry.item === item)?.center ?? this._pointer;
			}

			this._wake();
			this._queueCheck();
		}

		// The stock version picks a size for the height the overview has to spare.
		_adjustIconSize() {
			const items = [
				...this._box.get_children().filter(item => item.child?._delegate?.icon && !item.animatingOut),
				...this._places ?? [],
				this._showAppsIcon,
			];
			const largest = this._settings.get_int('icon-size');
			const room = Main.layoutManager.primaryMonitor.width * MAX_WIDTH / this._scale;
			const size = [largest, ...ICON_SIZES.filter(candidate => candidate < largest)]
				.find(candidate => items.length * candidate * 1.35 <= room) ?? Math.min(largest, ICON_SIZES.at(-1));

			if (size !== this.iconSize) {
				this.iconSize = size;
				this.emit('icon-size-changed');
			}

			items.forEach(item => (item.icon ?? item.child._delegate.icon).setIconSize(size));
			this._separator?.set_height(size * this._scale);
			this._wake();
		}

		// ---- place on screen ----

		_addToScreen() {
			const monitor = Main.layoutManager.primaryMonitor;
			const width = Math.round(monitor.width / 2);

			// shortcut: this strip also takes clicks on the last pixels below a maximized window,
			// use a pressure barrier if that gets in the way
			this._edge = new St.Widget({
				reactive: true, track_hover: true,
				x: monitor.x + Math.round((monitor.width - width) / 2), width,
				y: monitor.y + monitor.height - EDGE_SIZE, height: EDGE_SIZE,
			});
			this._root = new St.Widget({
				style_class: 'liquid-dock',
				layout_manager: new Clutter.BinLayout(),
				x: monitor.x, width: monitor.width,
				y: monitor.y + monitor.height - 200 * this._scale, height: 200 * this._scale,
			});
			this._root.add_child(this);
			Main.layoutManager.addChrome(this._edge, {trackFullscreen: true});
			Main.layoutManager.addChrome(this._root, {trackFullscreen: true});
		}

		_watch() {
			const check = () => this._queueCheck();
			const setDragging = dragging => {
				this._dragging = dragging;
				this._wake();
				this._queueCheck();
			};
			const setOverview = open => {
				this._inOverview = open;
				this._check();
			};

			this._edge.connect('notify::hover', () => this._onEdgeHover());
			this.connect('notify::hover', () => {
				this._wake();
				this._queueCheck();
			});
			this.connect('captured-event', (_actor, event) => {
				if (event.type() === Clutter.EventType.MOTION) {
					this._wake();
				}

				return Clutter.EVENT_PROPAGATE;
			});
			this.connect('notify::allocation', () => this._wake());
			this.connect('notify::mapped', () => this._wake());

			this._timeline = new Clutter.Timeline({
				actor: Main.layoutManager.uiGroup, duration: 1000, repeat_count: -1,
			});
			this._timeline.connect('new-frame', () => this._tick(this._timeline.get_delta() / 1000));

			Main.overview.connectObject(
				'showing', () => setOverview(true),
				'hidden', () => setOverview(false),
				'item-drag-begin', () => setDragging(true),
				'item-drag-end', () => setDragging(false),
				'item-drag-cancelled', () => setDragging(false),
				this._root);
			global.display.connectObject(
				'restacked', check,
				'notify::focus-window', () => this._watchFocus(),
				this._root);
			global.workspace_manager.connectObject('active-workspace-changed', check, this._root);
			global.window_manager.connectObject(
				'minimize', check, 'unminimize', check, 'size-changed', check, 'map', check, 'destroy', check,
				this._root);
			this._watchFocus();
			this._watchNotifications();
		}

		// Only the focused window gets moved around by hand.
		_watchFocus() {
			const check = () => this._queueCheck();

			this._focus?.disconnectObject(this._root);
			this._focus = global.display.focus_window;
			this._focus?.connectObject(
				'position-changed', check, 'size-changed', check,
				'unmanaged', () => (this._focus = null),
				this._root);
			check();
		}

		_onEdgeHover() {
			if (this._dwellId) {
				GLib.source_remove(this._dwellId);
				this._dwellId = 0;
			}

			if (this._edge.hover) {
				this._dwellId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, EDGE_DWELL, () => {
					this._dwellId = 0;
					this._peek = true;
					this._check();
				});
			}

			this._queueCheck();
		}

		_isCovered() {
			const height = this.get_preferred_height(-1)[1];
			const width = this.get_preferred_width(-1)[1];
			const monitor = Main.layoutManager.primaryMonitor;
			const dock = new Mtk.Rectangle({
				x: Math.round(monitor.x + (monitor.width - width) / 2), width: Math.round(width),
				y: Math.round(monitor.y + monitor.height - height), height: Math.round(height),
			});
			const workspace = global.workspace_manager.get_active_workspace();

			return global.get_window_actors().some(({ meta_window: window }) =>
				window && COVERING_TYPES.includes(window.window_type) &&
				window.located_on_workspace(workspace) && window.showing_on_its_workspace() &&
				window.get_frame_rect().overlap(dock));
		}

		_queueCheck() {
			this._checkId ||= GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, CHECK_DELAY, () => {
				this._checkId = 0;
				this._check();
			});
		}

		_check() {
			const held = this.hover || this._menuOpen || this._dragging;

			this._peek &&= held || this._edge.hover;

			const wanted = !this._inOverview && (held || this._peek || !this._isCovered());

			if (wanted !== this._wanted) {
				this._wanted = wanted;

				if (wanted) {
					this.visible = true;
				}

				this._wake();
			}
		}

		// ---- motion ----

		_motion(item) {
			item._liquid ??= {
				scale: new Spring(1, 420, 0.58),
				jump: new Spring(0, 380, 0.4),
			};

			return item._liquid;
		}

		_splash(item) {
			this._motion(item).jump.velocity = -330 * this._scale;
			this._springs.dropRise.velocity = -260;
			this._springs.dropSize.velocity = 5;
			this._wake();
		}

		_wake() {
			if (this._timeline && !this._timeline.is_playing()) {
				this._timeline.start();
			}
		}

		_tick(seconds) {
			if (!this.mapped) {
				// Mapping wakes the dock again.
				this._timeline.stop();
				return;
			}

			if (!this._background.has_allocation()) {
				// Laid out by the next frame, and not always with a signal: the box may be the same as before.
				return;
			}

			const settings = St.Settings.get();
			const still = !settings.enable_animations || settings.reduced_motion === St.ReducedMotion.REDUCE;
			const liquid = this._pane && !still;
			const { shown, focus, dropX, dropRise, dropSize } = this._springs;
			const follows = liquid && this._wanted && !this._dragging && (this.hover || this._menuOpen);

			if (follows && !this._menuOpen) {
				this._pointer = global.get_pointer()[0] - this.get_transformed_position()[0];
			}

			const row = this._row();
			const glass = this._background.allocation;
			const middle = (glass.x1 + glass.x2) / 2;
			const half = (glass.x2 - glass.x1) / 2;
			const pitch = this.iconSize * this._scale * 1.3;
			const radius = this.iconSize * DROP_SIZE * this._scale;

			// The glass comes up as a single drop and then spreads; icons well up as it reaches them.
			const spread = Math.max(0, (shown.value - 0.35) / 0.55);

			shown.target = this._wanted ? 1 : 0;
			focus.target = follows ? 1 : 0;
			dropRise.target = follows ? DROP_RISE : -DROP_RISE;
			dropSize.target = follows ? 1 : 0;

			if (follows) {
				dropX.target = Math.clamp(this._pointer, glass.x1 + radius, glass.x2 - radius);

				if (dropSize.value < 0.05) {
					dropX.settle();
				}
			}

			const springs = [[shown, 0.001], [focus, 0.001], [dropX, 0.1], [dropRise, 0.05], [dropSize, 0.002]];

			for (const entry of row) {
				const { scale, jump } = this._motion(entry.item);
				const reached = !liquid || spread >= 1 || Math.abs(entry.center - middle) < spread * half;

				scale.target = reached
					? 1 + (follows ? this._grow * bell(entry.center - this._pointer, REACH * pitch) : 0)
					: 0;
				springs.push([scale, 0.001], [jump, 0.05]);
			}

			springs.forEach(([spring]) => (still ? spring.settle() : spring.step(seconds)));

			// Every spring has to be asked, and before drawing, because resting also puts it on its target.
			const rests = springs.map(([spring, precision]) => spring.rests(precision)).every(Boolean);

			for (const entry of row) {
				entry.scale = entry.item.child ? Math.max(0, this._motion(entry.item).scale.value) : 1;
			}

			const { offsets, left, right } = wave(row, this._pointer, focus.value);
			const offsetY = (1 - shown.value) * this.height;

			this.translation_y = offsetY;
			row.forEach((entry, index) => this._place(entry, offsets[index]));

			if (this._pane) {
				const height = glass.y2 - glass.y1;
				const size = radius * Math.max(0, dropSize.value);

				this._pane.setShape({
					glass_shift: (right - left) / 2,
					// Never narrower than a drop.
					glass_grow: Math.max((left + right) / 2, height / 2 - half),
					glass_shadow: 0.3,
					drop_x: dropX.value - middle,
					drop_y: size - height / 2 - dropRise.value * this._scale,
					drop_radius: size,
					drop_stretch: Math.min(Math.abs(dropX.velocity) / (3000 * this._scale), 0.35),
				}, offsetY);
			}

			if (rests) {
				this._timeline.stop();
				this._onRest();
			}
		}

		// Icons and the separator at rest, left to right, in the coordinates of the dock. Items
		// waiting for a new layout keep their old place: without it the dock would jump for a frame.
		_row() {
			const { x1: container } = this._dashContainer.allocation;
			const { x1: box } = this._box.allocation;
			const entry = (item, origin) => ({
				item,
				center: origin + (item.allocation.x1 + item.allocation.x2) / 2,
				width: item.allocation.get_width(),
			});

			return [
				...this._box.get_children().map(item => entry(item, container + box)),
				...[...this._places, this._showAppsIcon].map(item => entry(item, container)),
			].filter(({ width }) => width > 0).sort((a, b) => a.center - b.center);
		}

		_place({ item, scale }, offset) {
			item.translation_x = offset;

			if (!item.child) {
				return;
			}

			const { child } = item;
			const height = child.height || 1;

			// Grows up from the foot of the icon; below it the button only reaches for the screen edge.
			child.set_pivot_point(0.5, 1 - child.get_theme_node().get_padding(St.Side.BOTTOM) / height);
			child.set_scale(scale, scale);
			child.translation_y = this._motion(item).jump.value;

			if (item.label) {
				item.label.translation_y = -Math.max(0, scale - 1) * height;
			}
		}

		_onRest() {
			if (!this._wanted) {
				this.visible = false;
				return;
			}

			// Tells minimize animations where to go.
			for (const { item } of this._row()) {
				const app = item.child?.app;

				if (app?.state === Shell.AppState.RUNNING) {
					const [x, y] = item.get_transformed_position();
					const [width, height] = item.get_transformed_size();
					const rect = new Mtk.Rectangle({
						x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height),
					});

					app.get_windows().forEach(window => window.set_icon_geometry(rect));
				}
			}
		}

		_onDestroy() {
			this._timeline.stop();
			this._timeline = null;
			Main.overview.disconnectObject(this._root);
			global.display.disconnectObject(this._root);
			global.workspace_manager.disconnectObject(this._root);
			global.window_manager.disconnectObject(this._root);
			this._volumes?.disconnectObject(this._root);
			Main.messageTray.disconnectObject(this._root);
			Main.messageTray.getSources().forEach(source => source.disconnectObject(this._root));
			this._focus?.disconnectObject(this._root);
			this._focus = null;

			// The stock dash lives as long as the Shell and never removes its own timeouts.
			for (const id of [this._checkId, this._dwellId, this._showLabelTimeoutId, this._resetHoverTimeoutId]) {
				if (id) {
					GLib.source_remove(id);
				}
			}

			this._checkId = this._dwellId = this._showLabelTimeoutId = this._resetHoverTimeoutId = 0;
		}

		/** Takes the dock off the screen. */
		remove() {
			const { _root: root, _edge: edge } = this;

			// The dock first: it still needs its root to disconnect.
			this.destroy();
			edge.destroy();
			root.destroy();
		}
	}
);
