import St from 'gi://St';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import { Extension, InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { OsdWindow } from 'resource:///org/gnome/shell/ui/osdWindow.js';

import { LiquidDock } from './dock.js';
import { GlassPane } from './pane.js';
import { WindowGlass } from './windows.js';

export default class GlassSurfacesExtension extends Extension {
	enable() {
		// target actor -> GlassPane
		this._panes = new Map();
		this._injections = new InjectionManager();
		this._settings = this.getSettings();
		this._settings.connectObject('changed', () => this._sync(), this);

		St.Settings.get().connectObject('notify::high-contrast', () => this._sync(), this);
		// The scale is baked into every pane, and the wallpaper pane into its monitor.
		Main.layoutManager.connectObject('monitors-changed', () => this._sync(), this);
		St.ThemeContext.get_for_stage(global.stage).connectObject(
			'notify::scale-factor', () => this._sync(), this);

		this._sync();
	}

	disable() {
		St.Settings.get().disconnectObject(this);
		Main.layoutManager.disconnectObject(this);
		St.ThemeContext.get_for_stage(global.stage).disconnectObject(this);
		this._clear();
		this._injections = null;
		this._settings.disconnectObject(this);
		this._settings = null;
		this._panes = null;
	}

	_sync() {
		this._clear();

		if (Main.layoutManager.primaryMonitor && this._settings.get_boolean('show-dock')) {
			this._dock = new LiquidDock(this._settings);
		}

		// High Contrast keeps the solid surfaces of the theme.
		if (!St.Settings.get().high_contrast) {
			this._attachAll();
		}

		this._windows = new WindowGlass(St.Settings.get().high_contrast);
	}

	_clear() {
		this._injections.clear();
		Main.messageTray._bannerBin.disconnectObject(this);
		Main.overview.disconnectObject(this);
		[...this._panes.values()].forEach(pane => pane.destroy());
		this._windows?.destroy();
		this._windows = null;
		this._dock?.remove();
		this._dock = null;
	}

	_attachAll() {
		const extension = this;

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

		const bannerBin = Main.messageTray._bannerBin;

		bannerBin.connectObject('child-added', (_bin, child) => this._attachBanner(child), this);
		bannerBin.get_children().forEach(child => this._attachBanner(child));

		// A closed overview does no layout, so its dash waits until it is needed.
		Main.overview.connectObject('showing', () => this._attachDash(), this);

		if (Main.overview.visible) {
			this._attachDash();
		}

		if (this._dock) {
			const { _background: background } = this._dock;

			this._attach(background,
				pane => background.insert_child_at_index(pane, 0), {margin: this._dock.glassMargin});
			this._dock.setPane(this._panes.get(background) ?? null);
		}
	}

	_attachDash() {
		const { _background: background } = Main.overview.dash;

		this._attach(background,
			pane => background.insert_child_at_index(pane, 0), {wallpaperOnly: true});
	}

	_attachMenu(boxPointer) {
		const box = boxPointer.bin.get_child();

		if (box?.has_style_class_name?.('popup-menu-content')) {
			// Inside the menu itself: box pointers only lay out their one content actor.
			this._attach(box, pane => box.insert_child_at_index(pane, 0));
		}
	}

	_attachBanner(banner) {
		if (banner instanceof GlassPane) {
			return;
		}

		this._attach(banner, pane =>
			Main.messageTray._bannerBin.insert_child_below(pane, banner));
	}

	_attach(target, insert, { wallpaperOnly, margin } = {}) {
		if (this._panes.has(target)) {
			return;
		}

		try {
			const pane = new GlassPane(target, wallpaperOnly, margin);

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
