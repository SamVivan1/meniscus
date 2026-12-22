import St from 'gi://St';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import { Extension, InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { OsdWindow } from 'resource:///org/gnome/shell/ui/osdWindow.js';

import { GlassPane } from './pane.js';

export default class GlassSurfacesExtension extends Extension {
	enable() {
		// target actor -> GlassPane
		this._panes = new Map();
		this._injections = new InjectionManager();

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
		this._panes = null;
	}

	_sync() {
		this._clear();

		// High Contrast keeps the solid surfaces of the theme.
		if (!St.Settings.get().high_contrast) {
			this._attachAll();
		}
	}

	_clear() {
		this._injections.clear();
		Main.messageTray._bannerBin.disconnectObject(this);
		[...this._panes.values()].forEach(pane => pane.destroy());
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

		const { dash } = Main.overview;

		this._attach(dash._background,
			pane => dash.insert_child_below(pane, dash._background), true);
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

	_attach(target, insert, wallpaperOnly = false) {
		if (this._panes.has(target)) {
			return;
		}

		try {
			const pane = new GlassPane(target, wallpaperOnly);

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
