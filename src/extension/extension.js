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
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import { ModalDialog } from 'resource:///org/gnome/shell/ui/modalDialog.js';
import { OsdWindow } from 'resource:///org/gnome/shell/ui/osdWindow.js';
import { ScreenshotUI } from 'resource:///org/gnome/shell/ui/screenshot.js';
import { SwitcherList } from 'resource:///org/gnome/shell/ui/switcherPopup.js';
import { WorkspaceAnimationController } from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';
import { WorkspaceBackground } from 'resource:///org/gnome/shell/ui/workspace.js';

import { AppStyle, makeSolid } from './apps.js';
import { BlurredWallpaper, PanelBlur } from './blur.js';
import { Melt } from './capsule.js';
import { FolderDepth } from './depth.js';
import { WindowDimple } from './dimple.js';
import { LiquidDock } from './dock.js';
import { KineticMotion } from './kinetic.js';
import { LockScreenGlass } from './lockScreen.js';
import { MagicLamp } from './lamp.js';
import { INDEPENDENT_MODULE_KEYS, Modules } from './modules.js';
import { WindowMotion, motion } from './motion.js';
import { PanelGlass } from './pills.js';
import { GlassPane, setFrugalBackdrop } from './pane.js';
import { perf } from './perf.js';
import { WindowPop } from './pop.js';
import { StyleFollower } from './style.js';
import { WindowGlass } from './windows.js';

// What a module looks after by itself. Anything else starts everything anew, which would close an open card.
const LIVE_KEYS = [
	'tray-pinned', 'tray-order', 'vitals-pinned', 'adaptive-smoothness', 'ambient-motion', 'ambient-source',
	'island-bluetooth', 'island-power', 'island-drives', 'island-audio', 'island-disconnected', 'island-hover-expand',
	'island-osd', 'island-privacy', 'island-live-activities', 'island-notifications', 'island-shelf', 'island-face-id',
	'focus-profile', 'bartender-auto-hide',
	'spotlight-shortcut', 'spotlight-panel-button', 'spotlight-panel-position', 'spotlight-width',
	'spotlight-dim-backdrop', 'spotlight-apps', 'spotlight-windows', 'spotlight-calc',
	'spotlight-commands', 'spotlight-emoji', 'spotlight-shell', 'spotlight-preview',
	'spotlight-clipboard', 'spotlight-clipboard-max', 'spotlight-files', 'spotlight-web',
	'spotlight-search-engine', 'spotlight-max-results', 'spotlight-snippets',
	'spotlight-prefix-preset', 'spotlight-prefixes',
	'screenshot-position', 'screenshot-duration', 'screenshot-suppress-notification', 'screenshot-pin-max',
	'tiling-window-gap', 'tiling-screen-gap', 'tiling-layout-picker', 'tiling-popup',
	'tiling-raise-group', 'tiling-maximize-with-gap', 'tiling-overridden-settings',
	'link-device-name', 'link-panel-pill', 'link-clipboard-send', 'link-clipboard-receive',
	'link-notifications', 'link-send-notifications', 'link-remote-input', 'link-media-remote',
	'link-system-volume', 'link-telephony-pause', 'link-sftp-automount', 'link-receive-dir',
	'link-auto-open-urls', 'link-island-alerts', 'link-commands',
];
// Temporarily disabled while the ambient wallpaper effect is being reworked.
const AMBIENT_WALLPAPER_ENABLED = false;

const TILING_KEYBINDING_KEYS = new Set([
	'tiling-left', 'tiling-right', 'tiling-up', 'tiling-down', 'tiling-center',
	'tiling-top-left', 'tiling-top-right', 'tiling-bottom-left', 'tiling-bottom-right',
	'tiling-top-half', 'tiling-bottom-half',
]);

// Icons behind an open folder must not compete with the ones in it.
const FOLDER_BLUR = 40;

const BANNER_POSITIONS = {
	'top-left': [Clutter.ActorAlign.START, Clutter.ActorAlign.START],
	'top-center': [Clutter.ActorAlign.CENTER, Clutter.ActorAlign.START],
	'top-right': [Clutter.ActorAlign.END, Clutter.ActorAlign.START],
	'bottom-left': [Clutter.ActorAlign.START, Clutter.ActorAlign.END],
	'bottom-center': [Clutter.ActorAlign.CENTER, Clutter.ActorAlign.END],
	'bottom-right': [Clutter.ActorAlign.END, Clutter.ActorAlign.END],
};

/** Cuts off what lies below the notification above, which would otherwise shine through it. */
function clipStacked(group, item) {
	const children = group.get_children();
	let above = null;

	for (let i = 0; i < children.length; i++) {
		const candidate = children[i];

		if (candidate === item) {
			break;
		}

		if (candidate.child instanceof Message) {
			above = candidate;
		}
	}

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
		this._apps = new AppStyle(this._settings);
	}

	_start() {
		// target actor -> GlassPane
		this._panes = new Map();
		this._injections = new InjectionManager();
		this._syncToken = 0;
		this._settings = this.getSettings();
		this._settings.connectObject('changed', (_settings, key) => {
			if (key === 'adaptive-smoothness') {
				perf.enabled = this._settings.get_boolean('adaptive-smoothness');
			} else if (key === 'ambient-motion') {
				this._ambient?.refresh();
			} else if (key === 'motion-strength') {
				motion.strength = this._settings.get_int('motion-strength') / 100;
			} else if (key === 'hide-workspaces') {
				this._syncActivities();
			} else if (key === 'follow-style') {
				this._syncStyleFollower();
			} else if (key === 'save-power' || key === 'auto-power-saver' || key === 'power-saver-mode') {
				this._applyPowerMode(true);
			} else if (INDEPENDENT_MODULE_KEYS.has(key)) {
				if (!this._locked) {
					this._modules?.reconcile(key);
				}
			} else if (TILING_KEYBINDING_KEYS.has(key)) {
				if (!this._locked) {
					this._modules?.reload('show-tiling');
				}
			} else if (!LIVE_KEYS.includes(key)) {
				this._sync();
			}
		}, this);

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
		this._powerProfiles?.disconnectObject(this);
		this._powerProfiles = null;
		this._focusFrugal = false;
		perf.powerMode = 'full';
		this._syncToken = (this._syncToken ?? 0) + 1;
		this._clear();
		this._injections = null;
		this._settings.disconnectObject(this);
		this._settings = null;
		this._panes = null;
	}

	_sync() {
		this._syncing = true;
		try {
			this._clear();
			perf.enabled = this._settings.get_boolean('adaptive-smoothness');
			this._applyPowerMode(false);
			this._locked = Main.sessionMode.isLocked;

			// Glass, docks and menus look through to the windows, so none of that is there until the password is.
			if (this._locked) {
				this._lockGlass = new LockScreenGlass(this._settings);
				this._modules = new Modules(this._settings, this.path, true);
				return;
			}

			this._positionNotifications();

			if (!St.Settings.get().high_contrast && perf.frugalGlass() && !perf.ultraLight()) {
				this._frugalBackdrop = new BlurredWallpaper(20, 1);
				this._frugalBackdrop.hide();
				Main.uiGroup.insert_child_at_index(this._frugalBackdrop, 0);
				setFrugalBackdrop(this._frugalBackdrop);
			} else {
				setFrugalBackdrop(null);
			}

			if (Main.layoutManager.primaryMonitor && this._settings.get_boolean('show-dock')) {
				const { monitors, primaryMonitor } = Main.layoutManager;
				const chosen = this._settings.get_boolean('dock-everywhere') ? monitors : [primaryMonitor];

				this._docks = chosen.map(monitor => new LiquidDock(this._settings, monitor, chosen.length === 1));
			}

			// High Contrast keeps the solid surfaces of the theme.
			if (!St.Settings.get().high_contrast) {
				this._startAmbient();
				this._blurBackgrounds();
				this._attachAll();
			}

			this._syncStyleFollower();

			motion.strength = this._settings.get_int('motion-strength') / 100;
			this._syncWindows();
			this._motions = [new KineticMotion(this._settings.get_boolean('waterfall')), new WindowMotion(), new WindowDimple()];

			if (this._settings.get_boolean('window-pop')) {
				this._motions.push(new WindowPop(this._docks[0]?.outward ?? [0, 0]));
			}

			if (this._settings.get_boolean('magic-lamp')) {
				this._motions.push(new MagicLamp());
			}

			if (this._settings.get_boolean('folder-depth') && !St.Settings.get().high_contrast) {
				this._motions.push(new FolderDepth());
			}

			this._focusHideBadges = false;
			this._modules = new Modules(this._settings, this.path, false, {
				setHideBadges: hidden => {
					this._focusHideBadges = Boolean(hidden);
					this._docks?.forEach(dock => dock.setFocusMuted?.(this._focusHideBadges));
				},
				setForceFrugal: frugal => {
					const next = Boolean(frugal);

					if (next !== this._focusFrugal) {
						this._focusFrugal = next;

						if (!this._syncing) {
							this._applyPowerMode(true);
						}
					}
				},
				startIslandTimer: (seconds, label) => {
					const island = this._modules?.get('show-island');

					island?._watchers?.get('island-live-activities')?.startTimer?.(seconds, label);
				},
				stopIslandTimer: () => {
					const island = this._modules?.get('show-island');

					island?._watchers?.get('island-live-activities')?.stopTimer?.();
				},
				showIslandEvent: event => {
					const island = this._modules?.get('show-island');

					island?.showExternalEvent?.(event);
				},
				getConnectedPhone: () => this._modules?.get('show-link')?.primaryConnectedDevice?.() ?? null,
				sendShelfToPhone: (deviceId, items) => this._modules?.get('show-link')?.sendShelfItems?.(deviceId, items) ?? false,
				openPrefs: () => Main.extensionManager.openExtensionPrefs(this.uuid, '', {}),
			});

			this._syncActivities();
		} finally {
			this._syncing = false;
		}
	}

	_syncStyleFollower() {
		if (this._settings.get_boolean('follow-style')) {
			if (!this._style && !this._locked) {
				this._style = new StyleFollower();
			}
		} else {
			this._style?.destroy();
			this._style = null;
		}
	}

	_syncActivities() {
		const { activities } = Main.panel.statusArea;

		// Whoever wants nothing but glass keeps the top bar of GNOME.
		// Not its container, which the Shell shows again by itself.
		if (!this._locked && this._modules?.inBar && this._settings.get_boolean('hide-workspaces')) {
			if (activities?.visible) {
				activities.hide();
				this._activities = activities;
			}
		} else {
			this._activities?.show();
			this._activities = null;
		}
	}

	_positionNotifications() {
		const position = this._settings.get_string('notification-position');
		const [xAlign, yAlign] = BANNER_POSITIONS[position] ?? BANNER_POSITIONS['top-center'];
		const bannerBin = Main.messageTray._bannerBin;

		bannerBin.x_align = xAlign;
		bannerBin.y_align = yAlign;
		bannerBin.translation_y = 0;
		bannerBin.fixed_position_set = false;

		if (yAlign === Clutter.ActorAlign.END) {
			this._injections.overrideMethod(MessageTray.MessageTray.prototype, '_updateShowingNotification',
				() => function () {
					this._notification.acknowledged = true;
					this._notification.playSound();

					if (this._notification.urgency === MessageTray.Urgency.CRITICAL
						|| this._notification.source.policy.forceExpanded) {
						this._expandBanner(true);
					}

					const starting = this._notificationState === MessageTray.State.HIDDEN;

					this._notificationState = MessageTray.State.SHOWING;
					this._bannerBin.remove_all_transitions();
					this._bannerBin.fixed_position_set = false;

					if (starting) {
						this._bannerBin.translation_y = this._banner.height || this._banner.get_preferred_height(-1)[1];
					}

					this._bannerBin.ease({
						opacity: 255,
						duration: MessageTray.ANIMATION_TIME,
						mode: Clutter.AnimationMode.EASE_OUT_QUAD,
					});
					this._bannerBin.set_pivot_point(0.5, 0.5);
					this._bannerBin.scale_x = 0.9;
					this._bannerBin.scale_y = 0.9;
					this._bannerBin.ease({
						translation_y: 0,
						scale_x: 1,
						scale_y: 1,
						duration: MessageTray.ANIMATION_TIME,
						mode: Clutter.AnimationMode.EASE_OUT_BACK,
						onComplete: () => {
							this._notificationState = MessageTray.State.SHOWN;
							this._showNotificationCompleted();
							this._updateState();
						},
					});
				});
			this._injections.overrideMethod(MessageTray.MessageTray.prototype, '_hideNotification',
				() => function (animate) {
					this._notificationFocusGrabber.ungrabFocus();
					this._banner.disconnectObject(this);
					this._resetNotificationLeftTimeout();
					this._bannerBin.remove_all_transitions();

					const duration = animate ? MessageTray.ANIMATION_TIME : 0;

					this._notificationState = MessageTray.State.HIDING;
					this._bannerBin.ease({
						opacity: 0,
						duration,
						mode: Clutter.AnimationMode.EASE_OUT_BACK,
					});
					this._bannerBin.ease({
						translation_y: this._bannerBin.height,
						duration,
						mode: Clutter.AnimationMode.EASE_OUT_BACK,
						onStopped: () => {
							this._bannerBin.translation_y = 0;
							this._notificationState = MessageTray.State.HIDDEN;
							this._hideNotificationCompleted();
							this._updateState();
						},
					});
				});
		}
	}

	_watchPower() {
		const name = 'org.freedesktop.UPower';

		this._onBattery = false;
		this._powerSaverProfile = false;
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
		this._watchPowerProfiles([
			['org.freedesktop.UPower.PowerProfiles', '/org/freedesktop/UPower/PowerProfiles'],
			['net.hadess.PowerProfiles', '/net/hadess/PowerProfiles'],
		]);
	}

	_watchPowerProfiles(candidates) {
		if (!candidates.length || this._cancellable?.is_cancelled()) {
			return;
		}

		const [[busName, objectPath], ...rest] = candidates;

		Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.NONE, null, busName, objectPath, busName,
			this._cancellable, (_source, result) => {
				let proxy;

				try {
					proxy = Gio.DBusProxy.new_for_bus_finish(result);
				} catch {
					this._watchPowerProfiles(rest);
					return;
				}

				if (!proxy.get_name_owner()) {
					this._watchPowerProfiles(rest);
					return;
				}

				this._powerProfiles = proxy;
				this._powerProfiles.connectObject('g-properties-changed', () => this._syncPowerProfile(), this);
				this._syncPowerProfile();
			});
	}

	_computePowerMode() {
		const saving = this._settings.get_string('save-power');
		const autoPowerSaver = this._settings.get_boolean('auto-power-saver');
		const saverStyle = this._settings.get_string('power-saver-mode');
		const active = Boolean(this._focusFrugal)
			|| saving === 'always'
			|| (saving === 'battery' && this._onBattery)
			|| (autoPowerSaver && this._powerSaverProfile);

		if (!active || saverStyle === 'full') {
			return 'full';
		}

		return saverStyle === 'ultra' ? 'ultra' : 'saver';
	}

	_applyPowerMode(resync = true) {
		const prevFrugal = perf.frugalGlass();
		const prevUltra = perf.ultraLight();
		const nextMode = this._computePowerMode();

		perf.powerMode = nextMode;

		if (resync && !this._syncing && !this._locked && (perf.frugalGlass() !== prevFrugal || perf.ultraLight() !== prevUltra)) {
			this._sync();
		}
	}

	_syncPower() {
		const onBattery = this._power.get_cached_property('OnBattery')?.unpack() ?? false;

		if (onBattery !== this._onBattery) {
			this._onBattery = onBattery;
			this._ambient?.setPower(onBattery);
			this._applyPowerMode(true);
		}
	}

	_syncPowerProfile() {
		const profile = this._powerProfiles?.get_cached_property('ActiveProfile')?.unpack() ?? '';
		const saver = profile === 'power-saver';

		if (saver !== this._powerSaverProfile) {
			this._powerSaverProfile = saver;
			this._applyPowerMode(true);
		}
	}

	/** An optional wallpaper failure leaves the rest of the glass working. */
	_startAmbient() {
		if (!AMBIENT_WALLPAPER_ENABLED || !this._settings.get_boolean('ambient-wallpaper')) {
			return;
		}

		const token = this._syncToken;
		const extension = this;

		import('./ambient.js').then(({ AmbientWallpaper, ambientView }) => {
			if (token !== extension._syncToken || !extension._settings || !extension._injections) {
				return;
			}

			try {
				extension._ambient = new AmbientWallpaper(extension._settings, {
					battery: extension._onBattery,
					glassOpen: () => extension._glassOpen(),
				});
				extension._injections.overrideMethod(WorkspaceBackground.prototype, '_init', original => function (...args) {
					original.apply(this, args);
					try {
						ambientView.attachWorkspace(this, args[0]);
					} catch (error) {
						console.warn(`${extension.uuid}: no wallpaper in the overview: ${error.message}`);
					}
				});
			} catch (error) {
				extension._ambient?.destroy();
				extension._ambient = null;
				console.warn(`${extension.uuid}: no ambient wallpaper: ${error.message}`);
			}
		}).catch(error => {
			console.warn(`${extension.uuid}: no ambient wallpaper: ${error.message}`);
		});
	}

	/** Menus and other temporary glass; the dock is always on the desktop and never stops the wallpaper. */
	_glassOpen() {
		if (!this._panes) {
			return false;
		}

		for (const pane of this._panes.values()) {
			if (pane?.mapped && !pane.ambientQuiet) {
				return true;
			}
		}

		return false;
	}

	_syncWindows() {
		this._windows?.destroy();
		this._frugal = perf.frugalGlass();
		this._windows = new WindowGlass(
			St.Settings.get().high_contrast,
			perf.frugalGlass(),
			perf.ultraLight(),
			this._frugalBackdrop ?? null,
		);
	}

	_clear() {
		const safe = fn => {
			try {
				fn();
			} catch (error) {
				console.warn(`${this.uuid}: cleanup failed: ${error.message}`);
			}
		};

		this._syncToken = (this._syncToken ?? 0) + 1;
		safe(() => this._ambient?.destroy());
		this._ambient = null;
		safe(() => this._lockGlass?.destroy());
		this._lockGlass = null;
		safe(() => this._modules?.destroy());
		this._modules = null;
		this._focusHideBadges = false;
		// They hook the same methods, so they go in reverse order.
		const motions = this._motions?.reverse() ?? [];
		this._motions = null;
		motions.forEach(motion => safe(() => motion.destroy()));
		const melts = this._melts ?? [];
		this._melts = [];
		melts.forEach(melt => safe(() => melt.destroy()));
		safe(() => this._injections?.clear());
		safe(() => this._messageGroups().forEach(group => group.get_children().forEach(item => {
			safe(() => item.disconnectObject(this));
			safe(() => item.remove_clip());
		})));
		safe(() => {
			const bannerBin = Main.messageTray._bannerBin;

			bannerBin.disconnectObject(this);
			bannerBin.x_align = Clutter.ActorAlign.CENTER;
			bannerBin.y_align = Clutter.ActorAlign.START;
			bannerBin.translation_y = 0;
			bannerBin.fixed_position_set = false;
		});
		safe(() => Main.overview.disconnectObject(this));
		const panes = [...(this._panes?.values() ?? [])];
		this._panes?.clear();
		panes.forEach(pane => safe(() => pane.destroy()));
		safe(() => this._panelBlur?.destroy());
		this._panelBlur = null;
		safe(() => this._pills?.destroy());
		this._pills = null;
		safe(() => this._activities?.show());
		this._activities = null;
		safe(() => this._switchWallpaper?.destroy());
		this._switchWallpaper = null;
		safe(() => this._wallpaper?.destroy());
		this._wallpaper = null;
		setFrugalBackdrop(null);
		safe(() => this._frugalBackdrop?.destroy());
		this._frugalBackdrop = null;
		safe(() => Main.uiGroup.remove_style_class_name('blurred-workspaces'));
		safe(() => Main.uiGroup.remove_style_class_name('glass-menus'));
		safe(() => Main.uiGroup.remove_style_class_name('glass-style-mac'));
		safe(() => this._windows?.destroy());
		this._windows = null;
		safe(() => this._style?.destroy());
		this._style = null;
		const docks = this._docks ?? [];
		this._docks = [];
		docks.forEach(dock => safe(() => dock.remove()));
		safe(() => perf.reset());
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
						extension._switchWallpaper = extension._wallpaper
							? new Clutter.Clone({
								source: extension._wallpaper,
								width: global.screen_width,
								height: global.screen_height,
							})
							: new BlurredWallpaper(...look);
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

		if (this._settings.get_boolean('blur-panel') && !perf.ultraLight()) {
			this._panelBlur = new PanelBlur(this._frugalBackdrop ?? null);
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
		if (this._settings.get_string('glass-style') === 'mac') {
			Main.uiGroup.add_style_class_name('glass-style-mac');
		}

		const { quickSettings, dateMenu } = Main.panel.statusArea;
		const dateContent = dateMenu?.menu.box.get_children().find(child => !(child instanceof GlassPane));

		this._melts = [
			quickSettings && new Melt(quickSettings.menu, quickSettings.menu._grid),
			dateMenu && dateContent && new Melt(dateMenu.menu, dateContent, () => dateMenu._glassIslandPill ?? dateMenu._clockDisplay),
		].filter(Boolean);

		// Pre-attach persistent panel menus so their first open avoids FBO cold-start.
		if (quickSettings) {
			this._attachMenu(quickSettings.menu._boxPointer);
		}

		if (dateMenu) {
			this._attachMenu(dateMenu.menu._boxPointer);
		}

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
				pane => background.insert_child_at_index(pane, 0), {margin: dock.glassMargin, quiet: true});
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

			pane.ambientQuiet = Boolean(options?.quiet);
			this._panes.set(target, pane);
			pane.connectObject('notify::mapped', () => this._ambient?.refresh(), this);
			pane.connect('destroy', () => {
				this._panes?.delete(target);
				this._ambient?.refresh();
			});
			insert(pane);
		} catch (error) {
			// The surface keeps its solid theme background, so it stays readable.
			this._panes.get(target)?.destroy();
			target.remove_style_class_name('glass-surface');
			console.warn(`${this.uuid}: no glass for ${target}: ${error.message}`);
		}
	}
}
