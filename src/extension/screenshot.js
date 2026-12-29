// Floating Screenshot Thumbnail HUD coordinator + Native Liquid Glass Pin-to-Screen module for Meniscus.
// Zero idle GPU/CPU cost: event-driven capture listeners (Main.screenshotUI + inotify FileMonitor),
// on-demand GTK4 Drag-and-Drop HUD (exits to 0 RAM after 5s), and lightweight Shell-native GlassPane Pins.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import { motionAllowed } from './motion.js';
import { GlassPane } from './pane.js';
import {
	DEFAULT_HUD_DURATION_MS,
	DEFAULT_MAX_PINS,
	HUD_DOCK_CLEARANCE,
	HUD_HEIGHT,
	HUD_WIDTH,
	PinRegistry,
	ScreenshotDeduplicator,
	adjustOpacity,
	clampPinRect,
	computeHudPosition,
	computePinFitSize,
	computePinZoom,
	isScreenshotFilename,
	nextOpacityStep,
} from './screenshotData.js';

export const SHOT_HUD_APP_ID = 'io.samvivan.meniscus.ShotHud';

const DBUS_PATH = '/org/gnome/shell/extensions/GlassSurfaces/Screenshot';
const DBUS_IFACE = `<node>
  <interface name="org.gnome.shell.extensions.GlassSurfaces.Screenshot">
    <method name="ShowFile">
      <arg type="s" direction="in" name="path"/>
    </method>
    <method name="PinFile">
      <arg type="s" direction="in" name="path"/>
    </method>
    <method name="CopyFile">
      <arg type="s" direction="in" name="path"/>
    </method>
    <method name="DeleteFile">
      <arg type="s" direction="in" name="path"/>
    </method>
    <method name="DismissHud"/>
    <method name="CloseAllPins"/>
    <method name="GetState">
      <arg type="s" direction="out" name="json"/>
    </method>
  </interface>
</node>`;

const SUPPRESS_WINDOW_MS = 1800;
const PIN_CHROME_PAD = 6;
const RESIZE_GRIP_SIZE = 20;

function nowMs() {
	return GLib.get_monotonic_time() / 1000;
}

function isDarkStyle() {
	try {
		const gs = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });

		return gs.get_string('color-scheme') === 'prefer-dark';
	} catch {
		return true;
	}
}

function screenshotsDirectory() {
	const pics = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir();

	return GLib.build_filenamev([pics, 'Screenshots']);
}

function loadPixbufAsync(file, maxW, maxH, cancellable) {
	return new Promise((resolve, reject) => {
		file.read_async(GLib.PRIORITY_DEFAULT, cancellable, (src, readRes) => {
			let stream;

			try {
				stream = src.read_finish(readRes);
			} catch (error) {
				reject(error);
				return;
			}

			GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
				stream,
				maxW,
				maxH,
				true,
				cancellable,
				(_pixSrc, pixRes) => {
					try {
						const pixbuf = GdkPixbuf.Pixbuf.new_from_stream_finish(pixRes);

						resolve(pixbuf);
					} catch (error) {
						reject(error);
					} finally {
						try {
							stream.close(null);
						} catch {}
					}
				}
			);
		});
	});
}

function pixbufToImageContent(pixbuf) {
	const coglContext = global.stage.context.get_backend().get_cogl_context();
	const hasAlpha = pixbuf.get_has_alpha();
	const format = hasAlpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888;
	const width = pixbuf.get_width();
	const height = pixbuf.get_height();
	const rowstride = pixbuf.get_rowstride();
	const content = St.ImageContent.new_with_preferred_size(width, height);

	content.set_bytes(coglContext, pixbuf.read_pixel_bytes(), format, width, height, rowstride);
	return content;
}

/**
 * Lightweight, always-on-top Liquid Glass pinned screenshot floating over all windows.
 * Uses only a single bounded GPU texture + lazy GlassPane, with zero polling timers.
 */
class PinnedScreenshot {
	constructor({ filePath, pixbuf, workArea, offsetIndex, onClose, onCopy, onShare, onDelete }) {
		this._filePath = filePath;
		this._onClose = onClose;
		this._onCopy = onCopy;
		this._onShare = onShare;
		this._onDelete = onDelete;
		this._destroyed = false;
		this._opacity = 1.0;
		this._copyTimerId = 0;
		this._toastTimerId = 0;
		this._closing = false;

		this._imgW = Math.max(1, pixbuf.get_width());
		this._imgH = Math.max(1, pixbuf.get_height());
		this._aspect = this._imgW / this._imgH;
		this._initialFit = computePinFitSize(this._imgW, this._imgH, workArea, 0.42);
		this._width = this._initialFit.width;
		this._height = this._initialFit.height;

		const step = (offsetIndex % 5) * 28;
		const startX = Math.round(workArea.x + workArea.width - this._width - 36 - step);
		const startY = Math.round(workArea.y + 44 + step);
		const clamped = clampPinRect({
			x: startX,
			y: startY,
			width: this._width + PIN_CHROME_PAD * 2,
			height: this._height + PIN_CHROME_PAD * 2,
		}, workArea);

		this._x = clamped.x;
		this._y = clamped.y;

		this._dragMode = null; // 'move' | 'resize' | null
		this._dragOrigin = null;
		this._stageCaptureId = 0;

		this._root = new St.Widget({
			style_class: isDarkStyle() ? 'glass-shot-pin' : 'glass-shot-pin light',
			reactive: true,
			track_hover: true,
			layout_manager: new Clutter.BinLayout(),
			x: this._x,
			y: this._y,
			width: this._width + PIN_CHROME_PAD * 2,
			height: this._height + PIN_CHROME_PAD * 2,
		});

		this._content = pixbufToImageContent(pixbuf);
		this._image = new St.Widget({
			style_class: 'glass-shot-pin-image',
			content: this._content,
			content_gravity: Clutter.ContentGravity.RESIZE_ASPECT,
			x_expand: true,
			y_expand: true,
			reactive: false,
		});

		this._imageWrap = new St.Bin({
			style_class: 'glass-shot-pin-wrap',
			x_expand: true,
			y_expand: true,
			child: this._image,
		});
		this._root.add_child(this._imageWrap);

		// Hover-only minimalist glass toolbar + live tooltip pill.
		this._chromeTop = new St.BoxLayout({
			style_class: 'glass-shot-pin-top',
			orientation: Clutter.Orientation.VERTICAL,
			x_align: Clutter.ActorAlign.END,
			y_align: Clutter.ActorAlign.START,
			x_expand: true,
			y_expand: true,
		});

		this._toolbar = new St.BoxLayout({
			style_class: 'glass-shot-pin-bar',
			reactive: true,
			track_hover: true,
			x_align: Clutter.ActorAlign.END,
			opacity: 0,
			visible: false,
		});

		this._tooltip = new St.Label({
			style_class: 'glass-shot-pin-tooltip',
			x_align: Clutter.ActorAlign.END,
			opacity: 0,
			visible: false,
			reactive: false,
		});

		this._copyBtn = this._makeToolBtn('edit-copy-symbolic', 'Copy to clipboard', () => {
			this._onCopy?.(this._filePath);
			this._flashCopied();
			this._showToast('Copied to clipboard', 'ok');
		});
		this._shareBtn = this._makeToolBtn('document-send-symbolic', 'Drag to chat / browser', () => {
			this._onShare?.(this._filePath);
			this._showToast('Drag preview ready');
		});
		this._opacityBtn = this._makeToolBtn('display-brightness-symbolic', () => `Opacity ${Math.round(this._opacity * 100)}%`, () => {
			const next = nextOpacityStep(this._opacity);

			this.setOpacity(next);
			this._showToast(`Opacity ${Math.round(next * 100)}%`);
			this._showTooltip(`Opacity ${Math.round(next * 100)}%`);
		});
		this._resetBtn = this._makeToolBtn('zoom-original-symbolic', 'Reset size & opacity', () => {
			this.resetGeometry();
			this._showToast('Reset 1:1');
		});
		this._deleteBtn = this._makeToolBtn('user-trash-symbolic', 'Delete file & unpin', () => {
			this._closeWithAnim(() => this._onDelete?.(this));
		}, 'danger');
		this._closeBtn = this._makeToolBtn('window-close-symbolic', 'Unpin from screen', () => {
			this._closeWithAnim(() => this._onClose?.(this));
		}, 'danger');

		[this._copyBtn, this._shareBtn, this._opacityBtn, this._resetBtn, this._deleteBtn, this._closeBtn]
			.forEach(btn => this._toolbar.add_child(btn));
		this._chromeTop.add_child(this._toolbar);
		this._chromeTop.add_child(this._tooltip);
		this._root.add_child(this._chromeTop);

		// Brief frosted status feedback pill shown whenever an action runs (Copy, Zoom, Opacity, Reset).
		this._toast = new St.Label({
			style_class: 'glass-shot-pin-toast',
			x_align: Clutter.ActorAlign.CENTER,
			y_align: Clutter.ActorAlign.END,
			x_expand: true,
			y_expand: true,
			opacity: 0,
			visible: false,
			reactive: false,
		});
		this._root.add_child(this._toast);

		// Subtle corner resize handle visible on hover.
		this._resizeGrip = new St.Widget({
			style_class: 'glass-shot-pin-grip',
			reactive: true,
			track_hover: true,
			width: RESIZE_GRIP_SIZE,
			height: RESIZE_GRIP_SIZE,
			x_align: Clutter.ActorAlign.END,
			y_align: Clutter.ActorAlign.END,
			x_expand: true,
			y_expand: true,
			opacity: 0,
		});
		this._root.add_child(this._resizeGrip);

		// Attach Meniscus Liquid Glass pane behind the pinned frame (respects High Contrast).
		if (!St.Settings.get().high_contrast) {
			try {
				this._pane = new GlassPane(this._root);
				this._root.insert_child_at_index(this._pane, 0);
			} catch {
				this._pane = null;
			}
		}

		this._connectEvents();
		Main.layoutManager.addTopChrome(this._root, {
			trackFullscreen: false,
		});

		if (motionAllowed()) {
			this._root.set_pivot_point(0.5, 0.5);
			this._root.opacity = 0;
			this._root.scale_x = 0.9;
			this._root.scale_y = 0.9;
			this._root.ease({
				opacity: 255,
				scale_x: 1,
				scale_y: 1,
				duration: 180,
				mode: Clutter.AnimationMode.EASE_OUT_BACK,
			});
		}
	}

	_makeToolBtn(iconName, tipText, onClick, extraClass = '') {
		const labelText = () => typeof tipText === 'function' ? tipText() : tipText;
		const btn = new St.Button({
			style_class: extraClass ? `glass-shot-pin-btn ${extraClass}` : 'glass-shot-pin-btn',
			child: new St.Icon({ icon_name: iconName, icon_size: 14 }),
			accessible_name: labelText(),
			track_hover: true,
			can_focus: true,
		});

		btn.connect('clicked', onClick);
		btn.connect('notify::hover', () => {
			if (this._destroyed) {
				return;
			}

			if (btn.hover) {
				this._showTooltip(labelText());
			} else {
				this._hideTooltipIfNoneHovered();
			}
		});
		return btn;
	}

	_showTooltip(text) {
		if (this._destroyed || !this._tooltip) {
			return;
		}

		this._tooltip.text = text;
		this._tooltip.visible = true;
		this._tooltip.remove_all_transitions();

		if (motionAllowed()) {
			this._tooltip.ease({
				opacity: 255,
				duration: 100,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			});
		} else {
			this._tooltip.opacity = 255;
		}
	}

	_hideTooltipIfNoneHovered() {
		if (this._destroyed || !this._tooltip) {
			return;
		}

		const anyHovered = this._toolbar?.get_children().some(btn => btn.hover);

		if (anyHovered) {
			return;
		}

		this._tooltip.remove_all_transitions();

		if (motionAllowed()) {
			this._tooltip.ease({
				opacity: 0,
				duration: 90,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
				onComplete: () => {
					if (!this._destroyed && this._tooltip && !this._toolbar?.get_children().some(b => b.hover)) {
						this._tooltip.visible = false;
					}
				},
			});
		} else {
			this._tooltip.opacity = 0;
			this._tooltip.visible = false;
		}
	}

	_showToast(message, tone = '') {
		if (this._destroyed || !this._toast) {
			return;
		}

		if (this._toastTimerId) {
			GLib.source_remove(this._toastTimerId);
			this._toastTimerId = 0;
		}

		this._toast.text = message;
		this._toast.remove_style_class_name('ok');
		this._toast.remove_style_class_name('danger');

		if (tone) {
			this._toast.add_style_class_name(tone);
		}

		this._toast.visible = true;
		this._toast.remove_all_transitions();

		if (motionAllowed()) {
			this._toast.ease({
				opacity: 255,
				duration: 110,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			});
		} else {
			this._toast.opacity = 255;
		}

		this._toastTimerId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 1200, () => {
			this._toastTimerId = 0;

			if (this._destroyed || !this._toast) {
				return;
			}

			if (motionAllowed()) {
				this._toast.ease({
					opacity: 0,
					duration: 160,
					mode: Clutter.AnimationMode.EASE_OUT_QUAD,
					onComplete: () => {
						if (!this._destroyed && this._toast) {
							this._toast.visible = false;
						}
					},
				});
			} else {
				this._toast.opacity = 0;
				this._toast.visible = false;
			}
		});
	}

	_closeWithAnim(done) {
		if (this._destroyed || this._closing) {
			return;
		}

		this._closing = true;
		this._stopDrag();

		if (!motionAllowed() || !this._root) {
			done();
			return;
		}

		this._root.reactive = false;
		this._root.remove_all_transitions();
		this._root.set_pivot_point(0.5, 0.5);
		this._root.ease({
			opacity: 0,
			scale_x: 0.9,
			scale_y: 0.9,
			duration: 130,
			mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			onStopped: () => done(),
		});
	}

	_flashCopied() {
		if (this._copyTimerId) {
			GLib.source_remove(this._copyTimerId);
			this._copyTimerId = 0;
		}

		if (this._toastTimerId) {
			GLib.source_remove(this._toastTimerId);
			this._toastTimerId = 0;
		}

		this._copyBtn.child.icon_name = 'object-select-symbolic';
		this._copyBtn.add_style_class_name('copied');
		this._copyTimerId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 900, () => {
			this._copyTimerId = 0;

			if (!this._destroyed) {
				this._copyBtn.child.icon_name = 'edit-copy-symbolic';
				this._copyBtn.remove_style_class_name('copied');
			}
		});
	}

	_connectEvents() {
		this._root.connectObject(
			'notify::hover', () => this._syncChromeVisibility(),
			'button-press-event', (_actor, event) => this._onButtonPress(event),
			'scroll-event', (_actor, event) => this._onScroll(event),
			this
		);
		this._toolbar.connectObject(
			'notify::hover', () => this._syncChromeVisibility(),
			this
		);
		this._resizeGrip.connectObject(
			'notify::hover', () => this._syncChromeVisibility(),
			'button-press-event', (_actor, event) => {
				if (event.get_button() === 1) {
					this._startDrag('resize', event);
					return Clutter.EVENT_STOP;
				}

				return Clutter.EVENT_PROPAGATE;
			},
			this
		);
	}

	_isHovered() {
		return Boolean(this._root?.hover || this._toolbar?.hover || this._resizeGrip?.hover);
	}

	_syncChromeVisibility() {
		if (this._destroyed) {
			return;
		}

		const show = this._isHovered() || this._dragMode !== null;

		if (show) {
			this._toolbar.visible = true;
		}

		this._toolbar.remove_all_transitions();
		this._resizeGrip.remove_all_transitions();

		if (!show) {
			this._hideTooltipIfNoneHovered();
		}

		if (motionAllowed()) {
			this._toolbar.ease({
				opacity: show ? 255 : 0,
				duration: 120,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
				onComplete: () => {
					if (!this._destroyed && !this._isHovered() && !this._dragMode) {
						this._toolbar.visible = false;
					}
				},
			});
			this._resizeGrip.ease({
				opacity: show ? 220 : 0,
				duration: 120,
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
			});
		} else {
			this._toolbar.opacity = show ? 255 : 0;
			this._toolbar.visible = show;
			this._resizeGrip.opacity = show ? 220 : 0;
		}
	}

	_onButtonPress(event) {
		const source = global.stage.get_event_actor(event);

		if (source && (this._chromeTop?.contains(source) || this._toolbar?.contains(source) || this._resizeGrip?.contains(source))) {
			return Clutter.EVENT_PROPAGATE;
		}

		const btn = event.get_button();

		if (btn === 2) {
			this._closeWithAnim(() => this._onClose?.(this));
			return Clutter.EVENT_STOP;
		}

		if (btn === 1) {
			// Raise this pin above sibling pins.
			this._root.get_parent()?.set_child_above_sibling(this._root, null);
			this._startDrag('move', event);
			return Clutter.EVENT_STOP;
		}

		return Clutter.EVENT_PROPAGATE;
	}

	_startDrag(mode, event) {
		this._stopDrag();
		const [px, py] = event.get_coords();

		this._dragMode = mode;
		this._dragOrigin = {
			px,
			py,
			x: this._x,
			y: this._y,
			w: this._width,
			h: this._height,
		};

		this._stageCaptureId = global.stage.connect('captured-event', (_stage, ev) => {
			if (this._destroyed) {
				this._stopDrag();
				return Clutter.EVENT_PROPAGATE;
			}

			const type = ev.type();

			if (type === Clutter.EventType.MOTION) {
				const [mx, my] = ev.get_coords();

				this._updateDrag(mx, my);
				return Clutter.EVENT_STOP;
			}

			if (type === Clutter.EventType.BUTTON_RELEASE) {
				this._stopDrag();
				this._syncChromeVisibility();
				// Always propagate release so Mutter/Clutter gesture recognizers stay in sync.
				return Clutter.EVENT_PROPAGATE;
			}

			return Clutter.EVENT_PROPAGATE;
		});
	}

	_updateDrag(mx, my) {
		if (!this._dragOrigin) {
			return;
		}

		const dx = mx - this._dragOrigin.px;
		const dy = my - this._dragOrigin.py;
		const workArea = this._currentWorkArea();

		if (this._dragMode === 'move') {
			const next = clampPinRect({
				x: this._dragOrigin.x + dx,
				y: this._dragOrigin.y + dy,
				width: this._width + PIN_CHROME_PAD * 2,
				height: this._height + PIN_CHROME_PAD * 2,
			}, workArea);

			this._x = next.x;
			this._y = next.y;
			this._root.set_position(this._x, this._y);
		} else if (this._dragMode === 'resize') {
			const maxW = Math.round(workArea.width * 0.85);
			const maxH = Math.round(workArea.height * 0.85);
			let nextW = Math.max(120, Math.min(maxW, Math.round(this._dragOrigin.w + dx)));
			let nextH = Math.round(nextW / this._aspect);

			if (nextH > maxH) {
				nextH = maxH;
				nextW = Math.round(nextH * this._aspect);
			}

			if (nextH < 80) {
				nextH = 80;
				nextW = Math.round(nextH * this._aspect);
			}

			this._width = nextW;
			this._height = nextH;
			this._root.set_size(this._width + PIN_CHROME_PAD * 2, this._height + PIN_CHROME_PAD * 2);
		}
	}

	_stopDrag() {
		if (this._stageCaptureId) {
			global.stage.disconnect(this._stageCaptureId);
			this._stageCaptureId = 0;
		}

		this._dragMode = null;
		this._dragOrigin = null;
	}

	_onScroll(event) {
		const dir = event.get_scroll_direction();
		let step = 0;

		if (dir === Clutter.ScrollDirection.UP) {
			step = 1;
		} else if (dir === Clutter.ScrollDirection.DOWN) {
			step = -1;
		} else if (dir === Clutter.ScrollDirection.SMOOTH) {
			const [, dy] = event.get_scroll_delta();

			step = dy < -0.1 ? 1 : dy > 0.1 ? -1 : 0;
		}

		if (step === 0) {
			return Clutter.EVENT_PROPAGATE;
		}

		if (event.get_state() & Clutter.ModifierType.CONTROL_MASK) {
			const next = adjustOpacity(this._opacity, step);

			this.setOpacity(next);
			this._showToast(`Opacity ${Math.round(next * 100)}%`);
		} else {
			this.zoomBy(step);
			const pct = Math.round((this._width / Math.max(1, this._initialFit.width)) * 100);

			this._showToast(`Zoom ${pct}%`);
		}

		return Clutter.EVENT_STOP;
	}

	_currentWorkArea() {
		const mon = Main.layoutManager.findIndexForActor(this._root);
		const idx = mon >= 0 ? mon : Main.layoutManager.primaryIndex;

		return Main.layoutManager.getWorkAreaForMonitor(idx);
	}

	zoomBy(deltaSteps) {
		if (this._destroyed) {
			return;
		}

		const workArea = this._currentWorkArea();
		const next = computePinZoom(
			{ x: this._x, y: this._y, width: this._width, height: this._height },
			this._aspect,
			deltaSteps,
			workArea
		);

		this._x = next.x;
		this._y = next.y;
		this._width = next.width;
		this._height = next.height;
		this._root.set_position(this._x, this._y);
		this._root.set_size(this._width + PIN_CHROME_PAD * 2, this._height + PIN_CHROME_PAD * 2);
	}

	setOpacity(opacity) {
		if (this._destroyed) {
			return;
		}

		this._opacity = Math.max(0.25, Math.min(1.0, Number(opacity) || 1.0));
		this._root.opacity = Math.round(this._opacity * 255);
	}

	resetGeometry() {
		if (this._destroyed) {
			return;
		}

		const workArea = this._currentWorkArea();

		this._width = this._initialFit.width;
		this._height = this._initialFit.height;
		const clamped = clampPinRect({
			x: this._x,
			y: this._y,
			width: this._width + PIN_CHROME_PAD * 2,
			height: this._height + PIN_CHROME_PAD * 2,
		}, workArea);

		this._x = clamped.x;
		this._y = clamped.y;
		this._root.set_position(this._x, this._y);
		this._root.set_size(this._width + PIN_CHROME_PAD * 2, this._height + PIN_CHROME_PAD * 2);
		this.setOpacity(1.0);
	}

	getInfo() {
		return {
			path: this._filePath,
			x: this._x,
			y: this._y,
			width: this._width,
			height: this._height,
			opacity: this._opacity,
		};
	}

	destroy() {
		if (this._destroyed) {
			return;
		}

		this._destroyed = true;
		this._stopDrag();

		if (this._copyTimerId) {
			GLib.source_remove(this._copyTimerId);
			this._copyTimerId = 0;
		}

		if (this._toastTimerId) {
			GLib.source_remove(this._toastTimerId);
			this._toastTimerId = 0;
		}

		this._root?.disconnectObject(this);
		this._toolbar?.disconnectObject(this);
		this._resizeGrip?.disconnectObject(this);

		if (this._root) {
			try {
				Main.layoutManager.removeChrome(this._root);
			} catch {}
			this._root.destroy();
		}

		this._pane = null;
		this._image = null;
		this._imageWrap = null;
		this._chromeTop = null;
		this._toolbar = null;
		this._tooltip = null;
		this._toast = null;
		this._resizeGrip = null;
		this._content = null;
		this._root = null;
	}
}

export class ScreenshotTools {
	constructor(settings, path, _locked, _hooks = null) {
		this._settings = settings;
		this._extPath = path;
		this._cancellable = new Gio.Cancellable();
		this._dedup = new ScreenshotDeduplicator(2500, 32);
		this._pins = new PinRegistry(settings.get_int('screenshot-pin-max') || DEFAULT_MAX_PINS);
		this._injections = new InjectionManager();
		this._hudProc = null;
		this._hudWindow = null;
		this._lastCaptureMs = 0;
		this._dbus = null;
		this._monitor = null;
		this._pendingMonitorTimers = new Set();

		this._connectScreenshotUI();
		this._watchDirectory();
		this._watchHudWindows();
		this._hookNotificationSuppression();
		this._exportDbus();

		settings.connectObject(
			'changed::screenshot-pin-max', () => {
				const evicted = this._pins.setMaxPins(settings.get_int('screenshot-pin-max') || DEFAULT_MAX_PINS);

				evicted.forEach(pin => pin.destroy());
			},
			this
		);
	}

	_connectScreenshotUI() {
		Main.screenshotUI?.connectObject('screenshot-taken', (_ui, file) => {
			const filePath = file?.get_path?.();

			if (filePath) {
				this._onScreenshotFile(filePath);
			}
		}, this);
	}

	_watchDirectory() {
		const dirPath = screenshotsDirectory();
		const dir = Gio.File.new_for_path(dirPath);

		try {
			dir.make_directory_with_parents(null);
		} catch {}

		try {
			this._monitor = dir.monitor_directory(Gio.FileMonitorFlags.NONE, this._cancellable);
			this._monitor.connectObject('changed', (_mon, file, _otherFile, eventType) => {
				if (eventType !== Gio.FileMonitorEvent.CHANGES_DONE_HINT
					&& eventType !== Gio.FileMonitorEvent.CREATED) {
					return;
				}

				const name = file?.get_basename?.();
				const filePath = file?.get_path?.();

				if (!filePath || !isScreenshotFilename(name)) {
					return;
				}

				// Wait briefly on CREATED so writers finish flushing PNG headers.
				if (eventType === Gio.FileMonitorEvent.CREATED) {
					const tid = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 140, () => {
						this._pendingMonitorTimers.delete(tid);
						this._onScreenshotFile(filePath);
					});

					this._pendingMonitorTimers.add(tid);
				} else {
					this._onScreenshotFile(filePath);
				}
			}, this);
		} catch (error) {
			console.warn(`glass-surfaces: screenshot folder monitor unavailable: ${error.message}`);
			this._monitor = null;
		}
	}

	_hookNotificationSuppression() {
		const tools = this;

		this._injections.overrideMethod(MessageTray.Source.prototype, 'addNotification', original => function (notification) {
			if (tools._settings?.get_boolean('screenshot-suppress-notification')
				&& nowMs() - tools._lastCaptureMs < SUPPRESS_WINDOW_MS
				&& notification?.isTransient
				&& /screenshot/i.test(`${this.title ?? ''} ${notification.title ?? ''}`)) {
				return undefined;
			}

			return original.call(this, notification);
		});
	}

	_isHudWindow(win) {
		if (!win) {
			return false;
		}

		return win.get_gtk_application_id?.() === SHOT_HUD_APP_ID
			|| win.get_wm_class?.() === SHOT_HUD_APP_ID
			|| win.get_title?.() === 'Meniscus Screenshot';
	}

	_watchHudWindows() {
		const checkWin = win => {
			if (!win || win._meniscusShotHud) {
				return;
			}

			if (this._isHudWindow(win)) {
				this._attachHudWindow(win);
			}
		};

		global.display.connectObject('window-created', (_display, win) => {
			if (!win) {
				return;
			}

			checkWin(win);

			if (!win._meniscusShotHud) {
				win.connectObject(
					'notify::gtk-application-id', () => checkWin(win),
					'notify::wm-class', () => checkWin(win),
					'notify::title', () => checkWin(win),
					'unmanaging', () => win.disconnectObject(this),
					this
				);
			}
		}, this);

		global.window_manager.connectObject('map', (_wm, actor) => {
			checkWin(actor?.meta_window);
		}, this);
	}

	_attachHudWindow(win) {
		this._hudWindow = win;
		win._meniscusShotHud = true;

		const position = () => {
			if (this._hudWindow !== win) {
				return;
			}

			const monitorIdx = Main.layoutManager.primaryIndex;
			const workArea = Main.layoutManager.getWorkAreaForMonitor(monitorIdx);
			const frame = win.get_frame_rect();
			const w = frame.width > 50 ? frame.width : HUD_WIDTH;
			const h = frame.height > 50 ? frame.height : HUD_HEIGHT;
			const corner = this._settings.get_string('screenshot-position') || 'bottom-right';
			const dockOnBottom = this._settings.get_boolean('show-dock')
				&& this._settings.get_string('dock-position') === 'bottom';
			const clearance = dockOnBottom ? HUD_DOCK_CLEARANCE : 20;
			const pos = computeHudPosition(workArea, w, h, corner, clearance);

			try {
				win.make_above();
				win.stick();
				win.move_frame(true, pos.x, pos.y);
			} catch {}
		};

		const schedulePosition = () => {
			position();
			const tid = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 40, () => {
				this._pendingMonitorTimers.delete(tid);
				position();
			});

			this._pendingMonitorTimers.add(tid);
		};

		const actor = win.get_compositor_private();

		actor?.connectObject('first-frame', schedulePosition, this);
		win.connectObject(
			'size-changed', position,
			'shown', schedulePosition,
			'unmanaging', () => {
				win.disconnectObject(this);
				actor?.disconnectObject(this);

				if (this._hudWindow === win) {
					this._hudWindow = null;
				}
			},
			this
		);

		schedulePosition();
	}

	_onScreenshotFile(filePath) {
		if (!GLib.file_test(filePath, GLib.FileTest.IS_REGULAR)) {
			return;
		}

		if (!this._dedup.accept(filePath, nowMs())) {
			return;
		}

		this._lastCaptureMs = nowMs();
		this.showHud(filePath);
	}

	showHud(filePath) {
		if (!filePath || !GLib.file_test(filePath, GLib.FileTest.IS_REGULAR)) {
			return;
		}

		this.dismissHud();

		const helperPath = GLib.build_filenamev([this._extPath, 'screenshotHud.js']);

		if (!GLib.file_test(helperPath, GLib.FileTest.IS_REGULAR)) {
			return;
		}

		const durationMs = Math.max(2000, Math.min(15000, (this._settings.get_int('screenshot-duration') || 5) * 1000));
		const darkArg = isDarkStyle() ? '1' : '0';

		try {
			const launcher = new Gio.SubprocessLauncher({ flags: Gio.SubprocessFlags.NONE });

			launcher.setenv('NO_AT_BRIDGE', '1', true);
			const proc = launcher.spawnv(['gjs', '-m', helperPath, filePath, String(durationMs), darkArg]);

			this._hudProc = proc;
			proc.wait_async(this._cancellable, (src, res) => {
				try {
					src.wait_finish(res);
				} catch {}

				if (this._hudProc === proc) {
					this._hudProc = null;
				}
			});
		} catch (error) {
			console.warn(`glass-surfaces: screenshot HUD failed to launch: ${error.message}`);
		}
	}

	dismissHud() {
		if (this._hudProc) {
			try {
				this._hudProc.force_exit();
			} catch {}
			this._hudProc = null;
		}

		if (this._hudWindow) {
			const win = this._hudWindow;

			this._hudWindow = null;
			try {
				win.disconnectObject(this);
				win.get_compositor_private()?.disconnectObject(this);
				win.delete(global.get_current_time());
			} catch {}
		}
	}

	async pinFile(filePath) {
		if (!filePath || !GLib.file_test(filePath, GLib.FileTest.IS_REGULAR)) {
			return false;
		}

		const monitorIdx = Main.layoutManager.primaryIndex;
		const workArea = Main.layoutManager.getWorkAreaForMonitor(monitorIdx);
		const file = Gio.File.new_for_path(filePath);

		let pixbuf;

		try {
			// Cap decoded texture size to monitor bounds to keep RAM/VRAM strictly low even for 8K shots.
			pixbuf = await loadPixbufAsync(file, workArea.width, workArea.height, this._cancellable);
		} catch (error) {
			console.warn(`glass-surfaces: failed to load pinned screenshot: ${error.message}`);
			return false;
		}

		if (this._cancellable.is_cancelled() || !pixbuf) {
			return false;
		}

		const pin = new PinnedScreenshot({
			filePath,
			pixbuf,
			workArea,
			offsetIndex: this._pins.count,
			onClose: target => {
				this._pins.remove(target);
				target.destroy();
			},
			onDelete: target => {
				const path = target._filePath;

				this._pins.remove(target);
				target.destroy();
				this.deleteFile(path);
			},
			onCopy: path => this.copyFile(path),
			onShare: path => this.showHud(path),
		});

		const evicted = this._pins.add(pin);

		evicted.forEach(old => old.destroy());
		return true;
	}

	copyFile(filePath) {
		if (!filePath || !GLib.file_test(filePath, GLib.FileTest.IS_REGULAR)) {
			return;
		}

		const file = Gio.File.new_for_path(filePath);

		file.load_contents_async(this._cancellable, (src, res) => {
			try {
				const [ok, contents] = src.load_contents_finish(res);

				if (!ok || !contents?.length) {
					return;
				}

				const mime = filePath.toLowerCase().endsWith('.jpg') || filePath.toLowerCase().endsWith('.jpeg')
					? 'image/jpeg'
					: filePath.toLowerCase().endsWith('.webp')
						? 'image/webp'
						: 'image/png';

				St.Clipboard.get_default().set_content(
					St.ClipboardType.CLIPBOARD,
					mime,
					GLib.Bytes.new(contents)
				);
			} catch (error) {
				console.warn(`glass-surfaces: failed to copy screenshot: ${error.message}`);
			}
		});
	}

	deleteFile(filePath) {
		if (!filePath || !GLib.file_test(filePath, GLib.FileTest.IS_REGULAR)) {
			return;
		}

		const file = Gio.File.new_for_path(filePath);

		file.trash_async(GLib.PRIORITY_DEFAULT, this._cancellable, (src, res) => {
			try {
				src.trash_finish(res);
			} catch {
				try {
					src.delete_async(GLib.PRIORITY_DEFAULT, this._cancellable, null);
				} catch {}
			}
		});
	}

	closeAllPins() {
		const all = this._pins.clear();

		all.forEach(pin => pin.destroy());
	}

	getState() {
		return {
			hudActive: Boolean(this._hudProc || this._hudWindow),
			pinCount: this._pins.count,
			pins: this._pins.items.map(pin => pin.getInfo()),
		};
	}

	_exportDbus() {
		try {
			const service = {
				ShowFile: path => this.showHud(path),
				PinFile: path => {
					this.pinFile(path).catch(error => console.warn(`glass-surfaces: PinFile: ${error.message}`));
				},
				CopyFile: path => this.copyFile(path),
				DeleteFile: path => this.deleteFile(path),
				DismissHud: () => this.dismissHud(),
				CloseAllPins: () => this.closeAllPins(),
				GetState: () => JSON.stringify(this.getState()),
			};

			this._dbus = Gio.DBusExportedObject.wrapJSObject(DBUS_IFACE, service);
			this._dbus.export(Gio.DBus.session, DBUS_PATH);
		} catch (error) {
			console.warn(`glass-surfaces: Screenshot D-Bus export failed: ${error.message}`);
			this._dbus = null;
		}
	}

	destroy() {
		this._cancellable.cancel();

		for (const id of this._pendingMonitorTimers) {
			GLib.source_remove(id);
		}

		this._pendingMonitorTimers.clear();

		if (this._dbus) {
			try {
				this._dbus.unexport();
			} catch {}
			this._dbus = null;
		}

		this._injections?.clear();
		this._injections = null;

		this._monitor?.disconnectObject(this);
		try {
			this._monitor?.cancel();
		} catch {}
		this._monitor = null;

		Main.screenshotUI?.disconnectObject(this);
		global.window_manager.disconnectObject(this);
		global.display.disconnectObject(this);
		for (const win of global.display.list_all_windows()) {
			win.disconnectObject(this);
		}
		this._settings?.disconnectObject(this);

		this.dismissHud();
		this.closeAllPins();
		this._dedup.clear();
		this._settings = null;
	}
}
