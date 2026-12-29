// Bartender: collapses extra third-party top bar icons in _rightBox behind a glass chevron pill.
// Zero polling, zero extra GlassPanes, and restores every hidden indicator on disable/destroy.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import { isCollapsibleIndicator, isCollapsibleRole } from './panelToolsData.js';

const AUTO_HIDE_MS = 3000;

export class Bartender {
	constructor(settings) {
		this._settings = settings;
		this._expanded = false;
		this._destroyed = false;
		this._hidden = new Set();
		this._watched = new Set();
		this._autoHideId = 0;

		this._button = new PanelMenu.Button(0.5, 'Bartender', true);
		this._button.add_style_class_name('glass-bartender-btn');
		this._button.connect('destroy', () => {
			this._destroyed = true;
			this._button = null;
			this._icon = null;
			this._countLabel = null;
		});

		const box = new St.BoxLayout({
			style_class: 'glass-bartender-box',
			y_align: Clutter.ActorAlign.CENTER,
		});

		this._icon = new St.Icon({
			style_class: 'system-status-icon glass-tray-arrow',
			icon_name: 'go-previous-symbolic',
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._countLabel = new St.Label({
			style_class: 'glass-bartender-count',
			y_align: Clutter.ActorAlign.CENTER,
		});
		box.add_child(this._icon);
		box.add_child(this._countLabel);
		this._button.add_child(box);

		this._button.connectObject('button-release-event', (_actor, event) => {
			if (event.get_button() === Clutter.BUTTON_PRIMARY) {
				this._setExpanded(!this._expanded);
				return Clutter.EVENT_STOP;
			}

			return Clutter.EVENT_PROPAGATE;
		}, this);

		Main.panel.addToStatusArea('glass-surfaces-bartender', this._button, 0, 'right');

		Main.panel._rightBox.connectObject(
			'child-added', () => this._sync(),
			'child-removed', () => this._sync(),
			this
		);
		Main.panel.connectObject(
			'enter-event', () => this._cancelAutoHide(),
			'leave-event', () => this._scheduleAutoHide(),
			this
		);
		this._settings.connectObject('changed::bartender-auto-hide', () => {
			if (!this._settings.get_boolean('bartender-auto-hide')) {
				this._cancelAutoHide();
			} else if (this._expanded && !Main.panel.hover) {
				this._scheduleAutoHide();
			}
		}, this);

		this._sync();
	}

	_discoverTargets() {
		const rightBox = Main.panel._rightBox;
		const targets = [];

		for (const [role, indicator] of Object.entries(Main.panel.statusArea)) {
			if (!isCollapsibleRole(role)) {
				continue;
			}

			const container = indicator?.container;

			if (!container || container.get_parent() !== rightBox) {
				continue;
			}

			if (!this._watched.has(indicator)) {
				this._watched.add(indicator);
				indicator.connectObject(
					'notify::visible', () => this._sync(),
					'destroy', () => {
						this._watched.delete(indicator);
						this._sync();
					},
					this
				);
			}

			if (isCollapsibleIndicator({
				role,
				indicatorVisible: Boolean(indicator.visible),
				containerVisible: Boolean(container.visible),
				alreadyManaged: this._hidden.has(container),
			})) {
				targets.push(container);
			}
		}

		return targets;
	}

	_setExpanded(expanded) {
		this._expanded = Boolean(expanded);
		this._cancelAutoHide();
		this._sync();

		if (this._expanded && this._settings.get_boolean('bartender-auto-hide') && !Main.panel.hover) {
			this._scheduleAutoHide();
		}
	}

	_scheduleAutoHide() {
		if (!this._expanded || !this._settings?.get_boolean('bartender-auto-hide') || this._autoHideId) {
			return;
		}

		this._autoHideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, AUTO_HIDE_MS, () => {
			this._autoHideId = 0;

			if (this._expanded && !Main.panel.hover) {
				this._expanded = false;
				this._sync();
			}

			return GLib.SOURCE_REMOVE;
		});
	}

	_cancelAutoHide() {
		if (this._autoHideId) {
			GLib.source_remove(this._autoHideId);
			this._autoHideId = 0;
		}
	}

	_sync() {
		if (this._destroyed || !this._button) {
			return;
		}

		const rightBox = Main.panel._rightBox;

		for (const indicator of [...this._watched]) {
			if (indicator?.container?.get_parent?.() !== rightBox) {
				try {
					indicator.disconnectObject(this);
				} catch {}
				this._watched.delete(indicator);
			}
		}

		const targets = this._discoverTargets();
		const targetSet = new Set(targets);

		for (const tracked of [...this._hidden]) {
			if (!targetSet.has(tracked)) {
				try {
					tracked.disconnectObject(this);
				} catch {}
				this._hidden.delete(tracked);

				try {
					tracked.visible = true;
				} catch {}
			}
		}

		for (const container of targets) {
			if (!this._hidden.has(container)) {
				this._hidden.add(container);
				container.connectObject('destroy', () => {
					this._hidden.delete(container);
				}, this);
			}

			container.visible = this._expanded;
		}

		const hasAny = targets.length > 0;

		if (!hasAny && this._expanded) {
			this._expanded = false;
			this._cancelAutoHide();
		}

		this._button.visible = hasAny;
		this._icon.icon_name = this._expanded ? 'go-next-symbolic' : 'go-previous-symbolic';
		this._countLabel.visible = !this._expanded && targets.length > 0;
		this._countLabel.text = String(targets.length);
		Main.panel.statusArea.dateMenu?._glassPillsRedraw?.();
	}

	destroy() {
		this._destroyed = true;
		this._cancelAutoHide();
		this._settings?.disconnectObject(this);
		Main.panel._rightBox?.disconnectObject(this);
		Main.panel?.disconnectObject(this);
		this._button?.disconnectObject(this);

		for (const indicator of this._watched) {
			try {
				indicator.disconnectObject(this);
			} catch {}
		}

		this._watched.clear();

		for (const container of this._hidden) {
			try {
				container.disconnectObject(this);
			} catch {}
			try {
				container.visible = true;
			} catch {}
		}

		this._hidden.clear();
		this._button?.destroy();
		this._button = null;
		Main.panel.statusArea.dateMenu?._glassPillsRedraw?.();
	}
}
