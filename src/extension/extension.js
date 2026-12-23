import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import St from 'gi://St';

import * as AppDisplay from 'resource:///org/gnome/shell/ui/appDisplay.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import { Extension, InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import { ExtensionState } from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Message, NotificationMessageGroup } from 'resource:///org/gnome/shell/ui/messageList.js';
import { ModalDialog } from 'resource:///org/gnome/shell/ui/modalDialog.js';
import { OsdWindow } from 'resource:///org/gnome/shell/ui/osdWindow.js';
import { ScreenshotUI } from 'resource:///org/gnome/shell/ui/screenshot.js';
import { SwitcherList } from 'resource:///org/gnome/shell/ui/switcherPopup.js';
import { WorkspaceAnimationController } from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';

import { AppStyle, makeSolid } from './apps.js';
import { BlurredWallpaper, PanelBlur } from './blur.js';
import { FolderDepth } from './depth.js';
import { LiquidDock } from './dock.js';
import { KineticMotion } from './kinetic.js';
import { MagicLamp } from './lamp.js';
import { Modules } from './modules.js';
import { WindowMotion, motion } from './motion.js';
import { PanelGlass } from './pills.js';
import { GlassPane } from './pane.js';
import { WindowPop } from './pop.js';
import { StyleFollower } from './style.js';
import { WindowGlass } from './windows.js';

// What a module looks after by itself. Anything else starts everything anew, which would close an open card.
const LIVE_KEYS = ['tray-pinned', 'tray-order', 'vitals-pinned'];

// Icons behind an open folder must not compete with the ones in it.
const FOLDER_BLUR = 40;

/** Cuts off what lies below the notification above, which would otherwise shine through it. */
function clipStacked(group, item) {
	const items = group.get_children().filter(({ child }) => child instanceof Message);
	const above = items[items.indexOf(item) - 1];
	const covered = above ? above.allocation.y1 + above.child.allocation.y2 - item.allocation.y1 : 0;

	if (covered > 0) {
		// Wider than the notification, for its shadow.
		item.set_clip(-20, covered, item.width + 40, item.height - covered + 20);
	} else {
		item.remove_clip();
	}
}

export default class GlassSurfacesExtension extends Extension {
	enable() {
		try {
			this._start();
		} catch (error) {
			// After an error the Shell never calls disable().
			makeSolid();
			throw error;
		}

		// Last: if anything above fails, apps stay solid.
		this._apps = new AppStyle();
	}

	_start() {
		// target actor -> GlassPane
		this._panes = new Map();
		this._injections = new InjectionManager();
		this._settings = this.getSettings();
		this._settings.connectObject('changed', (_settings, key) => LIVE_KEYS.includes(key) || this._sync(), this);

		this._watchPower();
		St.Settings.get().connectObject('notify::high-contrast', () => this._sync(), this);
		// The scale is baked into every pane, and the wallpaper pane into its monitor.
		Main.layoutManager.connectObject('monitors-changed', () => this._sync(), this);
		St.ThemeContext.get_for_stage(global.stage).connectObject(
			'notify::scale-factor', () => this._sync(), this);
		Main.sessionMode.connectObject('updated', () => {
			if (Main.sessionMode.isLocked === this._locked) {
				return;
			}

			try {
				this._sync();
			} catch (error) {
				// Apps would be see-through without any glass.
				this._apps?.destroy(true);
				this._apps = null;
				throw error;
			}
		}, this);

		this._sync();
	}

	disable() {
		// The Shell also comes here to restart extensions in order, which it does when it locks and others stop.
		// Then this one is still turned on, and apps keep their look. A removed one is still turned on too, but only
		// then is it the one being deactivated: in a restart that is another extension.
		const { enabled, state } = Main.extensionManager.lookup(this.uuid) ?? {};
		const removed = state === ExtensionState.DEACTIVATING;

		this._apps?.destroy(!enabled || removed);
		this._apps = null;
		Main.sessionMode.disconnectObject(this);
		St.Settings.get().disconnectObject(this);
		Main.layoutManager.disconnectObject(this);
		St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
		this._cancellable.cancel();
		this._power?.disconnectObject(this);
		this._power = null;
		this._clear();
		this._injections = null;
		this._settings.disconnectObject(this);
		this._settings = null;
		this._panes = null;
	}

	_sync() {
		this._clear();
		this._locked = Main.sessionMode.isLocked;

		// Glass, docks and menus look through to the windows, so none of that is there until the password is.
		if (this._locked) {
			this._modules = new Modules(this._settings, this.path, true);
			return;
		}

		if (Main.layoutManager.primaryMonitor && this._settings.get_boolean('show-dock')) {
			const { monitors, primaryMonitor } = Main.layoutManager;
			const chosen = this._settings.get_boolean('dock-everywhere') ? monitors : [primaryMonitor];

			this._docks = chosen.map(monitor => new LiquidDock(this._settings, monitor, chosen.length === 1));
		}

		// High Contrast keeps the solid surfaces of the theme.
		if (!St.Settings.get().high_contrast) {
			this._blurBackgrounds();
			this._attachAll();
		}

		if (this._settings.get_boolean('follow-style')) {
			this._style = new StyleFollower();
		}

		motion.strength = this._settings.get_int('motion-strength') / 100;
		this._syncWindows();
		this._motions = [new KineticMotion(this._settings.get_boolean('waterfall')), new WindowMotion()];

		if (this._settings.get_boolean('window-pop')) {
			this._motions.push(new WindowPop(this._docks[0]?.outward ?? [0, 0]));
		}

		if (this._settings.get_boolean('magic-lamp')) {
			this._motions.push(new MagicLamp());
		}

		if (this._settings.get_boolean('folder-depth') && !St.Settings.get().high_contrast) {
			this._motions.push(new FolderDepth());
		}

		this._modules = new Modules(this._settings, this.path, false);

		const { activities } = Main.panel.statusArea;

		// Whoever wants nothing but glass keeps the top bar of GNOME.
		// Not its container, which the Shell shows again by itself.
		if (activities?.visible && this._modules.inBar && this._settings.get_boolean('hide-workspaces')) {
			activities.hide();
			this._activities = activities;
		}
	}

	_watchPower() {
		const name = 'org.freedesktop.UPower';

		this._onBattery = false;
		this._cancellable = new Gio.Cancellable();
		Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.NONE, null, name, '/org/freedesktop/UPower', name,
			this._cancellable, (_source, result) => {
				try {
					this._power = Gio.DBusProxy.new_for_bus_finish(result);
				} catch {
					// Turned off meanwhile, or a computer without this service: no battery to spare.
					return;
				}

				this._power.connectObject('g-properties-changed', () => this._syncPower(), this);
				this._syncPower();
			});
	}

	_syncPower() {
		const onBattery = this._power.get_cached_property('OnBattery')?.unpack() ?? false;

		if (onBattery !== this._onBattery) {
			this._onBattery = onBattery;

			if (!this._locked && this._settings.get_string('save-power') === 'battery') {
				this._syncWindows();
			}
		}
	}

	_syncWindows() {
		const saving = this._settings.get_string('save-power');

		this._windows?.destroy();
		this._frugal = saving === 'always' || (saving === 'battery' && this._onBattery);
		this._windows = new WindowGlass(St.Settings.get().high_contrast, this._frugal);
	}

	_clear() {
		this._modules?.destroy();
		this._modules = null;
		// They hook the same methods, so they go in reverse order.
		this._motions?.reverse().forEach(motion => motion.destroy());
		this._motions = null;
		this._injections.clear();
		this._messageGroups().forEach(group => group.get_children().forEach(item => {
			item.disconnectObject(this);
			item.remove_clip();
		}));
		Main.messageTray._bannerBin.disconnectObject(this);
		Main.overview.disconnectObject(this);
		[...this._panes.values()].forEach(pane => pane.destroy());
		this._panelBlur?.destroy();
		this._panelBlur = null;
		this._pills?.destroy();
		this._pills = null;
		this._activities?.show();
		this._activities = null;
		this._switchWallpaper?.destroy();
		this._switchWallpaper = null;
		this._wallpaper?.destroy();
		this._wallpaper = null;
		Main.uiGroup.remove_style_class_name('blurred-workspaces');
		Main.uiGroup.remove_style_class_name('glass-menus');
		this._windows?.destroy();
		this._windows = null;
		this._style?.destroy();
		this._style = null;
		this._docks?.forEach(dock => dock.remove());
		this._docks = [];
	}

	/** Blurred wallpaper instead of plain grey, wherever the Shell shows what is behind the workspaces. */
	_blurBackgrounds() {
		if (this._settings.get_boolean('blur-overview')) {
			const look = [this._settings.get_int('overview-blur'), this._settings.get_int('overview-brightness') / 100];
			const extension = this;

			this._wallpaper = new BlurredWallpaper(...look);
			Main.layoutManager.overviewGroup.insert_child_at_index(this._wallpaper, 0);

			// Between two workspaces that slide by. Only there during the switch.
			Main.uiGroup.add_style_class_name('blurred-workspaces');
			this._injections.overrideMethod(WorkspaceAnimationController.prototype, '_prepareWorkspaceSwitch',
				original => function (...args) {
					original.apply(this, args);

					if (!extension._switchWallpaper) {
						extension._switchWallpaper = new BlurredWallpaper(...look);
						Main.uiGroup.insert_child_above(extension._switchWallpaper, global.window_group);
					}
				});
			this._injections.overrideMethod(WorkspaceAnimationController.prototype, '_finishWorkspaceSwitch',
				original => function (...args) {
					original.apply(this, args);
					extension._switchWallpaper?.destroy();
					extension._switchWallpaper = null;
				});
		}

		if (this._settings.get_boolean('blur-panel')) {
			this._panelBlur = new PanelBlur();
			Main.layoutManager.panelBox.insert_child_at_index(this._panelBlur, 0);
		}

		if (this._settings.get_boolean('panel-pills')) {
			this._pills = new PanelGlass();
			Main.layoutManager.panelBox.insert_child_below(this._pills, Main.panel);
		}
	}

	_attachAll() {
		const extension = this;
		const attachChild = (target, options) =>
			this._attach(target, pane => target.insert_child_at_index(pane, 0), options);

		Main.uiGroup.add_style_class_name('glass-menus');

		// Menus and OSDs are created at any time, so they get their glass when first shown.
		this._injections.overrideMethod(BoxPointer.BoxPointer.prototype, 'open',
			original => function (...args) {
				extension._attachMenu(this);
				original.apply(this, args);
			});
		this._injections.overrideMethod(OsdWindow.prototype, 'show',
			original => function (...args) {
				extension._attach(this._hbox, pane => this.insert_child_below(pane, this._hbox));
				original.apply(this, args);
			});

		this._injections.overrideMethod(ModalDialog.prototype, 'open',
			original => function (...args) {
				attachChild(this.dialogLayout._dialog);
				return original.apply(this, args);
			});
		this._injections.overrideMethod(ScreenshotUI.prototype, 'open',
			original => function (...args) {
				attachChild(this._panel);
				return original.apply(this, args);
			});
		this._injections.overrideMethod(SwitcherList.prototype, 'addItem',
			original => function (...args) {
				attachChild(this);
				return original.apply(this, args);
			});
		// Clones of the overview itself would contain the folder.
		this._injections.overrideMethod(AppDisplay.AppFolderDialog.prototype, 'popup',
			original => function (...args) {
				attachChild(this._viewBox, { behind: extension._overviewLayers(true), blur: FOLDER_BLUR });
				return original.apply(this, args);
			});

		// The Shell darkens everything around an open folder; the glass sets it apart already.
		for (const method of ['_zoomAndFadeIn', '_setLighterBackground']) {
			this._injections.overrideMethod(AppDisplay.AppFolderDialog.prototype, method,
				original => function (...args) {
					original.apply(this, args);
					this.remove_transition('background-color');
					this.background_color = new Cogl.Color();
				});
		}

		this._injections.overrideMethod(NotificationMessageGroup.prototype, '_updateStackedMessagesFade',
			original => function (...args) {
				original.apply(this, args);
				extension._watchStack(this);
			});
		this._messageGroups().forEach(group => this._watchStack(group));

		const bannerBin = Main.messageTray._bannerBin;

		bannerBin.connectObject('child-added', (_bin, child) => this._attachBanner(child), this);
		bannerBin.get_children().forEach(child => this._attachBanner(child));

		// A closed overview does no layout, so its dash waits until it is needed.
		Main.overview.connectObject('showing', () => this._attachDash(), this);

		if (Main.overview.visible) {
			this._attachDash();
		}

		for (const dock of this._docks) {
			const { _background: background } = dock;

			this._attach(background,
				pane => background.insert_child_at_index(pane, 0), {margin: dock.glassMargin});
			dock.setPane(this._panes.get(background) ?? null);
		}
	}

	_watchStack(group) {
		for (const item of group.get_children().filter(({ child }) => child instanceof Message)) {
			item.disconnectObject(this);
			item.connectObject('notify::allocation', () => clipStacked(group, item), this);
			clipStacked(group, item);
		}
	}

	_messageGroups() {
		return [...Main.panel.statusArea.dateMenu?._messageList._messageView._notificationSourceToGroup.values() ?? []];
	}

	_overviewLayers(withContent) {
		const { _backgroundGroup: background } = Main.layoutManager;

		return [this._wallpaper ?? background, ...withContent ? [Main.overview._overview] : []];
	}

	_attachDash() {
		const { _background: background } = Main.overview.dash;

		this._attach(background,
			pane => background.insert_child_at_index(pane, 0), {behind: this._overviewLayers(false)});
	}

	_attachMenu(boxPointer) {
		const box = boxPointer.bin.get_child();

		if (box?.has_style_class_name?.('popup-menu-content')) {
			// Inside the menu itself: box pointers only lay out their one content actor.
			this._attach(box, pane => box.insert_child_at_index(pane, 0), { margin: boxPointer.glassMargin });
		}
	}

	_attachBanner(banner) {
		if (banner instanceof GlassPane) {
			return;
		}

		this._attach(banner, pane =>
			Main.messageTray._bannerBin.insert_child_below(pane, banner));
	}

	_attach(target, insert, options) {
		if (this._panes.has(target)) {
			return;
		}

		try {
			const pane = new GlassPane(target, options);

			this._panes.set(target, pane);
			pane.connect('destroy', () => this._panes?.delete(target));
			insert(pane);
		} catch (error) {
			// The surface keeps its solid theme background, so it stays readable.
			this._panes.get(target)?.destroy();
			target.remove_style_class_name('glass-surface');
			console.warn(`${this.uuid}: no glass for ${target}: ${error.message}`);
		}
	}
}
