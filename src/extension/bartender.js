// Bartender: collapses extra third-party top bar icons in _rightBox into a single fluid expanding glass pill.
// Zero polling, zero extra GlassPanes, and restores every hidden indicator on disable/destroy.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import { Spring } from './liquid.js';
import { motionAllowed } from './motion.js';
import {
	bartenderItemProgress,
	isCollapsibleIndicator,
	isCollapsibleRole,
} from './panelToolsData.js';

const AUTO_HIDE_MS = 3000;
const MERGED_CLASSES = [
	'glass-bartender-merged-start',
	'glass-bartender-merged-mid',
	'glass-bartender-merged-end',
];

function clearMergedClasses(actor) {
	if (!actor) {
		return;
	}

	for (const cls of MERGED_CLASSES) {
		actor.remove_style_class_name?.(cls);
	}
}

function resetButtonVisuals(button) {
	if (!button) {
		return;
	}

	button.opacity = 255;
	button.translation_x = 0;
	button.set_scale(1, 1);
	button.remove_style_class_name?.('glass-bartender-item');
	clearMergedClasses(button);
}

export class Bartender {
	constructor(settings) {
		this._settings = settings;
		this._expanded = false;
		this._destroyed = false;
		this._hidden = new Set();
		this._watched = new Set();
		this._autoHideId = 0;
		this._timeline = null;
		this._progress = new Spring(0, 340, 0.72);
		this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;

		this._button = new PanelMenu.Button(0.5, 'Bartender', true);
		this._button.add_style_class_name('glass-bartender-btn');
		this._button.connect('destroy', () => {
			this._destroyed = true;
			this._timeline?.stop();
			this._timeline = null;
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
		this._icon.set_pivot_point(0.5, 0.5);
		this._countLabel = new St.Label({
			style_class: 'glass-bartender-count',
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._countLabel.set_pivot_point(0.5, 0.5);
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

	/** Returns managed containers contiguous with Bartender's button in `_rightBox`, left to right. */
	_contiguousGroup() {
		const rightBox = Main.panel._rightBox;
		const anchorContainer = this._button?.get_parent?.();

		if (!rightBox || !anchorContainer || anchorContainer.get_parent() !== rightBox) {
			return [];
		}

		const children = rightBox.get_children();
		const anchorIdx = children.indexOf(anchorContainer);

		if (anchorIdx < 0) {
			return [];
		}

		const left = [];

		for (let i = anchorIdx - 1; i >= 0; i--) {
			if (this._hidden.has(children[i])) {
				left.unshift(children[i]);
			} else {
				break;
			}
		}

		const right = [];

		for (let i = anchorIdx + 1; i < children.length; i++) {
			if (this._hidden.has(children[i])) {
				right.push(children[i]);
			} else {
				break;
			}
		}

		return [...left, anchorContainer, ...right];
	}

	_setExpanded(expanded) {
		this._expanded = Boolean(expanded);
		this._cancelAutoHide();
		this._progress.target = this._expanded ? 1 : 0;

		if (this._expanded) {
			this._button?.add_style_class_name('glass-bartender-expanded');

			for (const container of this._hidden) {
				container.visible = true;
			}
		} else {
			this._button?.remove_style_class_name('glass-bartender-expanded');
		}

		this._sync();

		if (motionAllowed() && this._button?.mapped) {
			this._startTimeline();
		} else {
			this._timeline?.stop();
			this._progress.settle();
			this._applyFrame();
		}

		if (this._expanded && this._settings.get_boolean('bartender-auto-hide') && !Main.panel.hover) {
			this._scheduleAutoHide();
		}
	}

	_startTimeline() {
		if (!this._button) {
			return;
		}

		if (!this._timeline) {
			this._timeline = new Clutter.Timeline({
				actor: this._button,
				duration: 1000,
				repeat_count: -1,
			});
			this._timeline.connect('new-frame', () => {
				const seconds = this._timeline.get_delta() / 1000;

				this._progress.step(seconds);
				this._applyFrame();

				if (this._progress.rests(0.002)) {
					this._timeline.stop();
					this._applyFrame();
				}
			});
		}

		this._timeline.start();
	}

	_applyFrame() {
		if (this._destroyed || !this._button) {
			return;
		}

		const p = this._progress.value;
		const clampedP = Math.max(0, Math.min(1, p));
		const active = this._expanded || p > 0.002;
		const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;

		this._scale = scale;

		// Smooth chevron rotation (< when collapsed, > when expanded).
		if (this._icon) {
			this._icon.rotation_angle_z = clampedP * 180;
		}

		// Fade and shrink count badge cleanly as the pill begins opening.
		const hasAny = this._hidden.size > 0;

		if (this._countLabel) {
			const countFactor = Math.max(0, 1 - clampedP / 0.35);

			this._countLabel.visible = hasAny && countFactor > 0.02;
			this._countLabel.opacity = Math.round(255 * countFactor);
			this._countLabel.set_scale(0.65 + 0.35 * countFactor, 0.65 + 0.35 * countFactor);
			this._countLabel.text = String(this._hidden.size);
		}

		const anchorContainer = this._button.get_parent();
		const group = this._contiguousGroup();
		const anchorIdx = group.indexOf(anchorContainer);

		// Compute untranslated anchor offset so the unified pill stays pinned on its right edge.
		let anchorOffsetX = 0;

		if (active && anchorContainer && group.length > 1) {
			const ax1 = anchorContainer.allocation.x1;
			const ax2 = anchorContainer.allocation.x2;
			const anchorW = Math.max(0, ax2 - ax1);
			let ux2 = ax2;

			for (const container of group) {
				if (container.visible && container.allocation.x2 > container.allocation.x1) {
					ux2 = Math.max(ux2, container.allocation.x2);
				}
			}

			const collapsedX1 = ux2 - anchorW;

			anchorOffsetX = (collapsedX1 - ax1) * (1 - clampedP);
		}

		this._button.translation_x = anchorOffsetX;
		clearMergedClasses(this._button);

		if (active && group.length > 1) {
			if (anchorIdx === 0) {
				this._button.add_style_class_name('glass-bartender-merged-start');
			} else if (anchorIdx === group.length - 1) {
				this._button.add_style_class_name('glass-bartender-merged-end');
			} else if (anchorIdx > 0) {
				this._button.add_style_class_name('glass-bartender-merged-mid');
			}
		}

		// Order managed items by distance from the chevron so they cascade outward fluidly.
		const itemContainers = [...this._hidden];
		const orderedItems = itemContainers.map(container => {
			const idx = group.indexOf(container);
			const distance = idx >= 0 && anchorIdx >= 0 ? Math.abs(idx - anchorIdx) : 1;
			const isRight = idx >= 0 && anchorIdx >= 0 ? idx > anchorIdx : true;

			return { container, idx, distance, isRight };
		}).sort((a, b) => a.distance - b.distance);

		const total = orderedItems.length;

		for (let i = 0; i < total; i++) {
			const { container, idx, isRight } = orderedItems[i];
			const btn = container.get_first_child();

			if (!active) {
				container.visible = false;
				resetButtonVisuals(btn);
				continue;
			}

			container.visible = true;

			if (!btn) {
				continue;
			}

			btn.add_style_class_name('glass-bartender-item');
			clearMergedClasses(btn);

			if (idx >= 0 && group.length > 1) {
				if (idx === 0) {
					btn.add_style_class_name('glass-bartender-merged-start');
				} else if (idx === group.length - 1) {
					btn.add_style_class_name('glass-bartender-merged-end');
				} else {
					btn.add_style_class_name('glass-bartender-merged-mid');
				}
			}

			const { local, clamped } = bartenderItemProgress(p, i, total);
			const itemScale = 0.72 + 0.28 * local;

			btn.set_pivot_point(0.5, 0.5);
			btn.opacity = Math.round(255 * Math.pow(clamped, 1.35));
			btn.set_scale(itemScale, itemScale);
			btn.translation_x = (1 - local) * (isRight ? -10 : 10) * scale;
		}

		// Share unified pill state with PanelGlass (same convention as dateMenu._glassIslandExpanded).
		const dateMenu = Main.panel.statusArea.dateMenu;

		if (dateMenu) {
			dateMenu._glassBartenderPill = hasAny ? {
				anchorButton: this._button,
				items: group.filter(container => container !== anchorContainer),
				progress: Math.max(0, p),
				active,
			} : null;
			dateMenu._glassPillsRedraw?.();
		}
	}

	_scheduleAutoHide() {
		if (!this._expanded || !this._settings?.get_boolean('bartender-auto-hide') || this._autoHideId) {
			return;
		}

		this._autoHideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, AUTO_HIDE_MS, () => {
			this._autoHideId = 0;

			if (this._expanded && !Main.panel.hover) {
				this._setExpanded(false);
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
					resetButtonVisuals(tracked.get_first_child());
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
		}

		const hasAny = targets.length > 0;

		if (!hasAny && this._expanded) {
			this._expanded = false;
			this._progress.target = 0;
			this._progress.settle();
			this._cancelAutoHide();
		}

		this._button.visible = hasAny;
		this._applyFrame();
	}

	destroy() {
		this._destroyed = true;
		this._timeline?.stop();
		this._timeline = null;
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
				resetButtonVisuals(container.get_first_child());
				container.visible = true;
			} catch {}
		}

		this._hidden.clear();

		const dateMenu = Main.panel.statusArea.dateMenu;

		if (dateMenu) {
			delete dateMenu._glassBartenderPill;
		}

		this._button?.destroy();
		this._button = null;
		dateMenu?._glassPillsRedraw?.();
	}
}
