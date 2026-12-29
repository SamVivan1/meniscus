// Focus Mode Profiles in Quick Settings (Work, Gaming, Deep Focus, Off).
// Applies temporary runtime overrides (DND, quiet dock badges, Gaming GPU save-power, Deep Focus timer)
// and restores exact prior state cleanly on Off or destroy().
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { QuickMenuToggle, SystemIndicator } from 'resource:///org/gnome/shell/ui/quickSettings.js';

import { FOCUS_ORDER, FOCUS_PROFILES, getFocusProfile } from './focusData.js';

// Survives extension restart across lock/unlock cycles.
let savedShowBanners = null;
let lastActiveProfile = 'work';

const FocusIndicator = GObject.registerClass(
	class GlassSurfacesFocusIndicator extends SystemIndicator {
		_init() {
			super._init();
			this.dot = this._addIndicator();
			this.dot.icon_name = 'weather-clear-night-symbolic';
			this.dot.visible = false;
			this.toggle = new QuickMenuToggle({
				title: 'Focus',
				iconName: 'weather-clear-night-symbolic',
				toggleMode: true,
			});
			this.toggle.menu.setHeader(
				'weather-clear-night-symbolic',
				'Focus Mode',
				'Silence distractions with one click'
			);
			this.quickSettingsItems.push(this.toggle);
		}
	}
);

export class FocusMode {
	constructor(settings, _path, _locked, hooks = null) {
		this._settings = settings;
		this._hooks = hooks;
		this._notifSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.notifications' });
		this._indicator = new FocusIndicator();
		this._toggle = this._indicator.toggle;
		this._items = new Map();
		this._currentId = 'off';

		this._section = new PopupMenu.PopupMenuSection();
		this._section.actor.add_style_class_name('glass-qs-section-card');

		for (const id of FOCUS_ORDER) {
			const profile = FOCUS_PROFILES[id];
			const label = profile.subtitle ? `${profile.label} — ${profile.subtitle}` : 'Turn Off';
			const item = new PopupMenu.PopupImageMenuItem(label, profile.iconName);

			item.connect('activate', () => {
				this._settings.set_string('focus-profile', id);
			});
			this._items.set(id, item);
			this._section.addMenuItem(item);
		}

		this._toggle.menu.addMenuItem(this._section);

		this._toggle.connectObject('clicked', () => {
			const active = this._settings.get_string('focus-profile');

			this._settings.set_string('focus-profile', active === 'off' ? lastActiveProfile : 'off');
		}, this);

		this._settings.connectObject('changed::focus-profile', () => this._sync(), this);
		Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
		this._sync();
	}

	_sync() {
		const prevId = this._currentId;
		const profile = getFocusProfile(this._settings.get_string('focus-profile'));

		this._currentId = profile.id;

		if (profile.id !== 'off') {
			lastActiveProfile = profile.id;
		}

		// Manage DND without permanently overwriting user preferences.
		if (profile.dnd) {
			if (savedShowBanners === null) {
				savedShowBanners = this._notifSettings.get_boolean('show-banners');
			}

			if (this._notifSettings.get_boolean('show-banners')) {
				this._notifSettings.set_boolean('show-banners', false);
			}
		} else if (savedShowBanners !== null) {
			this._notifSettings.set_boolean('show-banners', savedShowBanners);
			savedShowBanners = null;
		}

		this._hooks?.setHideBadges?.(profile.hideBadges);
		this._hooks?.setForceFrugal?.(profile.forceFrugal);

		if (profile.timerSec > 0 && prevId !== profile.id) {
			this._hooks?.startIslandTimer?.(profile.timerSec, profile.label);
		} else if (prevId === 'deep' && profile.id === 'off') {
			this._hooks?.stopIslandTimer?.();
		}

		const isActive = profile.id !== 'off';

		this._toggle.checked = isActive;
		this._toggle.subtitle = isActive ? profile.label : null;
		this._toggle.iconName = isActive ? profile.iconName : 'weather-clear-night-symbolic';
		this._indicator.dot.icon_name = this._toggle.iconName;
		this._indicator.dot.visible = isActive;

		for (const [id, item] of this._items) {
			item.setOrnament(id === profile.id ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
		}
	}

	destroy() {
		const disabled = !this._settings?.get_boolean('show-focus');

		if (disabled && savedShowBanners !== null) {
			this._notifSettings.set_boolean('show-banners', savedShowBanners);
			savedShowBanners = null;
		}

		this._hooks?.setHideBadges?.(false);
		this._hooks?.setForceFrugal?.(false);

		this._settings?.disconnectObject(this);
		this._toggle?.disconnectObject(this);
		this._items.clear();
		this._toggle?.destroy();
		this._toggle = null;
		this._indicator?.destroy();
		this._indicator = null;
		this._notifSettings = null;
		this._hooks = null;
	}
}
