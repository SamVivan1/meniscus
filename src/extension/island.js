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
	NOTIFICATION_DURATION_MS,
	batteryTone,
	faceIdEvent,
	osdCategory,
} from './islandData.js';
import {
	DropShelfController,
	LiveActivityWatcher,
	NotificationMorphBridge,
	PrivacyWatcher,
	UnifiedOsdBridge,
} from './islandFeatures.js';
import {
	AudioWatcher,
	BluetoothWatcher,
	DriveWatcher,
	FaceIdWatcher,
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

const MAX_ICON_CACHE = 64;
const iconCache = new Map();

function resolveIcon(extPath, iconName, giconOverride = null) {
	if (giconOverride) {
		return giconOverride;
	}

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

	if (iconCache.size >= MAX_ICON_CACHE) {
		const oldestKey = iconCache.keys().next().value;

		iconCache.delete(oldestKey);
	}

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

		setPercentage(percentage, toneOverride = null) {
			const next = Number.isFinite(percentage) ? Math.max(0, Math.min(100, Math.round(percentage))) : null;

			if (next === this._percentage && toneOverride === this._toneOverride) {
				return;
			}

			this._percentage = next;
			this._toneOverride = toneOverride;
			setToneClass(this, toneOverride ?? batteryTone(next));

			if (this._label) {
				this._label.text = next === null ? '' : `${next}%`;
			}

			this._area.queue_repaint();
		}

		_paint() {
			const context = this._area.get_context();

			try {
				const [width, height] = this._area.get_surface_size();
				const size = Math.min(width, height);

				if (size <= 0) {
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
			} finally {
				context.$dispose();
			}
		}
	}
);

function easeOutCubic(t) {
	const u = 1 - Math.clamp(t, 0, 1);

	return 1 - u * u * u;
}

function easeOutBack(t) {
	const c1 = 1.70158;
	const c3 = c1 + 1;
	const x = Math.clamp(t, 0, 1) - 1;

	return 1 + c3 * x * x * x + c1 * x * x;
}

/** Animated Cairo Face ID glyph (scanning brackets + beam, matched checkmark, failed frown). */
const FaceIdGlyph = GObject.registerClass(
	class GlassSurfacesFaceIdGlyph extends St.Widget {
		_init(compact = false) {
			super._init({
				style_class: compact ? 'glass-island-face-glyph compact' : 'glass-island-face-glyph',
				layout_manager: new Clutter.BinLayout(),
				y_align: Clutter.ActorAlign.CENTER,
				x_align: Clutter.ActorAlign.CENTER,
				visible: false,
			});
			this._state = 'idle';
			this._stateStartUs = 0;
			this._area = new St.DrawingArea({ x_expand: true, y_expand: true });
			this._area.connect('repaint', () => this._paint());
			this.add_child(this._area);

			this._timeline = new Clutter.Timeline({ actor: this, duration: 1000, repeat_count: -1 });
			this._timeline.connect('new-frame', () => this._onFrame());

			this.connect('style-changed', () => this._area.queue_repaint());
			this.connect('destroy', () => {
				this._timeline.stop();
			});
		}

		setState(state) {
			const next = state || 'idle';

			if (next === this._state && (next === 'idle' || this._timeline.is_playing())) {
				return;
			}

			this._state = next;
			this._stateStartUs = GLib.get_monotonic_time();

			if (next === 'idle') {
				this._timeline.stop();
				return;
			}

			this._area.queue_repaint();

			if (motionAllowed()) {
				this._timeline.start();
			} else {
				this._timeline.stop();
			}
		}

		_onFrame() {
			if (this._state === 'idle' || !this.visible) {
				this._timeline.stop();
				return;
			}

			const elapsed = (GLib.get_monotonic_time() - this._stateStartUs) / 1e6;

			if ((this._state === 'matched' || this._state === 'failed') && elapsed > 0.5) {
				this._timeline.stop();
				return;
			}

			this._area.queue_repaint();
		}

		_paint() {
			const context = this._area.get_context();

			try {
				const [width, height] = this._area.get_surface_size();
				const size = Math.min(width, height);

				if (size <= 0) {
					return;
				}

				const cx = width / 2;
				const cy = height / 2;
				const r = size * 0.38;
				const lw = Math.max(1.4, size * 0.055);
				const elapsed = motionAllowed()
					? (GLib.get_monotonic_time() - this._stateStartUs) / 1e6
					: 1.0;
				const { red, green, blue } = this.get_theme_node().get_foreground_color();

				context.setOperator(0); // CLEAR
				context.paint();
				context.setOperator(2); // OVER
				context.setLineCap(1);  // ROUND
				context.setLineJoin(1); // ROUND

				if (this._state === 'scanning') {
					this._drawScanningGlyph(context, cx, cy, r, lw, elapsed, red / 255, green / 255, blue / 255);
				} else if (this._state === 'matched') {
					this._drawMatchedGlyph(context, cx, cy, r, lw, elapsed);
				} else if (this._state === 'failed') {
					this._drawFailedGlyph(context, cx, cy, r, lw, elapsed);
				}
			} finally {
				context.$dispose();
			}
		}

		_drawBrackets(cr, cx, cy, half, cornerR, arm, lw) {
			cr.setLineWidth(lw);
			const dirs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

			for (const [sx, sy] of dirs) {
				const x = cx + sx * half;
				const y = cy + sy * half;

				cr.newPath();
				cr.moveTo(x - sx * arm, y);
				cr.lineTo(x - sx * cornerR, y);
				cr.curveTo(x, y, x, y, x, y - sy * cornerR);
				cr.lineTo(x, y - sy * arm);
				cr.stroke();
			}
		}

		_drawScanningGlyph(cr, cx, cy, r, lw, t, fgR, fgG, fgB) {
			const breathe = motionAllowed() ? 1.0 + 0.045 * Math.sin(t * 4.4) : 1.0;
			const half = r * breathe;
			const cornerR = half * 0.34;
			const arm = half * 0.62;

			cr.setSourceRGBA(0.32, 0.86, 1.0, 0.14 + 0.07 * Math.sin(t * 4.4));
			cr.arc(cx, cy, r * 1.15, 0, Math.PI * 2);
			cr.fill();

			cr.setSourceRGBA(fgR, fgG, fgB, 0.94);
			this._drawBrackets(cr, cx, cy, half, cornerR, arm, lw);

			const swayX = motionAllowed() ? Math.sin(t * 2.8) * r * 0.08 : 0;
			const swayY = motionAllowed() ? Math.cos(t * 2.1) * r * 0.05 : 0;
			const fx = cx + swayX;
			const fy = cy + swayY;

			cr.setSourceRGBA(fgR, fgG, fgB, 0.86);
			cr.setLineWidth(Math.max(1.2, lw * 0.88));

			const eyeX = r * 0.36;
			const eyeY = -r * 0.22;
			const eyeH = r * 0.18;

			cr.moveTo(fx - eyeX, fy + eyeY - eyeH * 0.5);
			cr.lineTo(fx - eyeX, fy + eyeY + eyeH * 0.5);
			cr.stroke();

			cr.moveTo(fx + eyeX, fy + eyeY - eyeH * 0.5);
			cr.lineTo(fx + eyeX, fy + eyeY + eyeH * 0.5);
			cr.stroke();

			cr.moveTo(fx + r * 0.03, fy - r * 0.16);
			cr.lineTo(fx + r * 0.03, fy + r * 0.12);
			cr.curveTo(fx + r * 0.03, fy + r * 0.20, fx - r * 0.04, fy + r * 0.21, fx - r * 0.10, fy + r * 0.20);
			cr.stroke();

			cr.arc(fx, fy + r * 0.12, r * 0.34, Math.PI * 0.22, Math.PI * 0.78);
			cr.stroke();

			const sweepPhase = motionAllowed() ? (Math.sin(t * 4.8) + 1.0) * 0.5 : 0.5;
			const beamY = (cy - half * 0.82) + sweepPhase * (half * 1.64);

			cr.setSourceRGBA(0.32, 0.86, 1.0, 0.88);
			cr.setLineWidth(Math.max(1.1, lw * 0.74));
			cr.moveTo(cx - half * 0.78, beamY);
			cr.lineTo(cx + half * 0.78, beamY);
			cr.stroke();

			cr.setSourceRGBA(0.32, 0.86, 1.0, 0.22);
			cr.setLineWidth(Math.max(2.6, lw * 2.1));
			cr.moveTo(cx - half * 0.72, beamY);
			cr.lineTo(cx + half * 0.72, beamY);
			cr.stroke();
		}

		_drawMatchedGlyph(cr, cx, cy, r, lw, t) {
			const ringP = easeOutCubic(t / 0.24);
			const checkP = easeOutCubic((t - 0.10) / 0.24);
			const scale = 0.92 + 0.08 * easeOutBack(t / 0.32);
			const rad = r * 0.96 * scale;

			cr.setSourceRGBA(0.20, 0.78, 0.35, 0.22 * ringP);
			cr.arc(cx, cy, rad * 1.18, 0, Math.PI * 2);
			cr.fill();

			cr.setSourceRGBA(0.204, 0.78, 0.349, 1.0);
			cr.setLineWidth(lw * 1.08);
			cr.newPath();
			cr.arc(cx, cy, rad, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ringP);
			cr.stroke();

			if (checkP > 0.01) {
				const p0x = cx - rad * 0.42;
				const p0y = cy + rad * 0.02;
				const p1x = cx - rad * 0.10;
				const p1y = cy + rad * 0.34;
				const p2x = cx + rad * 0.45;
				const p2y = cy - rad * 0.28;

				cr.setSourceRGBA(0.204, 0.86, 0.42, 1.0);
				cr.setLineWidth(lw * 1.16);
				cr.newPath();
				cr.moveTo(p0x, p0y);

				if (checkP <= 0.42) {
					const f = checkP / 0.42;

					cr.lineTo(p0x + (p1x - p0x) * f, p0y + (p1y - p0y) * f);
				} else {
					const f = (checkP - 0.42) / 0.58;

					cr.lineTo(p1x, p1y);
					cr.lineTo(p1x + (p2x - p1x) * f, p1y + (p2y - p1y) * f);
				}

				cr.stroke();
			}
		}

		_drawFailedGlyph(cr, cx, cy, r, lw, t) {
			const half = r * 0.96;
			const cornerR = half * 0.34;
			const arm = half * 0.62;
			const p = easeOutCubic(t / 0.20);

			cr.setSourceRGBA(1.0, 0.27, 0.23, 0.18 * p);
			cr.arc(cx, cy, r * 1.15, 0, Math.PI * 2);
			cr.fill();

			cr.setSourceRGBA(1.0, 0.271, 0.227, 0.96);
			this._drawBrackets(cr, cx, cy, half, cornerR, arm, lw);

			cr.setLineWidth(Math.max(1.2, lw * 0.88));
			const eyeX = r * 0.34;
			const eyeY = -r * 0.20;
			const eyeH = r * 0.16;

			cr.moveTo(cx - eyeX, cy + eyeY - eyeH * 0.5);
			cr.lineTo(cx - eyeX, cy + eyeY + eyeH * 0.5);
			cr.stroke();

			cr.moveTo(cx + eyeX, cy + eyeY - eyeH * 0.5);
			cr.lineTo(cx + eyeX, cy + eyeY + eyeH * 0.5);
			cr.stroke();

			cr.arc(cx, cy + r * 0.54, r * 0.32, Math.PI * 1.24, Math.PI * 1.76);
			cr.stroke();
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

			// Idle trailing cluster right next to the clock (0 extra blur passes, 0 allocations at rest).
			this._idleExtras = new St.BoxLayout({
				style_class: 'glass-island-idle-extras',
				y_align: Clutter.ActorAlign.CENTER,
				visible: false,
			});

			this._privacyDots = new St.BoxLayout({
				style_class: 'glass-island-privacy-dots',
				y_align: Clutter.ActorAlign.CENTER,
				visible: false,
			});
			this._dotCamera = new St.Widget({ style_class: 'glass-island-dot camera', visible: false });
			this._dotMic = new St.Widget({ style_class: 'glass-island-dot mic', visible: false });
			this._dotScreen = new St.Widget({ style_class: 'glass-island-dot screen', visible: false });
			this._privacyDots.add_child(this._dotCamera);
			this._privacyDots.add_child(this._dotMic);
			this._privacyDots.add_child(this._dotScreen);

			this._shelfBadge = new St.BoxLayout({
				style_class: 'glass-island-shelf-badge',
				y_align: Clutter.ActorAlign.CENTER,
				visible: false,
			});
			this._shelfBadge.add_child(new St.Icon({
				icon_name: 'mail-attachment-symbolic',
				style_class: 'glass-island-shelf-badge-icon',
				y_align: Clutter.ActorAlign.CENTER,
			}));
			this._shelfCountLabel = new St.Label({
				style_class: 'glass-island-shelf-badge-text',
				y_align: Clutter.ActorAlign.CENTER,
			});
			this._shelfBadge.add_child(this._shelfCountLabel);

			this._idleExtras.add_child(this._privacyDots);
			this._idleExtras.add_child(this._shelfBadge);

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

			this._faceGlyph = new FaceIdGlyph(true);
			this._lastFaceState = null;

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

			// Layout-free GPU-scaled OSD progress bar (only visible during OSD alerts).
			this._osdTrack = new St.Widget({
				style_class: 'glass-island-osd-track',
				layout_manager: new Clutter.BinLayout(),
				y_align: Clutter.ActorAlign.CENTER,
				visible: false,
			});
			this._osdFill = new St.Widget({
				style_class: 'glass-island-osd-fill',
				x_expand: true,
				y_expand: true,
				scale_x: 0,
			});
			this._osdFill.set_pivot_point(0, 0.5);
			this._osdTrack.add_child(this._osdFill);

			this._badgeText = new St.Label({
				style_class: 'glass-island-timer-text',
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
			this._compact.add_child(this._faceGlyph);
			this._compact.add_child(this._title);
			this._compact.add_child(this._osdTrack);
			this._compact.add_child(this._status);
			this._compact.add_child(this._badgeText);
			this._compact.add_child(this._batteryBox);

			this.add_child(this._clock);
			this.add_child(this._idleExtras);
			this.add_child(this._compact);

			this._timeline = new Clutter.Timeline({ actor: this, duration: 1000, repeat_count: -1 });
			this._timeline.connect('new-frame', () => this._tick(this._timeline.get_delta() / 1000));

			this._shakeTimeline = new Clutter.Timeline({ actor: this, duration: 480 });
			this._shakeTimeline.connect('new-frame', () => {
				const t = this._shakeTimeline.get_elapsed_time() / 1000;
				const dx = Math.sin(t * 44.0) * 8.0 * Math.exp(-t * 7.2);

				this._compact.translation_x = Math.round(dx * this._scale);
			});
			this._shakeTimeline.connect('completed', () => {
				this._compact.translation_x = 0;
			});

			this.connect('destroy', () => {
				this._timeline.stop();
				this._shakeTimeline.stop();
				this._compact.translation_x = 0;
				this._endFg();
			});
		}

		setPrivacyDots(dots = []) {
			const hasCam = dots.includes('camera');
			const hasMic = dots.includes('mic');
			const hasScreen = dots.includes('screen');
			const any = hasCam || hasMic || hasScreen;
			const dirty = this._dotCamera.visible !== hasCam
				|| this._dotMic.visible !== hasMic
				|| this._dotScreen.visible !== hasScreen
				|| this._privacyDots.visible !== any;

			if (!dirty) {
				return;
			}

			this._dotCamera.visible = hasCam;
			this._dotMic.visible = hasMic;
			this._dotScreen.visible = hasScreen;
			this._privacyDots.visible = any;
			this._idleExtras.visible = any || this._shelfBadge.visible;
			this.queue_relayout();
		}

		setShelfCount(count = 0) {
			const safe = Math.max(0, Math.floor(count));
			const visible = safe > 0;
			const label = String(safe);

			if (this._shelfBadge.visible === visible && this._shelfCountLabel.text === label) {
				return;
			}

			this._shelfBadge.visible = visible;
			this._shelfCountLabel.text = label;
			this._idleExtras.visible = visible || this._privacyDots.visible;
			this.queue_relayout();
		}

		setDropHover(active) {
			if (!active) {
				return;
			}

			this._resetFaceId();
			this._icon.gicon = resolveIcon(this._extPath, 'folder-download-symbolic');
			this._title.text = 'Drop to hold';
			this._status.visible = false;
			this._osdTrack.visible = false;
			this._badgeText.visible = false;
			this._batteryBox.visible = false;
			this._compact.visible = true;
			setToneClass(this, 'good');
			this.queue_relayout();
		}

		_resetFaceId() {
			this._faceGlyph.setState('idle');
			this._faceGlyph.visible = false;
			this._icon.visible = true;
			this._shakeTimeline.stop();
			this._compact.translation_x = 0;
			this._lastFaceState = null;
		}

		setItem(item) {
			let dirty = false;
			const isFaceId = item.category === 'face-id';

			if (isFaceId) {
				const fState = item.faceIdState || 'scanning';

				if (this._icon.visible) {
					this._icon.visible = false;
					dirty = true;
				}

				if (!this._faceGlyph.visible) {
					this._faceGlyph.visible = true;
					dirty = true;
				}

				this._faceGlyph.setState(fState);

				if (fState === 'failed' && this._lastFaceState !== 'failed' && motionAllowed()) {
					this._shakeTimeline.rewind();
					this._shakeTimeline.start();
				} else if (fState !== 'failed') {
					this._shakeTimeline.stop();
					this._compact.translation_x = 0;
				}

				this._lastFaceState = fState;
			} else {
				if (this._faceGlyph.visible || !this._icon.visible || this._lastFaceState !== null) {
					this._resetFaceId();
					dirty = true;
				}

				const gicon = resolveIcon(this._extPath, item.iconName, item.gicon);

				if (this._icon.gicon !== gicon) {
					this._icon.gicon = gicon;
					dirty = true;
				}
			}

			if (this._title.text !== item.title) {
				this._title.text = item.title;
				dirty = true;
			}

			const disconnected = item.state === 'disconnected';
			const isOsd = item.category === 'osd' && Number.isFinite(item.level);
			const tone = item.tone ?? (disconnected ? 'hot' : null);

			setToneClass(this, tone);

			if (this._osdTrack.visible !== isOsd) {
				this._osdTrack.visible = isOsd;
				dirty = true;
			}

			if (isOsd) {
				const ratio = Math.clamp(item.level / (item.maxLevel || 1), 0, 1);

				this._osdFill.scale_x = ratio;
				const pctText = `${Math.round(ratio * 100)}%`;

				if (this._badgeText.text !== pctText) {
					this._badgeText.text = pctText;
					dirty = true;
				}

				if (!this._badgeText.visible) {
					this._badgeText.visible = true;
					dirty = true;
				}
			} else {
				const hasBadge = Boolean(item.badgeText);

				if (this._badgeText.visible !== hasBadge) {
					this._badgeText.visible = hasBadge;
					dirty = true;
				}

				if (hasBadge && this._badgeText.text !== item.badgeText) {
					this._badgeText.text = item.badgeText;
					dirty = true;
				}
			}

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

			const ringPct = !isOsd && Number.isFinite(item.progress)
				? item.progress
				: (!isOsd ? item.battery : null);

			if (this.setBattery(ringPct, disconnected, false, Number.isFinite(item.progress), item.tone)) {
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

		setBattery(percentage, disconnected = false, relayout = true, hideText = false, toneOverride = null) {
			const hasBattery = !disconnected && Number.isFinite(percentage);
			let dirty = false;

			if (this._batteryBox.visible !== hasBattery) {
				this._batteryBox.visible = hasBattery;
				dirty = true;
			}

			if (hasBattery) {
				const rounded = Math.max(0, Math.min(100, Math.round(percentage)));
				const text = `${rounded}%`;

				this._batteryRing.setPercentage(rounded, toneOverride);

				if (this._batteryLabel.visible !== !hideText) {
					this._batteryLabel.visible = !hideText;
					dirty = true;
				}

				if (!hideText && this._batteryLabel.text !== text) {
					this._batteryLabel.text = text;
					dirty = true;
				}

				setToneClass(this._batteryBox, toneOverride ?? batteryTone(rounded));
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

			this._part.tune(perf.stiffness(PILL_STIFFNESS), perf.damping(Math.max(0.5, 1 - (1 - PILL_DAMPING) * motion.strength)));
			if (!this._timeline.is_playing()) {
				this._firstFrame = true;
			}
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
				this._resetFaceId();
				this._compact.visible = false;
				this._compact.opacity = 0;
				this._clock.opacity = 255;
				this._idleExtras.opacity = 255;
				setToneClass(this, null);
			}
		}

		_tick(seconds) {
			perf.sample(seconds);
			const dt = this._firstFrame ? Math.min(seconds, 1 / 60) : seconds;

			this._firstFrame = false;
			this._part.step(dt);

			if (this._part.rests(0.002 * perf.restScale())) {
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
			const [cMin, cNat] = this._clock.get_preferred_width(forHeight);

			if (!this._idleExtras.visible) {
				return [cMin, cNat];
			}

			const [eMin, eNat] = this._idleExtras.get_preferred_width(forHeight);
			const gap = 6 * this._scale;

			return [cMin + gap + eMin, cNat + gap + eNat];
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
			const hasExtras = this._idleExtras.visible;
			const [, extrasNatW] = hasExtras ? this._idleExtras.get_preferred_width(availH) : [0, 0];
			const [, extrasNatH] = hasExtras ? this._idleExtras.get_preferred_height(-1) : [0, 0];
			const gap = hasExtras ? Math.round(6 * this._scale) : 0;
			const groupW = Math.min(availW, clockNatW + gap + extrasNatW);
			const groupX = content.x1 + Math.round((availW - groupW) / 2);
			const clockW = Math.min(clockNatW, Math.max(0, groupW - gap - extrasNatW));
			const clockY = content.y1 + Math.round((availH - clockNatH) / 2);
			const idleOpacity = Math.round(255 * ramp(1 - part, 0.4, 1));

			this._clock.allocate(new Clutter.ActorBox({
				x1: groupX,
				y1: clockY,
				x2: groupX + clockW,
				y2: clockY + clockNatH,
			}));
			this._clock.opacity = idleOpacity;

			if (hasExtras) {
				const extrasX = groupX + clockW + gap;
				const extrasY = content.y1 + Math.round((availH - extrasNatH) / 2);

				this._idleExtras.allocate(new Clutter.ActorBox({
					x1: extrasX,
					y1: extrasY,
					x2: extrasX + extrasNatW,
					y2: extrasY + extrasNatH,
				}));
				this._idleExtras.opacity = idleOpacity;
			}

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
		this._faceGlyph = new FaceIdGlyph(false);
		this._iconBadge.add_child(this._icon);
		this._iconBadge.add_child(this._faceGlyph);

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

		this._cardBadge = new St.Label({
			style_class: 'glass-island-timer-text large',
			y_align: Clutter.ActorAlign.CENTER,
			visible: false,
		});

		this._head.add_child(this._iconBadge);
		this._head.add_child(this._meta);
		this._head.add_child(this._cardBadge);
		this._head.add_child(this._ring);

		this._bodyLabel = new St.Label({
			style_class: 'glass-island-body',
			x_align: Clutter.ActorAlign.START,
			visible: false,
		});
		this._bodyLabel.clutter_text.single_line_mode = false;
		this._bodyLabel.clutter_text.line_wrap = true;
		this._bodyLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
		this._bodyLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

		this._cardOsdTrack = new St.Widget({
			style_class: 'glass-island-osd-track card',
			layout_manager: new Clutter.BinLayout(),
			x_expand: true,
			visible: false,
		});
		this._cardOsdFill = new St.Widget({
			style_class: 'glass-island-osd-fill',
			x_expand: true,
			y_expand: true,
			scale_x: 0,
		});
		this._cardOsdFill.set_pivot_point(0, 0.5);
		this._cardOsdTrack.add_child(this._cardOsdFill);

		this._actions = new St.BoxLayout({
			style_class: 'glass-chips glass-island-actions',
			x_expand: true,
			visible: false,
		});

		this._privacyBox = new St.BoxLayout({
			style_class: 'glass-island-privacy-panel',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
			visible: false,
		});

		this._shelfBox = new St.BoxLayout({
			style_class: 'glass-island-shelf-panel',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
			visible: false,
		});

		this._body.add_child(this._head);
		this._body.add_child(this._bodyLabel);
		this._body.add_child(this._cardOsdTrack);
		this._body.add_child(this._actions);
		this._body.add_child(this._privacyBox);
		this._body.add_child(this._shelfBox);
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
				if (target === this._actions || target === this._privacyBox || target === this._shelfBox) {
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
			this._anchor?.disconnectObject(this);
			this._anchor = null;
			this._pane = null;
		});
	}

	get isOpen() {
		return this._open;
	}

	setItem(item, anchor, dateMenu) {
		this._setAnchor(anchor);
		this._dateMenu = dateMenu;
		this._privacyBox.visible = false;
		this._shelfBox.visible = false;

		if (item.category === 'face-id') {
			this._icon.visible = false;
			this._faceGlyph.visible = true;
			this._faceGlyph.setState(item.faceIdState || 'scanning');
		} else {
			this._faceGlyph.setState('idle');
			this._faceGlyph.visible = false;
			this._icon.visible = true;
			this._icon.gicon = resolveIcon(this._extPath, item.iconName, item.gicon);
		}

		this._title.text = item.title;
		this._subtitle.text = item.subtitle;

		const hasBody = Boolean(item.body);

		this._bodyLabel.visible = hasBody;
		this._bodyLabel.text = item.body ?? '';

		const isOsd = item.category === 'osd' && Number.isFinite(item.level);

		this._cardOsdTrack.visible = isOsd;

		if (isOsd) {
			const ratio = Math.clamp(item.level / (item.maxLevel || 1), 0, 1);

			this._cardOsdFill.scale_x = ratio;
			this._cardBadge.text = `${Math.round(ratio * 100)}%`;
			this._cardBadge.visible = true;
		} else {
			const hasBadge = Boolean(item.badgeText);

			this._cardBadge.visible = hasBadge;
			this._cardBadge.text = item.badgeText ?? '';
		}

		const disconnected = item.state === 'disconnected';
		const tone = item.tone ?? (disconnected ? 'hot' : batteryTone(item.battery));

		setToneClass(this._iconBadge, tone);
		const ringPct = !isOsd && Number.isFinite(item.progress)
			? item.progress
			: (!isOsd ? item.battery : null);

		this.setBattery(ringPct, disconnected, item.tone);
		this._rebuildActions(item.actions);
		this._relayoutIfVisible();
	}

	setHubView({ privacy, shelf, dropHover = false, dropPreview = null, liveEnabled = false, actions = {} }, anchor, dateMenu) {
		this._setAnchor(anchor);
		this._dateMenu = dateMenu;
		this._bodyLabel.visible = false;
		this._cardOsdTrack.visible = false;
		this._cardBadge.visible = false;
		this._ring.visible = false;
		this._actions.visible = false;
		this._faceGlyph.setState('idle');
		this._faceGlyph.visible = false;
		this._icon.visible = true;

		const hasPrivacy = Boolean(privacy && privacy.dots().length > 0);
		const hasShelf = Boolean(shelf && shelf.count > 0);

		if (dropHover) {
			this._icon.gicon = resolveIcon(this._extPath, 'folder-download-symbolic');
			this._title.text = 'Drop Shelf';
			this._subtitle.text = dropPreview ? `Release to hold: ${dropPreview}` : 'Release to hold files or text';
			setToneClass(this._iconBadge, 'good');
		} else if (hasShelf) {
			this._icon.gicon = resolveIcon(this._extPath, 'mail-attachment-symbolic');
			this._title.text = 'Drop Shelf';
			this._subtitle.text = `${shelf.count} held ${shelf.count === 1 ? 'item' : 'items'}`;
			setToneClass(this._iconBadge, 'good');
		} else if (hasPrivacy) {
			const sum = privacy.summary();

			this._icon.gicon = resolveIcon(this._extPath, sum.iconName);
			this._title.text = sum.title;
			this._subtitle.text = sum.subtitle;
			setToneClass(this._iconBadge, privacy.screenRecording || privacy.screenSharing ? 'hot' : 'warm');
		} else {
			this._icon.gicon = resolveIcon(this._extPath, 'alarm-symbolic');
			this._title.text = 'Dynamic Island';
			this._subtitle.text = 'Quick tools';
			setToneClass(this._iconBadge, null);
		}

		this._privacyBox.destroy_all_children();
		this._privacyBox.visible = hasPrivacy && !dropHover;

		if (this._privacyBox.visible) {
			const row = new St.BoxLayout({ style_class: 'glass-chips', x_expand: true });

			if (privacy.micActive) {
				const btn = this._makeChip(
					privacy.micMuted ? 'Unmute Mic' : 'Mute Mic',
					privacy.micMuted ? 'audio-input-microphone-symbolic' : 'microphone-sensitivity-muted-symbolic',
					() => actions.toggleMic?.()
				);

				row.add_child(btn);
			}

			if (privacy.screenRecording || privacy.screenSharing) {
				const btn = this._makeChip(
					'Stop Share',
					'media-playback-stop-symbolic',
					() => actions.stopScreen?.()
				);

				row.add_child(btn);
			}

			if (row.get_n_children() > 0) {
				this._privacyBox.add_child(row);
			} else {
				this._privacyBox.visible = false;
			}
		}

		this._shelfBox.destroy_all_children();
		this._shelfBox.visible = dropHover || hasShelf;

		if (dropHover) {
			const dropZone = new St.BoxLayout({
				style_class: 'glass-island-drop-target',
				x_expand: true,
				y_align: Clutter.ActorAlign.CENTER,
			});

			dropZone.add_child(new St.Icon({
				gicon: resolveIcon(this._extPath, 'folder-download-symbolic'),
				y_align: Clutter.ActorAlign.CENTER,
			}));
			dropZone.add_child(new St.Label({
				text: dropPreview ? `Ready: ${dropPreview}` : 'Drop files, links, or text here',
				x_expand: true,
				x_align: Clutter.ActorAlign.CENTER,
				y_align: Clutter.ActorAlign.CENTER,
			}));
			this._shelfBox.add_child(dropZone);
		} else if (hasShelf) {
			for (const entry of shelf.items) {
				const row = new St.BoxLayout({
					style_class: 'glass-island-shelf-row',
					x_expand: true,
					y_align: Clutter.ActorAlign.CENTER,
				});

				row.add_child(new St.Icon({
					gicon: resolveIcon(this._extPath, entry.iconName),
					style_class: 'glass-island-shelf-icon',
					y_align: Clutter.ActorAlign.CENTER,
				}));

				const textCol = new St.BoxLayout({
					orientation: Clutter.Orientation.VERTICAL,
					x_expand: true,
					y_align: Clutter.ActorAlign.CENTER,
				});
				const nameLabel = new St.Label({ text: entry.label, style_class: 'glass-island-shelf-label' });

				nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
				textCol.add_child(nameLabel);
				textCol.add_child(new St.Label({ text: entry.detail, style_class: 'glass-island-shelf-detail' }));
				row.add_child(textCol);

				const copyBtn = new St.Button({
					style_class: 'icon-button flat glass-mini',
					icon_name: 'edit-copy-symbolic',
					accessible_name: 'Copy',
					can_focus: true,
				});

				copyBtn.connect('clicked', () => actions.copyShelfItem?.(entry));
				row.add_child(copyBtn);

				if (entry.uri) {
					const openBtn = new St.Button({
						style_class: 'icon-button flat glass-mini',
						icon_name: 'folder-open-symbolic',
						accessible_name: 'Open',
						can_focus: true,
					});

					openBtn.connect('clicked', () => actions.openShelfItem?.(entry));
					row.add_child(openBtn);
				}

				const rmBtn = new St.Button({
					style_class: 'icon-button flat glass-mini',
					icon_name: 'window-close-symbolic',
					accessible_name: 'Remove',
					can_focus: true,
				});

				rmBtn.connect('clicked', () => actions.removeShelfItem?.(entry.id));
				row.add_child(rmBtn);

				this._shelfBox.add_child(row);
			}

			const footer = new St.BoxLayout({ style_class: 'glass-chips glass-island-shelf-footer', x_expand: true });

			if (actions.connectedPhone) {
				const phone = actions.connectedPhone;

				footer.add_child(this._makeChip(`Send to ${phone.name}`, 'document-send-symbolic',
					() => actions.sendShelfToPhone?.(phone.id, shelf.items)));
			}

			footer.add_child(this._makeChip('Paste', 'edit-paste-symbolic', () => actions.pasteShelf?.()));
			footer.add_child(this._makeChip('Copy All', 'edit-copy-symbolic', () => actions.copyAllShelf?.()));
			footer.add_child(this._makeChip('Clear', 'user-trash-symbolic', () => actions.clearShelf?.()));
			this._shelfBox.add_child(footer);
		}

		if (liveEnabled && !dropHover && !hasShelf && !hasPrivacy) {
			this._actions.destroy_all_children();
			this._actions.add_child(this._makeChip('25m Focus', 'alarm-symbolic', () => actions.startTimer?.(1500, 'Focus')));
			this._actions.add_child(this._makeChip('5m Break', 'alarm-symbolic', () => actions.startTimer?.(300, 'Break')));
			this._actions.visible = true;
		}

		this._relayoutIfVisible();
	}

	_makeChip(label, iconName, onClick) {
		const content = new St.BoxLayout({ y_align: Clutter.ActorAlign.CENTER });

		if (iconName) {
			content.add_child(new St.Icon({
				gicon: resolveIcon(this._extPath, iconName),
				y_align: Clutter.ActorAlign.CENTER,
			}));
		}

		content.add_child(new St.Label({ text: label, y_align: Clutter.ActorAlign.CENTER }));

		const button = new St.Button({
			style_class: 'glass-chip glass-island-chip',
			can_focus: true,
			x_expand: true,
			child: content,
		});

		button.connect('clicked', () => {
			try {
				onClick?.();
			} catch (error) {
				console.warn(`glass-surfaces: Island action failed: ${error.message}`);
			}
		});
		return button;
	}

	_relayoutIfVisible() {
		if (this.visible) {
			this._measureGeometry();
			this.set_position(this._end.x, this._end.y);
			this.set_size(this._end.w, this._end.h);
			this._apply(this._part.value);
		}
	}

	setBattery(percentage, disconnected = false, toneOverride = null) {
		const hasBattery = !disconnected && Number.isFinite(percentage);

		this._ring.visible = hasBattery;

		if (hasBattery) {
			this._ring.setPercentage(percentage, toneOverride);
			setToneClass(this._iconBadge, toneOverride ?? batteryTone(percentage));
		}
	}

	_rebuildActions(actions) {
		this._actions.destroy_all_children();

		if (!Array.isArray(actions) || actions.length === 0) {
			this._actions.visible = false;
			return;
		}

		for (const action of actions) {
			const button = this._makeChip(action.label, action.iconName, () => {
				action.run?.();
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

		this.ensure_style();
		this._body.ensure_style();

		const node = this.get_theme_node();
		const hPad = node.get_horizontal_padding()
			+ node.get_border_width(St.Side.LEFT)
			+ node.get_border_width(St.Side.RIGHT);
		const vPad = node.get_vertical_padding()
			+ node.get_border_width(St.Side.TOP)
			+ node.get_border_width(St.Side.BOTTOM);

		// Measure _body (never `this`), because set_size() on `this` pins get_preferred_* to the old size.
		const [, bodyNatW] = this._body.get_preferred_width(-1);
		const endW = Math.round(Math.max(bodyNatW + hPad, 324 * this._scale));
		const contentW = Math.max(1, endW - hPad);
		const [, bodyNatH] = this._body.get_preferred_height(contentW);
		const endH = Math.round(Math.max(bodyNatH + vPad, this._start.h));
		const margin = 12 * this._scale;
		const idealX = Math.round(this._start.x + this._start.w / 2 - endW / 2);

		this._end = {
			x: Math.clamp(idealX, monitor.x + margin, monitor.x + monitor.width - endW - margin),
			y: this._start.y,
			w: endW,
			h: endH,
		};
	}

	_setAnchor(anchor) {
		if (anchor === this._anchor) {
			return;
		}

		this._anchor?.disconnectObject(this);
		this._anchor = anchor ?? null;
		this._anchor?.connectObject('destroy', () => {
			this._anchor = null;
		}, this);
	}

	_claimAnchor() {
		if (this._dateMenu) {
			this._dateMenu._glassIslandExpanded = true;
		}

		if (this._anchor) {
			try {
				this._anchor.opacity = 0;
			} catch {
				this._anchor = null;
			}
		}

		this._dateMenu?._glassPillsRedraw?.();
	}

	_releaseAnchor() {
		if (this._dateMenu) {
			this._dateMenu._glassIslandExpanded = false;
		}

		if (this._anchor) {
			try {
				this._anchor.opacity = 255;
			} catch {
				this._anchor = null;
			}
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
		this._setAnchor(anchor);
		this._dateMenu = dateMenu;
		this._open = true;
		this.visible = true;
		this._measureGeometry();
		this.set_position(this._end.x, this._end.y);
		this.set_size(this._end.w, this._end.h);
		this._claimAnchor();
		this._part.target = 1;

		if (immediate || !motionAllowed()) {
			this._timeline.stop();
			this._endFg();
			this._part.settle();
			this._apply(1);
			return;
		}

		this._part.tune(perf.stiffness(300), perf.damping(Math.max(0.55, 1 - (1 - 0.76) * motion.strength)));
		this._apply(this._part.value);
		if (!this._timeline.is_playing()) {
			this._firstFrame = true;
		}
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

		this._part.tune(perf.stiffness(300), perf.damping(Math.max(0.55, 1 - (1 - 0.76) * motion.strength)));
		if (!this._timeline.is_playing()) {
			this._firstFrame = true;
		}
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
		this._bodyLabel.opacity = 255;
		this._cardOsdTrack.opacity = 255;
		this._cardBadge.opacity = 255;
		this._actions.opacity = 255;
		this._actions.set_translation(0, 0, 0);
		this._privacyBox.opacity = 255;
		this._shelfBox.opacity = 255;
		this._faceGlyph.setState('idle');
		this._faceGlyph.visible = false;
		this._icon.visible = true;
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
		const dt = this._firstFrame ? Math.min(seconds, 1 / 60) : seconds;

		this._firstFrame = false;
		this._part.step(dt);

		if (!this._open && this._part.value < 0.02) {
			this._timeline.stop();
			this._endFg();
			this._part.settle();
			this._finishClose();
			return;
		}

		if (this._part.rests(0.002 * perf.restScale())) {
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
			if (perf.ultraLight()) {
				this._pane.set_pivot_point(0.5, 0);
				this._pane.set_scale(Math.max(0.1, curW / Math.max(1, ew)), Math.max(0.1, curH / Math.max(1, eh)));
				this._pane.translation_x = curX + (curW - ew) / 2;
				this._pane.translation_y = 0;
			} else {
				this._pane.setShape({
					glass_grow_x: (curW - ew) / 2,
					glass_grow_y: (curH - eh) / 2,
					glass_shift_x: curX + (curW - ew) / 2,
					glass_shift_y: (curH - eh) / 2,
					glass_radius: curRadius,
					glass_shadow: mix(0.22, 0.34, clamped),
				}, 0);
			}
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

		const detailOpacity = Math.round(255 * ramp(clamped, 0.5, 1.0));

		this._bodyLabel.opacity = detailOpacity;
		this._cardOsdTrack.opacity = detailOpacity;
		this._cardBadge.opacity = detailOpacity;
		this._actions.opacity = detailOpacity;
		this._actions.set_translation(0, mix(-10 * this._scale, 0, clamped), 0);
		this._privacyBox.opacity = detailOpacity;
		this._shelfBox.opacity = detailOpacity;

		if (inv <= 0.001) {
			this._body.remove_clip();
		}
	}
});

/** Top-bar Dynamic Island module loaded by modules.js when show-island is enabled. */
export class Island {
	static onLock = true;

	constructor(settings, path, locked = false, hooks = null) {
		this._settings = settings;
		this._path = path;
		this._locked = Boolean(locked);
		this._hooks = hooks;
		this._queue = new IslandQueue();
		this._watchers = new Map();
		this._timers = new Set();
		this._dismissTimer = 0;
		this._dwellTimer = 0;
		this._leaveTimer = 0;

		if (this._locked && !this._settings.get_boolean('island-face-id')) {
			return;
		}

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

		Main.sessionMode?.connectObject('updated', () => {
			if (Main.sessionMode?.currentMode === 'unlock-dialog') {
				this._watchers.get('island-face-id')?.prewarm();
			}
		}, this);

		if (!this._locked) {
			this._sleep = new SleepWatcher({
				onWake: () => this._queue.noteWake(nowMs()),
			});
			this._testService = new IslandTestService({
				onTrigger: event => this._handleEvent(event),
				onUpdateBattery: payload => this._handleBattery(payload),
				onSetExpanded: expanded => this._setExpandedForTest(expanded),
				onDismiss: () => this._dismissAll(false),
				onTriggerOsd: payload => this._handleOsd(payload),
				onStartTimer: (sec, label) => this._watchers.get('island-live-activities')?.startTimer(sec, label),
				onPauseTimer: () => this._watchers.get('island-live-activities')?.pauseTimer(),
				onStopTimer: () => this._watchers.get('island-live-activities')?.stopTimer(),
				onTriggerNotification: payload => this._handleEvent({
					key: `notif:test:${Date.now()}`,
					category: 'notification',
					state: 'connected',
					title: payload.title,
					subtitle: payload.appName,
					body: payload.body,
					iconName: 'preferences-system-notifications-symbolic',
					durationMs: NOTIFICATION_DURATION_MS,
					actions: [
						{ id: 'open', label: 'Open', iconName: 'folder-open-symbolic', run: () => {} },
						{ id: 'dismiss', label: 'Dismiss', iconName: 'window-close-symbolic', run: () => {} },
					],
					bypassGrace: true,
				}),
				onSetPrivacy: patch => this._watchers.get('island-privacy')?.setOverride(patch),
				onShelfAdd: value => this._watchers.get('island-shelf')?.addManual(value),
				onShelfClear: () => this._watchers.get('island-shelf')?.clear(),
				onFaceId: payload => this._handleFaceId(payload),
			});
		}

		this._syncWatchers();

		if (this._locked && Main.sessionMode?.currentMode === 'unlock-dialog') {
			this._watchers.get('island-face-id')?.prewarm();
		}
	}

	_hotZone() {
		const monitor = Main.layoutManager.primaryMonitor;

		if (!monitor || !this._pill?.mapped) {
			return null;
		}

		const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
		const [px, py] = this._pill.get_transformed_position();
		const [pw, ph] = this._pill.get_transformed_size();

		return {
			x1: px - 160 * scale,
			y1: Math.min(monitor.y, py),
			x2: px + pw + 160 * scale,
			y2: py + ph + 44 * scale,
		};
	}

	_hubActions() {
		const connectedPhone = this._hooks?.getConnectedPhone?.() ?? null;

		return {
			toggleMic: () => this._watchers.get('island-privacy')?.toggleMicMute(),
			stopScreen: () => this._watchers.get('island-privacy')?.stopScreen(),
			startTimer: (sec, label) => this._watchers.get('island-live-activities')?.startTimer(sec, label),
			copyShelfItem: item => this._watchers.get('island-shelf')?.copyItem(item),
			copyAllShelf: () => this._watchers.get('island-shelf')?.copyAll(),
			pasteShelf: () => this._watchers.get('island-shelf')?.pasteFromClipboard(),
			openShelfItem: item => this._watchers.get('island-shelf')?.openItem(item),
			removeShelfItem: id => this._watchers.get('island-shelf')?.removeItem(id),
			clearShelf: () => this._watchers.get('island-shelf')?.clear(),
			connectedPhone,
			sendShelfToPhone: (deviceId, items) => {
				if (this._hooks?.sendShelfToPhone?.(deviceId, items)) {
					this._watchers.get('island-shelf')?.clear();
					this._dismissAll(true);
				}
			},
		};
	}

	showExternalEvent(event) {
		if (!event || !event.key) {
			return;
		}

		this._handleEvent({
			...event,
			bypassGrace: true,
		});
	}

	_canOpenHub() {
		if (this._locked) {
			return false;
		}

		const privacy = this._watchers.get('island-privacy')?.state;
		const shelf = this._watchers.get('island-shelf')?.store;
		const dropHover = Boolean(this._watchers.get('island-shelf')?.hovering);

		return Boolean(
			dropHover
			|| (shelf && shelf.count > 0)
			|| (privacy && privacy.dots().length > 0)
		);
	}

	_syncHubCard(dropHover = false) {
		this._card?.setHubView({
			privacy: this._watchers.get('island-privacy')?.state ?? null,
			shelf: this._watchers.get('island-shelf')?.store ?? null,
			dropHover,
			dropPreview: this._dropPreview ?? null,
			liveEnabled: this._settings.get_boolean('island-live-activities'),
			actions: this._hubActions(),
		}, this._pill, this._dateMenu);
	}

	_handleOsd(raw) {
		const info = raw.key ? raw : { ...osdCategory(raw.iconName, raw.label), ...raw };

		this._handleEvent({
			...info,
			category: 'osd',
			state: 'connected',
			actions: [],
			bypassGrace: true,
		});
	}

	_handleFaceId({ state, user, detail, similarity, elapsedMs }) {
		if (state === 'prewarm') {
			return;
		}

		if (state === 'idle') {
			if (this._queue.active?.category === 'face-id' && this._queue.active?.faceIdState === 'scanning') {
				this._advanceOrHide();
			}

			return;
		}

		const event = faceIdEvent(state, { user, detail, similarity, elapsedMs });

		if (event) {
			this._handleEvent(event);
		}
	}

	_syncWatchers() {
		const showDisconnected = () => this._settings.get_boolean('island-disconnected');
		const specs = [
			['island-face-id', () => new FaceIdWatcher({
				onState: payload => this._handleFaceId(payload),
			})],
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
			['island-privacy', () => new PrivacyWatcher({
				onChange: state => {
					this._pill?.setPrivacyDots(state.dots());

					if (this._card?.isOpen && !this._queue.displayItem()) {
						this._syncHubCard(false);
					}
				},
			})],
			['island-osd', () => new UnifiedOsdBridge({
				onOsd: payload => this._handleOsd(payload),
				onHide: () => {
					if (this._queue.active?.category === 'osd') {
						this._advanceOrHide();
					}
				},
				isEnabled: () => this._settings.get_boolean('island-osd'),
			})],
			['island-notifications', () => new NotificationMorphBridge({
				onNotification: event => this._handleEvent(event),
				isEnabled: () => this._settings.get_boolean('island-notifications'),
				isDateMenuOpen: () => Boolean(this._dateMenu?.menu?.isOpen),
			})],
			['island-live-activities', () => new LiveActivityWatcher({
				onUpsert: activity => {
					this._queue.upsertLive(activity);

					if (!this._queue.active) {
						this._showLive(this._queue.currentLive());
					}
				},
				onRemove: key => {
					this._queue.removeLive(key);

					if (!this._queue.active) {
						const nextLive = this._queue.currentLive();

						if (nextLive) {
							this._showLive(nextLive);
						} else {
							this._card?.close();
							this._pill?.setOpen(false);
						}
					}
				},
				onAlert: event => this._handleEvent(event),
			})],
			['island-shelf', () => new DropShelfController({
				getHotZone: () => this._hotZone(),
				onDropPreview: label => {
					this._dropPreview = label;

					if (this._watchers.get('island-shelf')?.hovering && this._card?.isOpen) {
						this._syncHubCard(true);
					}
				},
				onDragHover: active => {
					if (active) {
						this._cancelDismiss();
						this._cancelTimer('_leaveTimer');
						this._pill?.setDropHover(true);
						this._pill?.setOpen(true);
						this._syncHubCard(true);
						this._card?.open(this._pill, this._dateMenu);
					} else {
						this._dropPreview = null;
						const shelf = this._watchers.get('island-shelf')?.store;

						if (shelf && shelf.count > 0 && !this._queue.active) {
							this._syncHubCard(false);

							if (!this._isHovered()) {
								this._card?.close();
								this._pill?.setOpen(false);
							}
						} else {
							this._card?.close();

							const display = this._queue.displayItem();

							if (display) {
								this._pill?.setItem(display);
							} else {
								this._pill?.setOpen(false);
							}
						}
					}
				},
				onShelfChanged: store => {
					this._pill?.setShelfCount(store.count);

					if (store.count > 0 && !this._queue.active) {
						this._syncHubCard(false);
						this._card?.open(this._pill, this._dateMenu);
					} else if (this._card?.isOpen && !this._queue.displayItem()) {
						this._syncHubCard(false);
					}
				},
			})],
		];

		for (const [key, create] of specs) {
			const enabled = this._locked
				? (key === 'island-face-id' && this._settings.get_boolean(key))
				: this._settings.get_boolean(key);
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

				if (key === 'island-privacy') {
					this._pill?.setPrivacyDots([]);
				} else if (key === 'island-shelf') {
					this._pill?.setShelfCount(0);
				} else if (key === 'island-live-activities') {
					this._queue.liveActivities.clear();

					if (!this._queue.active) {
						this._pill?.setOpen(false);
					}
				} else if (key === 'island-face-id' && this._queue.active?.category === 'face-id') {
					this._advanceOrHide();
				}
			}
		}
	}

	_showLive(live) {
		if (!live || !this._pill || this._dateMenu?.menu.isOpen) {
			return;
		}

		this._pill.setItem(live);
		this._card.setItem(live, this._pill, this._dateMenu);
		this._pill.setOpen(true);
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

		// Keep OSD and Face ID compact in Stage 1 unless the user hovers over them.
		if (item.category !== 'osd' && item.category !== 'face-id'
			&& this._isHovered() && this._settings.get_boolean('island-hover-expand')) {
			this._cancelDismiss();
			this._card.open(this._pill, this._dateMenu);
		} else {
			this._scheduleDismiss(item.durationMs);
		}
	}

	_setExpandedForTest(expanded) {
		const display = this._queue.displayItem();

		if (!display && !this._canOpenHub()) {
			return;
		}

		if (expanded) {
			this._cancelDismiss();

			if (display) {
				this._card.setItem(display, this._pill, this._dateMenu);
			} else {
				this._syncHubCard(false);
			}

			this._card.open(this._pill, this._dateMenu);
		} else {
			this._card.close();

			if (this._queue.active) {
				this._scheduleDismiss(RESUME_TAIL_MS);
			}
		}
	}

	_isHovered() {
		return Boolean(this._dateMenu?.hover || this._card?.hover);
	}

	_onHoverChanged() {
		if (this._locked) {
			return;
		}

		const display = this._queue.displayItem();
		const canHub = this._canOpenHub();

		if (!display && !canHub && !this._card?.isOpen) {
			return;
		}

		if (this._isHovered()) {
			this._cancelTimer('_leaveTimer');
			this._cancelDismiss();

			if (this._settings.get_boolean('island-hover-expand') && !this._card.isOpen && !this._dwellTimer) {
				this._dwellTimer = this._timeout(HOVER_DWELL_MS, () => {
					this._dwellTimer = 0;

					if (!this._isHovered()) {
						return;
					}

					const current = this._queue.displayItem();

					if (current) {
						this._card.setItem(current, this._pill, this._dateMenu);
						this._card.open(this._pill, this._dateMenu);
					} else if (this._canOpenHub()) {
						this._syncHubCard(false);
						this._card.open(this._pill, this._dateMenu);
					}
				});
			}
		} else {
			this._cancelTimer('_dwellTimer');

			if (!this._leaveTimer) {
				this._leaveTimer = this._timeout(LEAVE_GRACE_MS, () => {
					this._leaveTimer = 0;

					if (this._isHovered()) {
						return;
					}

					this._card.close();

					if (this._queue.active) {
						this._scheduleDismiss(RESUME_TAIL_MS);
					} else {
						const live = this._queue.currentLive();

						if (live) {
							this._showLive(live);
						} else {
							this._pill?.setOpen(false);
						}
					}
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
			return;
		}

		const live = this._queue.currentLive();

		if (live) {
			this._card.close();
			this._showLive(live);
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
		Main.sessionMode?.disconnectObject(this);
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

			this._pill._timeline?.stop();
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
		this._queue.liveActivities.clear();
		this._queue.clear();
		iconCache.clear();
	}
}
