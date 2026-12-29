// Dynamic Island integrated with the top-bar clock pill.
// Stage 1 morphs the existing clock pill inside PanelGlass (0 extra blur passes).
// Stage 2 is a non-modal hover pop-down card with a single lazy GlassPane (0 idle GPU cost).
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
	IslandQueue,
	batteryTone,
} from './islandData.js';
import {
	AudioWatcher,
	BluetoothWatcher,
	DriveWatcher,
	IslandTestService,
	SleepWatcher,
	UPowerWatcher,
} from './islandWatchers.js';
import { Spring } from './liquid.js';
import { motion, motionAllowed } from './motion.js';
import { GlassPane } from './pane.js';
import { perf } from './perf.js';

const PILL_STIFFNESS = 320;
const PILL_DAMPING = 0.72;
const CARD_STIFFNESS = 300;
const CARD_DAMPING = 0.74;
const CARD_MARGIN = 40;
const CARD_SHADOW = 0.3;
const CARD_GAP = 6;
const CARD_OFFSET_Y = -10;

const HOVER_DWELL_MS = 250;
const LEAVE_GRACE_MS = 180;
const RESUME_TAIL_MS = 1200;

const mix = (from, to, part) => from + (to - from) * part;
const ramp = (value, from, to) => Math.clamp((value - from) / (to - from), 0, 1);

function setToneClass(actor, tone) {
	if (actor._toneClass === tone) {
		return;
	}

	actor._toneClass = tone;

	for (const name of ['good', 'warm', 'hot']) {
		if (name === tone) {
			actor.add_style_class_name(name);
		} else {
			actor.remove_style_class_name(name);
		}
	}
}

const ISLAND_ICON_FILES = {
	'audio-headset-symbolic': 'island-tws-symbolic',
	'audio-headphones-symbolic': 'island-headphones-symbolic',
	'audio-speakers-symbolic': 'island-speakers-symbolic',
	'input-mouse-symbolic': 'island-mouse-symbolic',
	'input-keyboard-symbolic': 'island-keyboard-symbolic',
	'input-gaming-symbolic': 'island-gaming-symbolic',
	'phone-symbolic': 'island-phone-symbolic',
	'input-tablet-symbolic': 'island-tablet-symbolic',
	'bluetooth-active-symbolic': 'island-bluetooth-symbolic',
	'bluetooth-disabled-symbolic': 'island-bluetooth-off-symbolic',
	'ac-adapter-symbolic': 'island-charger-symbolic',
	'battery-full-charged-symbolic': 'island-battery-symbolic',
	'battery-good-symbolic': 'island-battery-symbolic',
	'drive-removable-media-symbolic': 'island-drive-symbolic',
	'video-display-symbolic': 'island-display-symbolic',
	'audio-card-symbolic': 'island-dac-symbolic',
	'media-eject-symbolic': 'island-eject-symbolic',
	'folder-open-symbolic': 'island-open-symbolic',
	'audio-volume-muted-symbolic': 'island-mute-symbolic',
	'audio-volume-high-symbolic': 'island-unmute-symbolic',
};

const iconCache = new Map();

function resolveIcon(extPath, iconName) {
	const name = String(iconName || 'bluetooth-active-symbolic');
	const cacheKey = `${extPath ?? ''}:${name}`;
	const cached = iconCache.get(cacheKey);

	if (cached) {
		return cached;
	}

	const mapped = ISLAND_ICON_FILES[name];
	let gicon = null;

	if (extPath && mapped) {
		const file = Gio.File.new_for_path(`${extPath}/icons/${mapped}.svg`);

		if (file.query_exists(null)) {
			gicon = Gio.FileIcon.new(file);
		}
	}

	gicon ??= Gio.ThemedIcon.new(name);
	iconCache.set(cacheKey, gicon);
	return gicon;
}

function nowMs() {
	return GLib.get_monotonic_time() / 1000;
}

/** Circular battery progress ring rendered via Cairo only when its percentage changes. */
const BatteryRing = GObject.registerClass(
	class GlassSurfacesBatteryRing extends St.Widget {
		_init(compact = false) {
			super._init({
				style_class: compact ? 'glass-island-ring compact' : 'glass-island-ring',
				layout_manager: new Clutter.BinLayout(),
				y_align: Clutter.ActorAlign.CENTER,
			});
			this._compact = compact;
			this._percentage = null;
			this._area = new St.DrawingArea({ x_expand: true, y_expand: true });
			this._area.connect('repaint', () => this._paint());
			this.add_child(this._area);

			if (!compact) {
				this._label = new St.Label({
					style_class: 'glass-island-ring-label',
					x_expand: true,
					y_expand: true,
					x_align: Clutter.ActorAlign.CENTER,
					y_align: Clutter.ActorAlign.CENTER,
				});
				this.add_child(this._label);
			}

			this.connect('style-changed', () => this._area.queue_repaint());
		}

		setPercentage(percentage) {
			const next = Number.isFinite(percentage) ? Math.max(0, Math.min(100, Math.round(percentage))) : null;

			if (next === this._percentage) {
				return;
			}

			this._percentage = next;
			setToneClass(this, batteryTone(next));

			if (this._label) {
				this._label.text = next === null ? '' : `${next}%`;
			}

			this._area.queue_repaint();
		}

		_paint() {
			const context = this._area.get_context();
			const [width, height] = this._area.get_surface_size();
			const size = Math.min(width, height);

			if (size <= 0) {
				context.$dispose();
				return;
			}

			const { red, green, blue } = this.get_theme_node().get_foreground_color();
			const thick = this._compact ? Math.max(2, size / 6.5) : Math.max(3, size / 10);
			const radius = (size - thick) / 2;
			const start = -Math.PI / 2;
			const part = this._percentage === null ? 0 : this._percentage / 100;

			context.setLineWidth(thick);
			context.setLineCap(1); // Cairo.LineCap.ROUND

			context.setSourceRGBA(red / 255, green / 255, blue / 255, 0.22);
			context.arc(width / 2, height / 2, radius, 0, Math.PI * 2);
			context.stroke();

			if (part > 0) {
				context.setSourceRGBA(red / 255, green / 255, blue / 255, 1);
				context.arc(width / 2, height / 2, radius, start, start + part * Math.PI * 2);
				context.stroke();
			}

			context.$dispose();
		}
	}
);

/**
 * Wraps dateMenu._clockDisplay inside the top bar so the clock pill itself
 * smoothly morphs into a compact device notification and back on a single Spring.
 */
const IslandMorph = GObject.registerClass(
	class GlassSurfacesIslandMorph extends St.Widget {
		_init(clockDisplay, extPath) {
			super._init({
				style_class: 'clock glass-island-pill',
				clip_to_allocation: true,
			});
			this._clock = clockDisplay;
			this._extPath = extPath;
			this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
			this._part = new Spring(0, PILL_STIFFNESS, PILL_DAMPING);
			this._fg = false;

			// Build compact inline notification strip.
			this._compact = new St.BoxLayout({
				style_class: 'glass-island-compact',
				y_align: Clutter.ActorAlign.CENTER,
				visible: false,
				opacity: 0,
			});

			this._icon = new St.Icon({
				style_class: 'glass-island-icon',
				gicon: resolveIcon(this._extPath, 'bluetooth-active-symbolic'),
				y_align: Clutter.ActorAlign.CENTER,
			});

			this._title = new St.Label({
				style_class: 'glass-island-title',
				y_align: Clutter.ActorAlign.CENTER,
			});
			this._title.clutter_text.ellipsize = Pango.EllipsizeMode.END;

			this._status = new St.Label({
				style_class: 'glass-island-status',
				y_align: Clutter.ActorAlign.CENTER,
				visible: false,
			});

			this._batteryBox = new St.BoxLayout({
				style_class: 'glass-island-battery-badge',
				y_align: Clutter.ActorAlign.CENTER,
				visible: false,
			});
			this._batteryRing = new BatteryRing(true);
			this._batteryLabel = new St.Label({
				style_class: 'glass-island-battery-text',
				y_align: Clutter.ActorAlign.CENTER,
			});
			this._batteryBox.add_child(this._batteryRing);
			this._batteryBox.add_child(this._batteryLabel);

			this._compact.add_child(this._icon);
			this._compact.add_child(this._title);
			this._compact.add_child(this._status);
			this._compact.add_child(this._batteryBox);

			this.add_child(this._clock);
			this.add_child(this._compact);

			this._timeline = new Clutter.Timeline({ actor: this, duration: 1000, repeat_count: -1 });
			this._timeline.connect('new-frame', () => this._tick(this._timeline.get_delta() / 1000));

			this.connect('destroy', () => {
				this._timeline.stop();
				this._endFg();
			});
		}

		setItem(item) {
			let dirty = false;
			const gicon = resolveIcon(this._extPath, item.iconName);

			if (this._icon.gicon !== gicon) {
				this._icon.gicon = gicon;
				dirty = true;
			}

			if (this._title.text !== item.title) {
				this._title.text = item.title;
				dirty = true;
			}

			const disconnected = item.state === 'disconnected';

			setToneClass(this, disconnected ? 'hot' : null);

			if (disconnected) {
				if (this._status.text !== 'Disconnected') {
					this._status.text = 'Disconnected';
					dirty = true;
				}

				if (!this._status.visible) {
					this._status.visible = true;
					dirty = true;
				}
			} else if (this._status.visible) {
				this._status.visible = false;
				dirty = true;
			}

			if (this.setBattery(item.battery, disconnected, false)) {
				dirty = true;
			}

			if (!this._compact.visible) {
				this._compact.visible = true;
				dirty = true;
			}

			if (dirty) {
				this.queue_relayout();
			}
		}

		setBattery(percentage, disconnected = false, relayout = true) {
			const hasBattery = !disconnected && Number.isFinite(percentage);
			let dirty = false;

			if (this._batteryBox.visible !== hasBattery) {
				this._batteryBox.visible = hasBattery;
				dirty = true;
			}

			if (hasBattery) {
				const rounded = Math.max(0, Math.min(100, Math.round(percentage)));
				const text = `${rounded}%`;

				this._batteryRing.setPercentage(rounded);

				if (this._batteryLabel.text !== text) {
					this._batteryLabel.text = text;
					dirty = true;
				}

				setToneClass(this._batteryBox, batteryTone(rounded));
			}

			if (dirty && relayout) {
				this.queue_relayout();
			}

			return dirty;
		}

		setOpen(open, immediate = false) {
			this._part.target = open ? 1 : 0;

			if (open) {
				this._compact.visible = true;
			}

			if (immediate || !motionAllowed() || !this.mapped) {
				this._timeline.stop();
				this._endFg();
				this._part.settle();
				this._syncIdleState();
				this.queue_relayout();
				return;
			}

			this._part.tune(PILL_STIFFNESS, perf.damping(Math.max(0.5, 1 - (1 - PILL_DAMPING) * motion.strength)));
			this._beginFg();
			this._timeline.start();
		}

		_beginFg() {
			if (!this._fg) {
				this._fg = true;
				perf.beginForeground();
			}
		}

		_endFg() {
			if (this._fg) {
				this._fg = false;
				perf.endForeground();
			}
		}

		_syncIdleState() {
			if (this._part.target === 0 && this._part.value <= 0.002) {
				this._compact.visible = false;
				this._compact.opacity = 0;
				this._clock.opacity = 255;
				setToneClass(this, null);
			}
		}

		_tick(seconds) {
			perf.sample(seconds);
			this._part.step(Math.min(seconds, 1 / 30));

			if (this._part.rests(0.002)) {
				this._timeline.stop();
				this._endFg();
				this._syncIdleState();
			}

			this.queue_relayout();
		}

		_maxAlertWidth() {
			const monitorWidth = Main.layoutManager.primaryMonitor?.width ?? 1280;

			return Math.min(340 * this._scale, monitorWidth * 0.36);
		}

		_clockWidth(forHeight) {
			return this._clock.get_preferred_width(forHeight);
		}

		_alertWidth(forHeight) {
			const [, nat] = this._compact.get_preferred_width(forHeight);

			return Math.min(nat, this._maxAlertWidth());
		}

		vfunc_get_preferred_width(forHeight) {
			const node = this.get_theme_node();
			const contentForHeight = forHeight >= 0 ? node.adjust_for_height(forHeight) : -1;
			const [clockMin, clockNat] = this._clockWidth(contentForHeight);
			const part = this._part.value;

			if (part <= 0.001 && !this._compact.visible) {
				return node.adjust_preferred_width(clockMin, clockNat);
			}

			const alertNat = this._alertWidth(contentForHeight);
			const wide = Math.max(1, Math.round(mix(clockNat, alertNat, part)));

			return node.adjust_preferred_width(Math.min(clockMin, wide), wide);
		}

		vfunc_get_preferred_height(forWidth) {
			const node = this.get_theme_node();
			const contentForWidth = forWidth >= 0 ? node.adjust_for_width(forWidth) : -1;
			const [clockMin, clockNat] = this._clock.get_preferred_height(contentForWidth);
			const [compactMin, compactNat] = this._compact.visible
				? this._compact.get_preferred_height(contentForWidth)
				: [0, 0];

			return node.adjust_preferred_height(
				Math.max(clockMin, compactMin),
				Math.max(clockNat, compactNat)
			);
		}

		vfunc_allocate(box) {
			this.set_allocation(box);

			const content = this.get_theme_node().get_content_box(box);
			const availW = content.get_width();
			const availH = content.get_height();
			const part = this._part.value;

			const [, clockNatW] = this._clock.get_preferred_width(availH);
			const [, clockNatH] = this._clock.get_preferred_height(-1);
			const clockW = Math.min(availW, clockNatW);
			const clockX = content.x1 + Math.round((availW - clockW) / 2);
			const clockY = content.y1 + Math.round((availH - clockNatH) / 2);

			this._clock.allocate(new Clutter.ActorBox({
				x1: clockX,
				y1: clockY,
				x2: clockX + clockW,
				y2: clockY + clockNatH,
			}));
			this._clock.opacity = Math.round(255 * ramp(1 - part, 0.4, 1));

			if (this._compact.visible) {
				const [, compactNatW] = this._compact.get_preferred_width(availH);
				const [, compactNatH] = this._compact.get_preferred_height(-1);
				const compactW = Math.min(availW, compactNatW);
				const compactX = content.x1 + Math.round((availW - compactW) / 2);
				const compactY = content.y1 + Math.round((availH - compactNatH) / 2);

				this._compact.allocate(new Clutter.ActorBox({
					x1: compactX,
					y1: compactY,
					x2: compactX + compactW,
					y2: compactY + compactNatH,
				}));
				this._compact.opacity = Math.round(255 * ramp(part, 0.35, 0.95));
			}
		}
	}
);

/**
 * True continuous single-surface Dynamic Island.
 * Sits on uiGroup above panelBox, anchored at the exact top edge of the clock pill so the pill
 * seamlessly expands into the card with FLIP shared-element glide and zero redundant chrome.
 */
const UnifiedIsland = GObject.registerClass({
	Signals: { 'action-invoked': {}, 'header-clicked': {} },
}, class GlassSurfacesUnifiedIsland extends St.Widget {
	_init(extPath) {
		super._init({
			style_class: 'glass-card glass-island-card',
			layout_manager: new Clutter.BinLayout(),
			reactive: true,
			track_hover: true,
			visible: false,
		});
		this._extPath = extPath;
		this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
		this._part = new Spring(0, 300, 0.76);
		this._open = false;
		this._fg = false;
		this._pane = null;
		this._anchor = null;
		this._dateMenu = null;
		this._start = { x: 0, y: 0, w: 120, h: 32 };
		this._end = { x: 0, y: 0, w: 324, h: 120 };

		this._body = new St.BoxLayout({
			style_class: 'glass-island-card-body',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
		});

		this._head = new St.BoxLayout({
			style_class: 'glass-island-card-head',
			y_align: Clutter.ActorAlign.CENTER,
			x_expand: true,
		});

		this._iconBadge = new St.Widget({
			style_class: 'glass-island-icon-badge',
			layout_manager: new Clutter.BinLayout(),
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._iconBadge.set_pivot_point(0.5, 0.5);
		this._icon = new St.Icon({
			style_class: 'glass-island-card-icon',
			gicon: resolveIcon(this._extPath, 'bluetooth-active-symbolic'),
			x_align: Clutter.ActorAlign.CENTER,
			y_align: Clutter.ActorAlign.CENTER,
			x_expand: true,
			y_expand: true,
		});
		this._iconBadge.add_child(this._icon);

		this._meta = new St.BoxLayout({
			style_class: 'glass-island-card-meta',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});
		this._title = new St.Label({
			style_class: 'glass-island-card-title',
			x_align: Clutter.ActorAlign.START,
		});
		this._title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
		this._title.set_pivot_point(0, 0.5);
		this._subtitle = new St.Label({
			style_class: 'glass-island-card-sub',
			x_align: Clutter.ActorAlign.START,
		});
		this._subtitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
		this._meta.add_child(this._title);
		this._meta.add_child(this._subtitle);

		this._ring = new BatteryRing(false);
		this._ring.set_pivot_point(0.5, 0.5);
		this._ring.visible = false;

		this._head.add_child(this._iconBadge);
		this._head.add_child(this._meta);
		this._head.add_child(this._ring);

		this._actions = new St.BoxLayout({
			style_class: 'glass-chips glass-island-actions',
			x_expand: true,
			visible: false,
		});

		this._body.add_child(this._head);
		this._body.add_child(this._actions);
		this.add_child(this._body);

		// Add above panelBox so the expanded island cleanly consumes the top-bar clock slot.
		// GlassPane is created lazily on first open() so zero idle clones/blur/lens exist.
		Main.layoutManager.uiGroup.add_child(this);

		this.connect('button-release-event', (_actor, event) => {
			if (event.get_button() !== Clutter.BUTTON_PRIMARY) {
				return Clutter.EVENT_PROPAGATE;
			}

			let target = event.get_source();

			while (target && target !== this) {
				if (target === this._actions) {
					return Clutter.EVENT_PROPAGATE;
				}

				target = target.get_parent();
			}

			this.emit('header-clicked');
			return Clutter.EVENT_STOP;
		});

		this._timeline = new Clutter.Timeline({ actor: this, duration: 1000, repeat_count: -1 });
		this._timeline.connect('new-frame', () => this._tick(this._timeline.get_delta() / 1000));

		this.connect('destroy', () => {
			this._timeline.stop();
			this._endFg();
			this._releaseAnchor();
			this._pane = null;
		});
	}

	get isOpen() {
		return this._open;
	}

	setItem(item, anchor, dateMenu) {
		this._anchor = anchor;
		this._dateMenu = dateMenu;
		this._icon.gicon = resolveIcon(this._extPath, item.iconName);
		this._title.text = item.title;
		this._subtitle.text = item.subtitle;

		const disconnected = item.state === 'disconnected';

		setToneClass(this._iconBadge, disconnected ? 'hot' : batteryTone(item.battery));
		this.setBattery(item.battery, disconnected);
		this._rebuildActions(item.actions);

		if (this.visible) {
			this._measureGeometry();
			this.set_position(this._end.x, this._end.y);
			this.set_size(this._end.w, this._end.h);
			this._apply(this._part.value);
		}
	}

	setBattery(percentage, disconnected = false) {
		const hasBattery = !disconnected && Number.isFinite(percentage);

		this._ring.visible = hasBattery;

		if (hasBattery) {
			this._ring.setPercentage(percentage);
			setToneClass(this._iconBadge, batteryTone(percentage));
		}
	}

	_rebuildActions(actions) {
		this._actions.destroy_all_children();

		if (!Array.isArray(actions) || actions.length === 0) {
			this._actions.visible = false;
			return;
		}

		for (const action of actions) {
			const row = new St.BoxLayout({ y_align: Clutter.ActorAlign.CENTER });

			if (action.iconName) {
				row.add_child(new St.Icon({
					gicon: resolveIcon(this._extPath, action.iconName),
					y_align: Clutter.ActorAlign.CENTER,
				}));
			}

			row.add_child(new St.Label({ text: action.label, y_align: Clutter.ActorAlign.CENTER }));

			const button = new St.Button({
				style_class: 'glass-chip glass-island-chip',
				can_focus: true,
				x_expand: true,
				child: row,
			});

			button.connect('clicked', () => {
				try {
					action.run?.();
				} catch (error) {
					console.warn(`glass-surfaces: Island action failed: ${error.message}`);
				}

				this.emit('action-invoked');
			});
			this._actions.add_child(button);
		}

		this._actions.visible = true;
	}

	_measureGeometry() {
		const monitor = Main.layoutManager.primaryMonitor;

		if (!monitor || !this._anchor?.mapped) {
			return;
		}

		const rim = this._anchor.get_theme_node().get_border_width(St.Side.TOP);
		const [px, py] = this._anchor.get_transformed_position();
		const [pw, ph] = this._anchor.get_transformed_size();

		this._start = {
			x: Math.round(px + rim),
			y: Math.round(py + rim),
			w: Math.max(40, Math.round(pw - 2 * rim)),
			h: Math.max(24, Math.round(ph - 2 * rim)),
		};

		const [, natW] = this.get_preferred_width(-1);
		const [, natH] = this.get_preferred_height(natW);
		const endW = Math.max(natW, 324 * this._scale);
		const endH = Math.max(natH, this._start.h);
		const margin = 12 * this._scale;
		const idealX = Math.round(this._start.x + this._start.w / 2 - endW / 2);

		this._end = {
			x: Math.clamp(idealX, monitor.x + margin, monitor.x + monitor.width - endW - margin),
			y: this._start.y,
			w: endW,
			h: endH,
		};
	}

	_claimAnchor() {
		if (this._dateMenu) {
			this._dateMenu._glassIslandExpanded = true;
		}

		if (this._anchor) {
			this._anchor.opacity = 0;
		}

		this._dateMenu?._glassPillsRedraw?.();
	}

	_releaseAnchor() {
		if (this._dateMenu) {
			this._dateMenu._glassIslandExpanded = false;
		}

		if (this._anchor) {
			this._anchor.opacity = 255;
		}

		this._dateMenu?._glassPillsRedraw?.();
	}

	_ensurePane() {
		if (this._pane || St.Settings.get().high_contrast) {
			return;
		}

		try {
			this._pane = new GlassPane(this, { margin: CARD_MARGIN });
			this._pane.connect('destroy', () => {
				this._pane = null;
			});
			this.insert_child_at_index(this._pane, 0);
		} catch (error) {
			console.warn(`glass-surfaces: no glass for Island card: ${error.message}`);
			this._pane = null;
		}
	}

	open(anchor, dateMenu, immediate = false) {
		this._ensurePane();
		this._anchor = anchor;
		this._dateMenu = dateMenu;
		this._open = true;
		this._measureGeometry();
		this.set_position(this._end.x, this._end.y);
		this.set_size(this._end.w, this._end.h);
		this._claimAnchor();
		this.visible = true;
		this._part.target = 1;

		if (immediate || !motionAllowed()) {
			this._timeline.stop();
			this._endFg();
			this._part.settle();
			this._apply(1);
			return;
		}

		this._part.tune(300, perf.damping(Math.max(0.55, 1 - (1 - 0.76) * motion.strength)));
		this._apply(this._part.value);
		this._beginFg();
		this._timeline.start();
	}

	close(immediate = false) {
		if (!this.visible && !this._open) {
			this._releaseAnchor();
			return;
		}

		this._open = false;
		this._part.target = 0;

		if (immediate || !motionAllowed()) {
			this._timeline.stop();
			this._endFg();
			this._part.settle();
			this._finishClose();
			return;
		}

		this._part.tune(300, perf.damping(Math.max(0.55, 1 - (1 - 0.76) * motion.strength)));
		this._beginFg();
		this._timeline.start();
	}

	_finishClose() {
		this._body.remove_clip();
		this._iconBadge.set_scale(1, 1);
		this._iconBadge.set_translation(0, 0, 0);
		this._title.set_scale(1, 1);
		this._title.set_translation(0, 0, 0);
		this._subtitle.opacity = 255;
		this._subtitle.set_translation(0, 0, 0);
		this._ring.set_scale(1, 1);
		this._ring.set_translation(0, 0, 0);
		this._actions.opacity = 255;
		this._actions.set_translation(0, 0, 0);
		this.visible = false;
		this._releaseAnchor();
	}

	_beginFg() {
		if (!this._fg) {
			this._fg = true;
			perf.beginForeground();
		}
	}

	_endFg() {
		if (this._fg) {
			this._fg = false;
			perf.endForeground();
		}
	}

	_tick(seconds) {
		perf.sample(seconds);
		this._part.step(Math.min(seconds, 1 / 30));

		if (!this._open && this._part.value < 0.02) {
			this._timeline.stop();
			this._endFg();
			this._part.settle();
			this._finishClose();
			return;
		}

		if (this._part.rests(0.002)) {
			this._timeline.stop();
			this._endFg();
			this._apply(this._part.value);
			return;
		}

		this._apply(this._part.value);
	}

	_apply(part) {
		const clamped = Math.clamp(part, 0, 1);
		const inv = 1 - clamped;
		const { x: sx, w: sw, h: sh } = this._start;
		const { x: ex, w: ew, h: eh } = this._end;
		const curW = Math.max(1, mix(sw, ew, part));
		const curH = Math.max(1, mix(sh, eh, part));
		const curX = mix(sx - ex, 0, part);
		const endRadius = 26 * this._scale;
		const curRadius = Math.min(curH / 2, mix(sh / 2, endRadius, part));

		// Single morphing liquid glass pane anchored at the top-bar pill's exact top edge.
		if (this._pane) {
			this._pane.setShape({
				glass_grow_x: (curW - ew) / 2,
				glass_grow_y: (curH - eh) / 2,
				glass_shift_x: curX + (curW - ew) / 2,
				glass_shift_y: (curH - eh) / 2,
				glass_radius: curRadius,
				glass_shadow: mix(0.22, 0.34, clamped),
			}, 0);
		}

		// Clip inner content cleanly to the morphing glass silhouette.
		if (clamped < 0.995) {
			this._body.set_clip(curX, 0, curW, curH);
		} else {
			this._body.remove_clip();
		}

		// Shared-element continuous glide: icon, title, and battery ring travel smoothly from pill to card.
		const startLeft = sx - ex;
		const startCenterY = sh / 2;
		const headShiftY = startCenterY - 36 * this._scale;

		const iconScale = mix(0.45, 1, clamped);

		this._iconBadge.set_scale(iconScale, iconScale);
		this._iconBadge.set_translation(mix(startLeft + 4 * this._scale, 0, clamped), mix(headShiftY, 0, clamped), 0);

		const titleScale = mix(0.92, 1, clamped);

		this._title.set_scale(titleScale, titleScale);
		this._title.set_translation(mix(startLeft * 0.45, 0, clamped), mix(headShiftY + 6 * this._scale, 0, clamped), 0);

		this._subtitle.opacity = Math.round(255 * ramp(clamped, 0.45, 0.95));
		this._subtitle.set_translation(0, mix(-6 * this._scale, 0, clamped), 0);

		const ringScale = mix(0.42, 1, clamped);

		this._ring.set_scale(ringScale, ringScale);
		this._ring.set_translation(mix((sx + sw - (ex + ew)) - 4 * this._scale, 0, clamped), mix(headShiftY, 0, clamped), 0);

		this._actions.opacity = Math.round(255 * ramp(clamped, 0.5, 1.0));
		this._actions.set_translation(0, mix(-10 * this._scale, 0, clamped), 0);

		if (inv <= 0.001) {
			this._body.remove_clip();
		}
	}
});

/** Top-bar Dynamic Island module loaded by modules.js when show-island is enabled. */
export class Island {
	static onLock = false;

	constructor(settings, path) {
		this._settings = settings;
		this._path = path;
		this._queue = new IslandQueue();
		this._watchers = new Map();
		this._timers = new Set();
		this._dismissTimer = 0;
		this._dwellTimer = 0;
		this._leaveTimer = 0;

		const { dateMenu } = Main.panel.statusArea;

		if (!dateMenu?._clockDisplay) {
			return;
		}

		this._dateMenu = dateMenu;
		this._clockDisplay = dateMenu._clockDisplay;
		this._clockParent = this._clockDisplay.get_parent();
		this._clockIndex = this._clockParent.get_children().indexOf(this._clockDisplay);

		// Wrap _clockDisplay inside IslandMorph so PanelGlass and Melt see one expanding pill.
		this._clockDisplay.remove_style_class_name('clock');
		this._clockDisplay.add_style_class_name('glass-island-clock');
		this._clockParent.remove_child(this._clockDisplay);

		this._pill = new IslandMorph(this._clockDisplay, this._path);
		// Set before inserting into clock-display-box so PanelGlass._bindClock() picks up _pill immediately.
		this._dateMenu._glassIslandPill = this._pill;
		this._clockParent.insert_child_at_index(this._pill, Math.max(0, this._clockIndex));
		this._dateMenu._glassPillsRedraw?.();

		this._card = new UnifiedIsland(this._path);
		this._card.connectObject(
			'notify::hover', () => this._onHoverChanged(),
			'action-invoked', () => this._dismissAll(false),
			'header-clicked', () => {
				const menu = this._dateMenu?.menu;

				this._dismissAll(true);
				menu?.open(true);
			},
			this
		);

		this._dateMenu.connectObject('notify::hover', () => this._onHoverChanged(), this);
		this._dateMenu.menu.connectObject('open-state-changed', (_menu, isOpen) => {
			if (isOpen) {
				this._dismissAll(true);
			}
		}, this);

		this._settings.connectObject('changed', (_settings, key) => {
			if (key.startsWith('island-')) {
				this._syncWatchers();
			}
		}, this);

		this._sleep = new SleepWatcher({
			onWake: () => this._queue.noteWake(nowMs()),
		});
		this._testService = new IslandTestService({
			onTrigger: event => this._handleEvent(event),
			onUpdateBattery: payload => this._handleBattery(payload),
			onSetExpanded: expanded => this._setExpandedForTest(expanded),
			onDismiss: () => this._dismissAll(false),
		});

		this._syncWatchers();
	}

	_syncWatchers() {
		const showDisconnected = () => this._settings.get_boolean('island-disconnected');
		const specs = [
			['island-bluetooth', () => new BluetoothWatcher({
				onEvent: event => this._handleEvent(event),
				onBattery: payload => this._handleBattery(payload),
				showDisconnected,
			})],
			['island-power', () => new UPowerWatcher({
				onEvent: event => this._handleEvent(event),
				onBattery: payload => this._handleBattery(payload),
				showDisconnected,
			})],
			['island-drives', () => new DriveWatcher({
				onEvent: event => this._handleEvent(event),
				showDisconnected,
			})],
			['island-audio', () => new AudioWatcher({
				onEvent: event => this._handleEvent(event),
			})],
		];

		for (const [key, create] of specs) {
			const enabled = this._settings.get_boolean(key);
			const existing = this._watchers.get(key);

			if (enabled && !existing) {
				try {
					this._watchers.set(key, create());
				} catch (error) {
					console.warn(`glass-surfaces: ${key} watcher unavailable: ${error.message}`);
				}
			} else if (!enabled && existing) {
				existing.destroy();
				this._watchers.delete(key);
			}
		}
	}

	_handleEvent(rawEvent) {
		if (!this._pill || this._dateMenu?.menu.isOpen) {
			return;
		}

		const result = this._queue.push(rawEvent, nowMs());

		if (result.action === 'show') {
			this._showItem(result.item);
		} else if (result.action === 'update') {
			this._pill.setItem(result.item);
			this._card.setItem(result.item, this._pill, this._dateMenu);
			this._scheduleDismiss(result.item.durationMs);
		}
	}

	_handleBattery(payload) {
		const result = this._queue.updateBattery(payload);

		if (result.matched && result.isActive) {
			this._pill?.setBattery(result.item.battery, false);
			this._card?.setBattery(result.item.battery, false);
		}
	}

	_showItem(item) {
		this._pill.setItem(item);
		this._card.setItem(item, this._pill, this._dateMenu);
		this._pill.setOpen(true);

		if (this._isHovered() && this._settings.get_boolean('island-hover-expand')) {
			this._cancelDismiss();
			this._card.open(this._pill, this._dateMenu);
		} else {
			this._scheduleDismiss(item.durationMs);
		}
	}

	_setExpandedForTest(expanded) {
		if (!this._queue.active) {
			return;
		}

		if (expanded) {
			this._cancelDismiss();
			this._card.open(this._pill, this._dateMenu);
		} else {
			this._card.close();
			this._scheduleDismiss(RESUME_TAIL_MS);
		}
	}

	_isHovered() {
		return Boolean(this._dateMenu?.hover || this._card?.hover);
	}

	_onHoverChanged() {
		if (!this._queue.active) {
			return;
		}

		if (this._isHovered()) {
			this._cancelTimer('_leaveTimer');
			this._cancelDismiss();

			if (this._settings.get_boolean('island-hover-expand') && !this._card.isOpen && !this._dwellTimer) {
				this._dwellTimer = this._timeout(HOVER_DWELL_MS, () => {
					this._dwellTimer = 0;

					if (this._queue.active && this._isHovered()) {
						this._card.open(this._pill, this._dateMenu);
					}
				});
			}
		} else {
			this._cancelTimer('_dwellTimer');

			if (!this._leaveTimer) {
				this._leaveTimer = this._timeout(LEAVE_GRACE_MS, () => {
					this._leaveTimer = 0;

					if (!this._queue.active || this._isHovered()) {
						return;
					}

					this._card.close();
					this._scheduleDismiss(RESUME_TAIL_MS);
				});
			}
		}
	}

	_scheduleDismiss(ms) {
		this._cancelDismiss();

		if (this._isHovered()) {
			return;
		}

		this._dismissTimer = this._timeout(ms, () => {
			this._dismissTimer = 0;
			this._advanceOrHide();
		});
	}

	_advanceOrHide() {
		const next = this._queue.advance();

		if (next) {
			this._card.close();
			this._showItem(next);
		} else {
			this._card.close();
			this._pill.setOpen(false);
		}
	}

	_dismissAll(immediate) {
		this._cancelDismiss();
		this._cancelTimer('_dwellTimer');
		this._cancelTimer('_leaveTimer');
		this._queue.clear();
		this._card?.close(immediate);
		this._pill?.setOpen(false, immediate);
	}

	_timeout(ms, callback) {
		const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
			this._timers.delete(id);
			callback();
			return GLib.SOURCE_REMOVE;
		});

		this._timers.add(id);
		return id;
	}

	_cancelTimer(field) {
		const id = this[field];

		if (id) {
			GLib.source_remove(id);
			this._timers.delete(id);
			this[field] = 0;
		}
	}

	_cancelDismiss() {
		this._cancelTimer('_dismissTimer');
	}

	destroy() {
		for (const id of this._timers) {
			GLib.source_remove(id);
		}

		this._timers.clear();
		this._dismissTimer = 0;
		this._dwellTimer = 0;
		this._leaveTimer = 0;

		this._testService?.destroy();
		this._testService = null;
		this._sleep?.destroy();
		this._sleep = null;

		for (const watcher of this._watchers.values()) {
			watcher.destroy();
		}

		this._watchers.clear();
		this._settings?.disconnectObject(this);
		this._dateMenu?.disconnectObject(this);
		this._dateMenu?.menu?.disconnectObject(this);
		this._card?.disconnectObject(this);

		this._card?.destroy();
		this._card = null;

		// Clear before re-inserting _clockDisplay so PanelGlass._bindClock() rebinds immediately to the clock.
		if (this._dateMenu) {
			delete this._dateMenu._glassIslandPill;
			delete this._dateMenu._glassIslandExpanded;
		}

		if (this._pill && this._clockDisplay && this._clockParent) {
			const index = this._clockParent.get_children().indexOf(this._pill);

			this._pill.remove_child(this._clockDisplay);
			this._clockDisplay.remove_style_class_name('glass-island-clock');
			this._clockDisplay.add_style_class_name('clock');
			this._clockDisplay.opacity = 255;
			this._clockParent.remove_child(this._pill);
			this._clockParent.insert_child_at_index(this._clockDisplay, Math.max(0, index));
			this._pill.destroy();
		}

		this._dateMenu?._glassPillsRedraw?.();

		this._pill = null;
		this._clockDisplay = null;
		this._clockParent = null;
		this._dateMenu = null;
		this._queue.clear();
	}
}
