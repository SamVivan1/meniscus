// Privacy-safe liquid glass on the lock screen.
// Every GlassPane created here looks strictly at dialog._backgroundGroup (the lock screen wallpaper),
// never at global.window_group or overviewGroup, so locked user windows cannot leak through.
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { ModalDialog } from 'resource:///org/gnome/shell/ui/modalDialog.js';
import { UnlockDialog } from 'resource:///org/gnome/shell/ui/unlockDialog.js';
import St from 'gi://St';

import { GlassPane } from './pane.js';

function findUnlockDialog() {
	const search = actor => actor instanceof UnlockDialog ? actor
		: actor.get_children().reduce((found, child) => found ?? search(child), null);

	return Main.layoutManager.screenShieldGroup.get_children().reduce((found, child) => found ?? search(child), null);
}

function isNotificationCard(actor) {
	// Skip St.Bin (such as stock MediaMessage) because a Bin accepts only one child.
	if (!actor || actor instanceof GlassPane || actor instanceof St.Bin
		|| actor.has_style_class_name?.('glass-lock-card')) {
		return false;
	}

	return Boolean(
		actor.has_style_class_name?.('unlock-dialog-notification-source')
		|| actor.has_style_class_name?.('message')
	);
}

export class LockScreenGlass {
	constructor(_settings) {
		this._panes = new Map();
		this._injections = new InjectionManager();
		this._dialog = null;
		this._notificationBox = null;
		this._addedGlassMenus = false;
		this._destroyed = false;

		if (St.Settings.get().high_contrast) {
			return;
		}

		const shield = Main.layoutManager.screenShieldGroup;

		shield.connectObject('child-added', () => this._tryBindDialog(), this);
		this._tryBindDialog();
	}

	_tryBindDialog() {
		if (this._destroyed || this._dialog) {
			return;
		}

		const dialog = findUnlockDialog();

		if (!dialog || !dialog._backgroundGroup) {
			return;
		}

		this._dialog = dialog;
		dialog.connectObject('destroy', () => {
			if (this._dialog === dialog) {
				this._detachDialog();
			}
		}, this);

		if (!Main.uiGroup.has_style_class_name('glass-menus')) {
			Main.uiGroup.add_style_class_name('glass-menus');
			this._addedGlassMenus = true;
		}

		this._watchNotifications(dialog);
		this._hookPopovers(dialog);
	}

	_watchNotifications(dialog) {
		const box = dialog._notificationsBox?._notificationBox;

		if (!box) {
			return;
		}

		this._notificationBox = box;
		box.connectObject('child-added', (_container, child) => {
			this._attachNotification(child, dialog);
		}, this);
		box.get_children().forEach(child => this._attachNotification(child, dialog));
	}

	_attachNotification(child, dialog) {
		if (!isNotificationCard(child)) {
			return;
		}

		this._attach(child, pane => child.insert_child_at_index(pane, 0), dialog);
	}

	_hookPopovers(dialog) {
		const controller = this;
		const { quickSettings } = Main.panel.statusArea;

		if (quickSettings?.menu?._boxPointer) {
			this._attachMenu(quickSettings.menu._boxPointer, dialog);
		}

		this._injections.overrideMethod(BoxPointer.BoxPointer.prototype, 'open',
			original => function (...args) {
				controller._attachMenu(this, dialog);
				return original.apply(this, args);
			});

		this._injections.overrideMethod(ModalDialog.prototype, 'open',
			original => function (...args) {
				if (this.dialogLayout?._dialog) {
					controller._attach(this.dialogLayout._dialog,
						pane => this.dialogLayout._dialog.insert_child_at_index(pane, 0), dialog);
				}

				return original.apply(this, args);
			});
	}

	_attachMenu(boxPointer, dialog) {
		const box = boxPointer?.bin?.get_child?.();

		if (box?.has_style_class_name?.('popup-menu-content')) {
			this._attach(box, pane => box.insert_child_at_index(pane, 0), dialog, { margin: boxPointer.glassMargin });
		}
	}

	_attach(target, insert, dialog, extraOptions = {}) {
		if (this._destroyed || !target || !dialog?._backgroundGroup || this._panes.has(target)) {
			return;
		}

		try {
			const pane = new GlassPane(target, {
				...extraOptions,
				// Privacy invariant: strictly clone only the lock screen wallpaper.
				behind: [dialog._backgroundGroup],
			});

			this._panes.set(target, pane);
			pane.connect('destroy', () => this._panes?.delete(target));
			insert(pane);
		} catch (error) {
			this._panes.get(target)?.destroy();
			target.remove_style_class_name?.('glass-surface');
			console.warn(`glass-surfaces: no lock screen glass for ${target}: ${error.message}`);
		}
	}

	_detachDialog() {
		const panes = [...(this._panes?.values() ?? [])];

		this._panes?.clear();
		panes.forEach(pane => {
			try {
				pane.destroy();
			} catch {}
		});

		try {
			this._notificationBox?.disconnectObject(this);
		} catch {}
		this._notificationBox = null;

		try {
			this._dialog?.disconnectObject(this);
		} catch {}
		this._dialog = null;

		try {
			this._injections?.clear();
		} catch {}

		if (this._addedGlassMenus) {
			try {
				Main.uiGroup.remove_style_class_name('glass-menus');
			} catch {}
			this._addedGlassMenus = false;
		}
	}

	destroy() {
		this._destroyed = true;
		try {
			Main.layoutManager.screenShieldGroup.disconnectObject(this);
		} catch {}
		this._detachDialog();
		this._injections = null;
		this._panes = null;
	}
}
