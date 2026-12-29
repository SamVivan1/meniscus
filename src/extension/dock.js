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

import { DownloadsItem, DriveItem, FolderStackItem, TrashItem, sharpIcon } from './dockItems.js';
import { Spring, bell, hop, wave } from './liquid.js';
import { motionAllowed } from './motion.js';
import { perf } from './perf.js';
import { normalizeFolderList } from './stackData.js';

const ICON_SIZES = [56, 48, 40, 32, 24]; // to fall back on when the chosen one does not fit
const MAX_LENGTH = 0.9; // of the monitor
const ROOT_SIZE = 200;
const REACH = 2.4; // icons to each side of the pointer that grow along
const DROP_RISE = 13;
const DROP_SIZE = 0.66; // of an icon

const HOP_TIME = 0.6;
const HOP_HEIGHT = 0.45; // of an icon
const HOP_LIMIT = 10; // seconds, for an app that never shows a window

const EDGE_SIZE = 2;
const EDGE_DWELL = 180;
const CHECK_DELAY = 150;

// Where the dock rises from, and which way that is.
const SIDES = {
	bottom: { side: St.Side.BOTTOM, out: [0, 1] },
	left: { side: St.Side.LEFT, out: [-1, 0] },
	right: { side: St.Side.RIGHT, out: [1, 0] },
};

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
		/**
		 * @param {Gio.Settings} settings read once: the extension makes a new dock when they change
		 * @param {object} monitor
		 * @param {boolean} alone whether this is the only dock
		 */
		_init(settings, monitor, alone) {
			this._settings = settings;
			this._monitor = monitor;
			this._alone = alone;
			this._position = settings.get_string('dock-position');
			this._side = SIDES[this._position].side;
			this._out = SIDES[this._position].out;
			this._vertical = this._position !== 'bottom';
			this._grow = settings.get_int('magnification') / 100;
			this._springs = {
				shown: new Spring(0, 260, 0.72),
				focus: new Spring(0, 220, 1),
				dropAt: new Spring(0, 240, 0.62),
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
			this._layOut();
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

		/** Which way the edge of the screen is. */
		get outward() {
			return this._out;
		}

		/** @param {?GlassPane} pane glass to shape; without one the dock stays still and solid */
		setPane(pane) {
			this._pane = pane;
			pane?.connect('destroy', () => (this._pane = null));
			this._wake();
		}

		// The stock dash only knows how to lie at the bottom.
		_layOut() {
			const { START, CENTER, END } = Clutter.ActorAlign;

			if (!this._vertical) {
				this.x_align = CENTER;
				this.y_align = END;
				return;
			}

			const { VERTICAL } = Clutter.Orientation;
			const mirrored = this.text_direction === Clutter.TextDirection.RTL;
			const sizer = this._background.get_first_child();
			const bind = (source, coordinate) => sizer.add_constraint(new Clutter.BindConstraint({ source, coordinate }));

			this.x_align = (this._position === 'left') === mirrored ? END : START;
			this.y_align = CENTER;
			this._dashContainer.set({ orientation: VERTICAL, y_align: CENTER, x_expand: true });
			this._box.layout_manager.orientation = VERTICAL;
			sizer.clear_constraints();
			bind(this._showAppsIcon.icon, Clutter.BindCoordinate.WIDTH);
			bind(this._dashContainer, Clutter.BindCoordinate.HEIGHT);
		}

		// ---- content ----

		_addPlaces() {
			const downloads = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD);
			const getStyle = () => this._settings.get_string('dock-stack-style');
			const setStyle = style => this._settings.set_string('dock-stack-style', style);
			const showDownloads = Boolean(downloads && this._settings.get_boolean('show-downloads'));
			const normalizedDownloads = showDownloads ? downloads.replace(/\/+$/, '') : null;

			this._places = [];

			if (showDownloads) {
				this._addPlace(new DownloadsItem(downloads, this._grow, getStyle, setStyle));
			}

			for (const folder of normalizeFolderList(this._settings.get_strv('dock-folders'))) {
				if (folder === normalizedDownloads) {
					continue;
				}

				const file = Gio.File.new_for_path(folder);

				if (file.query_exists(null) && file.query_file_type(Gio.FileQueryInfoFlags.NONE, null) === Gio.FileType.DIRECTORY) {
					this._addPlace(new FolderStackItem(folder, this._grow, getStyle, setStyle));
				}
			}

			if (this._settings.get_boolean('show-trash')) {
				this._addPlace(new TrashItem(this._grow));
			}
		}

		_addPlace(item, index = this._places.length) {
			this._dashContainer.insert_child_below(item, this._places[index] ?? this._showAppsIcon);
			this._places.splice(index, 0, item);
			item.menuSide = this._side;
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

		setFocusMuted(muted) {
			const next = Boolean(muted);

			if (next === this._focusMuted) {
				return;
			}

			this._focusMuted = next;
			this._syncAllBadges?.();
		}

		_watchNotifications() {
			const sync = () => {
				const counts = new Map();

				for (const source of Main.messageTray.getSources()) {
					const id = (source.app ?? source._app)?.get_id();

					if (id) {
						counts.set(id, (counts.get(id) ?? 0) + source.count);
					}
				}

				const children = this._box.get_children();

				for (let i = 0; i < children.length; i++) {
					this._syncBadge(children[i], counts);
				}
			};
			this._syncAllBadges = sync;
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

		_syncBadge(item, counts = null) {
			const app = item.child?.app;

			if (!app || !this._settings.get_boolean('show-badges')) {
				return;
			}

			if (this._focusMuted) {
				if (item._badge) {
					item._badge.visible = false;
				}

				return;
			}

			const appId = app.get_id();
			let count = 0;

			if (counts) {
				count = counts.get(appId) ?? 0;
			} else {
				// The two notification services of the Shell name their app differently.
				for (const source of Main.messageTray.getSources()) {
					if ((source.app ?? source._app)?.get_id() === appId) {
						count += source.count;
					}
				}
			}

			if (!item._badge) {
				item._badge = new St.Label({
					style_class: 'dock-badge',
					x_expand: true, x_align: Clutter.ActorAlign.END,
					y_expand: true, y_align: Clutter.ActorAlign.START,
				});
				item.child._iconContainer.add_child(item._badge);
			}

			const nextText = count > 99 ? '99+' : `${count}`;

			if (item._badge.text !== nextText) {
				item._badge.text = nextText;
			}

			item._badge.visible = count > 0;
		}

		_setUpAppsButton() {
			this.showAppsButton.toggle_mode = false;
			this.showAppsButton.connect('clicked', () => Main.overview.showApps());
		}

		_createAppItem(app) {
			const item = super._createAppItem(app);
			const { icon } = item.child;

			item.child._popupMenuSide = this._side;

			if (this._vertical) {
				// Between the icon and the edge of the screen, as it is at the bottom.
				item.child._dot.x_align = this.x_align;
				item.child._dot.y_align = Clutter.ActorAlign.CENTER;
			}

			if (this._settings.get_boolean('window-pop')) {
				// The stock version zooms the icon, when an app that is not running gets started.
				item.child.animateLaunch = () => this._hop(item);
			}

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

			if (this._vertical) {
				item.showLabel = () => {
					Dash.DashItemContainer.prototype.showLabel.call(item);
					this._placeLabel(item);
				};
			}
		}

		// Next to the icon instead of above it.
		_placeLabel({ child, label }) {
			const [x, y] = child.get_transformed_position();
			const [width, height] = child.get_transformed_size();
			const gap = label.get_theme_node().get_length('-y-offset');

			label.set_position(
				Math.round(this._position === 'left' ? x + width + gap : x - label.width - gap),
				Math.round(y + (height - label.height) / 2));
		}

		// The stock version counts sideways.
		handleDragOver(source, actor, x, y, time) {
			if (this._vertical) {
				const skipped = [this._dragPlaceholder, this._separator].filter(Boolean);
				const icons = this._box.get_children().filter(item => !skipped.includes(item));
				const place = icons.filter(({ allocation: { y1, y2 } }) => (y1 + y2) / 2 < y).length;
				const width = skipped.reduce((left, item) => left - item.width, this._box.width);
				const mirrored = this.text_direction === Clutter.TextDirection.RTL;

				// Wherever it finds the same place in a row.
				x = ((mirrored ? icons.length - place : place) + 0.5) * width / icons.length;
			}

			return super.handleDragOver(source, actor, x, y, time);
		}

		_redisplay() {
			super._redisplay();

			for (const item of this._box.get_children()) {
				const app = item.child?.app;
				const wins = app?.get_windows?.();

				if (wins?.length && wins.every(w => w._meniscusShotHud || w.get_gtk_application_id?.() === 'io.samvivan.meniscus.ShotHud')) {
					item.hide();
				}
			}

			this._shapeSeparator();
		}

		_shapeSeparator() {
			if (!this._separator) {
				return;
			}

			const length = this.iconSize * this._scale;

			if (this._vertical) {
				this._separator.x_align = Clutter.ActorAlign.CENTER;
				this._separator.set_size(length, this._scale);
			} else {
				this._separator.set_height(length);
			}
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
			const room = this._monitor[this._vertical ? 'height' : 'width'] * MAX_LENGTH / this._scale;
			const size = [largest, ...ICON_SIZES.filter(candidate => candidate < largest)]
				.find(candidate => items.length * candidate * 1.35 <= room) ?? Math.min(largest, ICON_SIZES.at(-1));

			if (size !== this.iconSize) {
				this.iconSize = size;
				this.emit('icon-size-changed');
			}

			items.forEach(item => (item.icon ?? item.child._delegate.icon).setIconSize(size));
			this._shapeSeparator();
			this._wake();
		}

		// ---- place on screen ----

		_addToScreen() {
			const { _monitor: monitor, _vertical: vertical } = this;
			const [across, along] = vertical ? ['width', 'height'] : ['height', 'width'];
			const length = Math.round(monitor[along] / 2);
			// A strip of this thickness on the edge of the dock.
			const strip = thickness => ({
				x: monitor.x + (this._position === 'right' ? monitor.width - thickness : 0),
				y: monitor.y + (vertical ? 0 : monitor.height - thickness),
				[across]: thickness,
				[along]: monitor[along],
			});

			// shortcut: this strip also takes clicks on the last pixels below a maximized window,
			// use a pressure barrier if that gets in the way
			this._edge = new St.Widget({
				reactive: true, track_hover: true, ...strip(EDGE_SIZE),
				[vertical ? 'y' : 'x']: monitor[vertical ? 'y' : 'x'] + Math.round((monitor[along] - length) / 2),
				[along]: length,
			});
			this._root = new St.Widget({
				style_class: `liquid-dock ${this._position}`,
				layout_manager: new Clutter.BinLayout(),
				// It must not slide out into the next monitor.
				clip_to_allocation: true,
				...strip(ROOT_SIZE * this._scale),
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
			const [x, y] = this._out;
			const { _monitor: monitor } = this;
			const dock = new Mtk.Rectangle({
				x: Math.round(monitor.x + (monitor.width - width) * (1 + x) / 2), width: Math.round(width),
				y: Math.round(monitor.y + (monitor.height - height) * (1 + y) / 2), height: Math.round(height),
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
			if (!item._liquid) {
				item._liquid = {
					scale: new Spring(1, perf.stiffness(420), perf.damping(0.58)),
					jump: new Spring(0, perf.stiffness(380), perf.damping(0.4)),
					perfState: perf.state,
				};
			} else if (item._liquid.perfState !== perf.state) {
				item._liquid.scale.tune(perf.stiffness(420), perf.damping(0.58));
				item._liquid.jump.tune(perf.stiffness(380), perf.damping(0.4));
				item._liquid.perfState = perf.state;
			}

			return item._liquid;
		}

		_splash(item) {
			this._motion(item).jump.velocity = -330 * this._scale;
			this._springs.dropRise.velocity = -260;
			this._springs.dropSize.velocity = 5;
			this._wake();
		}

		/** Bounces until the app has a window. */
		_hop(item) {
			if (motionAllowed()) {
				item._hopping ??= 0;
				this._wake();
			}
		}

		/** @returns {boolean} whether the item is still in the air, or about to jump again */
		_stepHop(item, seconds, still) {
			if (item._hopping === undefined) {
				return false;
			}

			const before = item._hopping;

			item._hopping += seconds;

			const landed = Math.floor(item._hopping / HOP_TIME) > Math.floor(before / HOP_TIME);
			const waits = item.child?.app.state !== Shell.AppState.RUNNING && item._hopping < HOP_LIMIT;

			if (still || (landed && !waits)) {
				delete item._hopping;
			}

			return item._hopping !== undefined;
		}

		_syncSpringTuning() {
			if (this._lastPerfState === perf.state) {
				return;
			}

			this._lastPerfState = perf.state;
			this._springs.shown.tune(perf.stiffness(260), perf.damping(0.72));
			this._springs.focus.tune(perf.stiffness(220), 1);
			this._springs.dropAt.tune(perf.stiffness(240), perf.damping(0.62));
			this._springs.dropRise.tune(perf.stiffness(320), perf.damping(0.42));
			this._springs.dropSize.tune(perf.stiffness(260), perf.damping(0.6));
		}

		_wake() {
			if (this._timeline && !this._timeline.is_playing()) {
				this._syncSpringTuning();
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

			perf.sample(seconds);

			const still = !motionAllowed();
			const liquid = this._pane && !still;
			const { shown, focus, dropAt, dropRise, dropSize } = this._springs;
			const axis = this._vertical ? 1 : 0;
			const follows = liquid && this._wanted && !this._dragging && (this.hover || this._menuOpen);

			if (follows && !this._menuOpen) {
				this._pointer = global.get_pointer()[axis] - this.get_transformed_position()[axis];
			}

			const row = this._row();
			const glass = this._background.allocation;
			const [from, to] = this._vertical ? [glass.y1, glass.y2] : [glass.x1, glass.x2];
			const middle = (from + to) / 2;
			const half = (to - from) / 2;
			const pitch = this.iconSize * this._scale * 1.3;
			const radius = this.iconSize * DROP_SIZE * this._scale;

			// The glass comes up as a single drop and then spreads; icons well up as it reaches them.
			const spread = Math.max(0, (shown.value - 0.35) / 0.55);

			shown.target = this._wanted ? 1 : 0;
			focus.target = follows ? 1 : 0;
			dropRise.target = follows ? DROP_RISE : -DROP_RISE;
			dropSize.target = follows ? 1 : 0;

			if (follows) {
				dropAt.target = Math.clamp(this._pointer, from + radius, to - radius);

				if (dropSize.value < 0.05) {
					dropAt.settle();
				}
			}

			const step = spring => (still ? spring.settle() : spring.step(seconds));
			const restScale = perf.restScale();
			let rests = true;

			step(shown);
			step(focus);
			step(dropAt);
			step(dropRise);
			step(dropSize);

			if (!shown.rests(0.001 * restScale)) {
				rests = false;
			}

			if (!focus.rests(0.001 * restScale)) {
				rests = false;
			}

			if (!dropAt.rests(0.1 * restScale)) {
				rests = false;
			}

			if (!dropRise.rests(0.05 * restScale)) {
				rests = false;
			}

			if (!dropSize.rests(0.002 * restScale)) {
				rests = false;
			}

			let hopping = false;

			for (let i = 0; i < row.length; i++) {
				const entry = row[i];
				const { scale, jump } = this._motion(entry.item);
				const reached = !liquid || spread >= 1 || Math.abs(entry.center - middle) < spread * half;

				scale.target = reached
					? 1 + (follows ? this._grow * bell(entry.center - this._pointer, REACH * pitch) : 0)
					: 0;
				step(scale);
				step(jump);

				// Every spring has to be asked, and before drawing, because resting also puts it on its target.
				if (!scale.rests(0.001 * restScale)) {
					rests = false;
				}

				if (!jump.rests(0.05 * restScale)) {
					rests = false;
				}

				if (this._stepHop(entry.item, seconds, still)) {
					hopping = true;
				}

				entry.scale = entry.item.child ? Math.max(0, scale.value) : 1;
			}

			if (hopping) {
				rests = false;
			}

			const { offsets, left, right } = wave(row, this._pointer, focus.value);
			const away = (1 - shown.value) * (this._vertical ? this.width : this.height);
			const offsetX = this._out[0] * away;
			const offsetY = this._out[1] * away;

			this.translation_x = offsetX;
			this.translation_y = offsetY;

			for (let i = 0; i < row.length; i++) {
				this._place(row[i], offsets[i]);
			}

			if (this._pane) {
				const vertical = this._vertical;
				const thickness = vertical ? glass.get_width() : glass.get_height();
				const size = radius * Math.max(0, dropSize.value);
				// Along the dock, and towards the edge of the screen.
				const outX = this._out[0];
				const shiftAlong = (right - left) / 2;
				const growAlong = Math.max((left + right) / 2, thickness / 2 - half);
				const dropAlong = dropAt.value - middle;
				const dropAcross = size - thickness / 2 - dropRise.value * this._scale;
				const stretchAlong = Math.min(Math.abs(dropAt.velocity) / (3000 * this._scale), 0.35);

				this._pane.setShape({
					glass_shift_x: vertical ? 0 : shiftAlong,
					glass_shift_y: vertical ? shiftAlong : 0,
					glass_grow_x: vertical ? 0 : growAlong,
					glass_grow_y: vertical ? growAlong : 0,
					glass_shadow: 0.3,
					drop_x: vertical ? dropAcross * outX : dropAlong,
					drop_y: vertical ? dropAlong : dropAcross,
					drop_radius: size,
					drop_stretch_x: vertical ? 0 : stretchAlong,
					drop_stretch_y: vertical ? stretchAlong : 0,
				}, offsetY, offsetX);
			}

			if (rests) {
				this._timeline.stop();
				this._onRest();
			}
		}

		// Icons and the separator at rest, in order, in the coordinates of the dock. Items
		// waiting for a new layout keep their old place: without it the dock would jump for a frame.
		_row() {
			const [start, end] = this._vertical ? ['y1', 'y2'] : ['x1', 'x2'];
			const container = this._dashContainer.allocation[start];
			const box = this._box.allocation[start];
			const entry = (item, origin) => ({
				item,
				center: origin + (item.allocation[start] + item.allocation[end]) / 2,
				width: item.allocation[end] - item.allocation[start],
			});

			return [
				...this._box.get_children().map(item => entry(item, container + box)),
				...[...this._places, this._showAppsIcon].map(item => entry(item, container)),
			].filter(({ width }) => width > 0).sort((a, b) => a.center - b.center);
		}

		_place({ item, scale }, offset) {
			if (offset !== item._lastOffset) {
				item._lastOffset = offset;
				item[this._vertical ? 'translation_y' : 'translation_x'] = offset;
			}

			if (!item.child) {
				return;
			}

			const { child } = item;
			const [x, y] = this._out;
			const size = (this._vertical ? child.width : child.height) || 1;
			// Grows from the foot of the icon; beyond it the button only reaches for the screen edge.
			if (!child._footPaddingConnected) {
				child._footPaddingConnected = true;
				child.connect('style-changed', () => {
					child._footPadding = undefined;
				});
			}

			if (child._footPadding === undefined) {
				child._footPadding = child.get_theme_node().get_padding(this._side);
			}

			const foot = 0.5 - child._footPadding / size;
			const jump = this._motion(item).jump.value
				- (item._hopping === undefined ? 0 : hop(item._hopping, HOP_TIME) * HOP_HEIGHT * this.iconSize * this._scale);
			const pivotX = 0.5 + x * foot;
			const pivotY = 0.5 + y * foot;

			if (pivotX !== child._lastPivotX || pivotY !== child._lastPivotY) {
				child._lastPivotX = pivotX;
				child._lastPivotY = pivotY;
				child.set_pivot_point(pivotX, pivotY);
			}

			if (scale !== child._lastScale) {
				child._lastScale = scale;
				child.set_scale(scale, scale);
			}

			if (jump !== child._lastJump) {
				child._lastJump = jump;
				child.translation_x = x * jump;
				child.translation_y = y * jump;
			}

			if (item.label) {
				const grown = Math.max(0, scale - 1) * size;

				if (grown !== item._lastLabelGrown) {
					item._lastLabelGrown = grown;
					item.label.translation_x = -x * grown;
					item.label.translation_y = -y * grown;
				}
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

					app.get_windows()
						.filter(window => this._alone || window.get_monitor() === this._monitor.index)
						.forEach(window => window.set_icon_geometry(rect));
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
