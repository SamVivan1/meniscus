// Glass behind app windows and their popovers, wherever the app itself leaves its background see-through.
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { BlurredWallpaper } from './blur.js';
import { GlassSheet, LENS_MARGIN } from './pane.js';
import { perf } from './perf.js';

// Text sits right on this glass, so what is behind it has to be calmer than behind a menu.
const BLUR_RADIUS = 24;

// $wm_radius and $mn_radius of the GTK themes.
const WINDOW_RADIUS = 24;
const POPUP_RADIUS = 16;

const POPUPS = [Meta.WindowType.DROPDOWN_MENU, Meta.WindowType.POPUP_MENU, Meta.WindowType.COMBO];
const WINDOWS = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY];
const MOVES = [Meta.GrabOp.MOVING, Meta.GrabOp.MOVING_UNCONSTRAINED, Meta.GrabOp.KEYBOARD_MOVING];

const NO_INSETS = { left: 0, top: 0, right: 0, bottom: 0 };

const WindowPane = GObject.registerClass(
	class GlassSurfacesWindowPane extends GlassSheet {
		/** @param {?Clutter.Actor} wallpaper blurred already, to look at instead of what is really behind the window */
		_init(actor, dark, insets, solid, wallpaper, frugal, ultra = false) {
			super._init(LENS_MARGIN, BLUR_RADIUS, { clip_to_allocation: true }, 0, {
				frugal: Boolean(frugal || ultra),
				ultra: Boolean(ultra),
			});

			this._actor = actor;
			this._dark = dark;
			this._insets = insets;
			// Surface of a window behind this one -> its clone.
			this._clones = new Map();
			this._solid = solid;
			this._frugal = Boolean(frugal || ultra);
			this._ultra = Boolean(ultra);
			this._motionFrugal = false;

			if (!solid && !this._ultra) {
				if (this._frugal && wallpaper) {
					this._backdrop.add_child(new Clutter.Clone({ source: wallpaper }));
				} else {
					this._backdrop.add_child(new Clutter.Clone({ source: Main.layoutManager._backgroundGroup }));
				}
			}

			this._baseCount = this._backdrop.get_n_children();
			this._lastPosX = NaN;
			this._lastPosY = NaN;
			this._lastW = NaN;
			this._lastH = NaN;
			this._lastSolidStyle = null;
			this.connect('destroy', () => this._clones.clear());
			actor.insert_child_at_index(this, 0);
		}

		/** Temporarily hides overlapping window clones while a window moves or animates under load. */
		setMotionFrugal(on) {
			if (this._solid || this._frugal || on === this._motionFrugal) {
				return;
			}

			this._motionFrugal = on;

			for (const clone of this._clones.values()) {
				clone.visible = !on;
			}
		}

		/** @param {Meta.WindowActor[]} behind windows that this one overlaps, lowest first */
		sync(frame, behind) {
			const { meta_window: window } = this._actor;
			const popup = POPUPS.includes(window.window_type);

			this._radius = window.get_maximize_flags() ? 0 : (popup ? POPUP_RADIUS : WINDOW_RADIUS) * this._scale;

			const { left, top, right, bottom } = this._insets;
			const [x, y] = [frame.x + left, frame.y + top];
			const [width, height] = [frame.width - left - right, frame.height - top - bottom];

			const posX = x - this._actor.x;
			const posY = y - this._actor.y;

			if (posX !== this._lastPosX || posY !== this._lastPosY) {
				this._lastPosX = posX;
				this._lastPosY = posY;
				this.set_position(posX, posY);
			}

			if (width !== this._lastW || height !== this._lastH) {
				this._lastW = width;
				this._lastH = height;
				this.set_size(width, height);
			}

			// The app stays see-through under High Contrast (solid) or Ultra-Light power saver (flat frosted CSS).
			if (this._solid || this._ultra) {
				this._lens.hide();
				const radiusPx = this._radius / this._scale;
				const nextStyle = this._solid
					? `background-color: ${this._dark ? '#1e1e1e' : '#ffffff'}; border-radius: ${radiusPx}px;`
					: `background-color: ${this._dark ? 'rgba(26, 28, 36, 0.86)' : 'rgba(246, 248, 252, 0.88)'}; border: 1px solid ${this._dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.08)'}; border-radius: ${radiusPx}px;`;

				if (nextStyle !== this._lastSolidStyle) {
					this._lastSolidStyle = nextStyle;
					this.style = nextStyle;
				}

				return;
			}

			this._look(x, y, width, height);

			if (this._frugal || this._motionFrugal) {
				return;
			}

			// Only the surfaces: a clone of the whole window would bring its own glass, and that the next one.
			const surfaces = new Map(behind.map(actor => [surfaceOf(actor), actor]));

			for (const [surface, clone] of this._clones) {
				if (!surfaces.has(surface)) {
					clone.destroy();
					this._clones.delete(surface);
				}
			}

			let index = this._baseCount;

			for (const [surface, actor] of surfaces) {
				if (!surface) {
					continue;
				}

				let clone = this._clones.get(surface);

				if (!clone) {
					clone = new Clutter.Clone({source: surface});
					this._clones.set(surface, clone);
					this._backdrop.add_child(clone);
				}

				if (this._backdrop.get_child_at_index(index) !== clone) {
					this._backdrop.set_child_at_index(clone, index);
				}

				const cx = actor.x + surface.x;
				const cy = actor.y + surface.y;

				if (cx !== clone._lastX || cy !== clone._lastY) {
					clone._lastX = cx;
					clone._lastY = cy;
					clone.set_position(cx, cy);
				}

				index++;
			}
		}
	}
);

function surfaceOf(actor) {
	return actor.get_children().find(child => !(child instanceof GlassSheet));
}

function contains(outer, inner) {
	return outer.x <= inner.x && outer.y <= inner.y
		&& outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;
}

/** Reads part of a window's own surface, given relative to its frame. */
async function readPixels(actor, x, y, width, height) {
	// The surface itself: painting the actor would include glass that is already there.
	const texture = actor.get_texture()?.get_texture()?.get_plane(0);

	if (!texture || width < 1 || height < 1) {
		return null;
	}

	const frame = actor.meta_window.get_frame_rect();
	const buffer = actor.meta_window.get_buffer_rect();
	const scale = texture.get_width() / buffer.width;
	const stream = Gio.MemoryOutputStream.new_resizable();

	await Shell.Screenshot.composite_to_stream(texture,
		Math.round((frame.x - buffer.x + x) * scale), Math.round((frame.y - buffer.y + y) * scale),
		Math.round(width * scale), Math.round(height * scale),
		1, null, 0, 0, 1, stream);
	stream.close(null);

	const pixbuf = await new Promise((resolve, reject) => {
		GdkPixbuf.Pixbuf.new_from_stream_async(
			Gio.MemoryInputStream.new_from_bytes(stream.steal_as_bytes()), null, (_source, result) => {
				try {
					resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(result));
				} catch (error) {
					reject(error);
				}
			});
	});

	return pixbuf.has_alpha
		? { data: pixbuf.get_pixels(), width: pixbuf.width, height: pixbuf.height, stride: pixbuf.rowstride, scale }
		: null;
}

/** Whether the glass should be dark, or null for a solid window. Judged by a strip across it. */
async function readTint(actor) {
	const { width, height } = actor.meta_window.get_frame_rect();
	const inset = Math.min(20, Math.floor(width / 4), Math.floor(height / 2));
	const strip = await readPixels(actor, inset, inset, width - inset * 2, 1);

	if (!strip) {
		return null;
	}

	let clear = 0;
	let light = 0;

	for (let i = 0; i < strip.width * 4; i += 4) {
		const [red, green, blue, alpha] = strip.data.subarray(i, i + 4);

		if (alpha > 25 && alpha < 245) {
			clear++;
			light += (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
		}
	}

	return clear > Math.min(strip.width * 0.1, 80 * strip.scale) ? light / clear < 0.5 : null;
}

/** GTK counts the room for a popover's arrow as part of it, on whichever side that is. */
async function readInsets(actor) {
	const { width, height } = actor.meta_window.get_frame_rect();
	const stripSize = Math.min(24, Math.floor(width / 2), Math.floor(height / 2));

	if (stripSize < 1) {
		return NO_INSETS;
	}

	// Only four narrow edge strips are read instead of the whole popup surface.
	const [leftImg, rightImg, topImg, bottomImg] = await Promise.all([
		readPixels(actor, 0, 0, stripSize, height),
		readPixels(actor, width - stripSize, 0, stripSize, height),
		readPixels(actor, 0, 0, width, stripSize),
		readPixels(actor, 0, height - stripSize, width, stripSize),
	]);

	// More than a shadow, for most of the line.
	const insetIn = (image, horizontal, fromEnd) => {
		if (!image) {
			return 0;
		}

		const filled = (x, y) => image.data[y * image.stride + x * 4 + 3] > 80;
		const along = horizontal ? image.width : image.height;
		const across = horizontal ? image.height : image.width;
		const limit = Math.min(Math.round(24 * image.scale), along);
		let depth = 0;

		const lineFilled = pos => {
			let count = 0;

			for (let i = 0; i < across; i++) {
				count += (horizontal ? filled(pos, i) : filled(i, pos)) ? 1 : 0;
			}

			return count > across * 0.6;
		};

		while (depth < limit && !lineFilled(fromEnd ? along - 1 - depth : depth)) {
			depth++;
		}

		return depth < limit ? Math.round(depth / image.scale) : 0;
	};

	return {
		left: insetIn(leftImg, true, false),
		right: insetIn(rightImg, true, true),
		top: insetIn(topImg, false, false),
		bottom: insetIn(bottomImg, false, true),
	};
}

export class WindowGlass {
	static current = null;

	static setActorMotionFrugal(actor, on) {
		WindowGlass.current?._setMotionFrugal(actor, on);
	}

	/**
	 * @param {boolean} solid plain backing instead of glass
	 * @param {boolean} frugal only the wallpaper behind the glass, which is blurred once for all windows
	 * @param {boolean} [ultra] zero-FBO translucent CSS backing
	 * @param {?Clutter.Actor} [sharedWallpaper] shared pre-blurred wallpaper owned by the extension
	 */
	constructor(solid, frugal, ultra = false, sharedWallpaper = null) {
		WindowGlass.current = this;
		this._solid = solid;
		this._frugal = Boolean(frugal || ultra);
		this._ultra = Boolean(ultra);
		this._ownsWallpaper = false;

		if (!solid && this._frugal && !this._ultra) {
			if (sharedWallpaper) {
				this._wallpaper = sharedWallpaper;
			} else {
				this._wallpaper = new BlurredWallpaper(BLUR_RADIUS, 1);
				this._wallpaper.hide();
				Main.uiGroup.insert_child_at_index(this._wallpaper, 0);
				this._ownsWallpaper = true;
			}
		}

		// Window actor -> its pane, or null while it has none.
		this._panes = new Map();
		this._paneCount = 0;
		this._probing = new Set();
		this._reprobe = new Set();
		this._tintCache = new Map();
		this._timeouts = new Set();
		this._actorTimers = new Map();
		this._behind = [];
		perf.onStateChange(this, () => this._queueSync());

		global.display.connectObject(
			'window-created', (_display, window) => this._watch(window.get_compositor_private()),
			'restacked', () => this._queueSync(),
			'grab-op-begin', (_display, window, op) => {
				if (MOVES.includes(op) && perf.frugalMotion()) {
					const actor = window?.get_compositor_private();

					if (actor) {
						this._dragged = actor;
						this._setMotionFrugal(actor, true);
					}
				}
			},
			'grab-op-end', () => {
				const actor = this._dragged;

				this._dragged = null;

				if (actor) {
					this._later(150, () => {
						if (this._panes?.has(actor)) {
							this._setMotionFrugal(actor, false);
						}
					});
				}
			},
			this);
		// Apps repaint in their other variant a moment later.
		St.Settings.get().connectObject('notify::color-scheme', () => {
			this._tintCache.clear();
			[...this._panes.keys()].forEach((actor, index) =>
				this._later(700 + index * 45, () => this._panes?.has(actor) && this._probe(actor)));
		}, this);
		global.get_window_actors().forEach(actor => this._watch(actor));
	}

	destroy() {
		perf.disconnectOwner(this);
		global.display.disconnectObject(this);
		St.Settings.get().disconnectObject(this);
		this._timeouts.forEach(id => GLib.source_remove(id));
		this._timeouts.clear();
		this._actorTimers.clear();
		this._probing.clear();
		this._reprobe.clear();

		if (this._laterId) {
			global.compositor.get_laters().remove(this._laterId);
			this._laterId = 0;
		}

		for (const [actor, pane] of this._panes) {
			this._unwatch(actor);
			pane?.destroy();
		}

		if (WindowGlass.current === this) {
			WindowGlass.current = null;
		}

		this._dragged = null;
		this._panes = null;
		this._paneCount = 0;
		this._behind = [];
		this._tintCache.clear();

		if (this._ownsWallpaper) {
			this._wallpaper?.destroy();
		}

		this._wallpaper = null;
		this._ownsWallpaper = false;
	}

	_setMotionFrugal(actor, on) {
		const pane = this._panes?.get(actor);

		if (!pane || this._solid || this._frugal) {
			return;
		}

		pane.setMotionFrugal(on);

		if (!on) {
			this._queueSync();
		}
	}

	_later(delay, callback, actor = null) {
		const id = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, delay, () => {
			this._timeouts.delete(id);

			if (actor) {
				const set = this._actorTimers.get(actor);

				if (set) {
					set.delete(id);

					if (set.size === 0) {
						this._actorTimers.delete(actor);
					}
				}
			}

			callback();
		});

		this._timeouts.add(id);

		if (actor) {
			let set = this._actorTimers.get(actor);

			if (!set) {
				set = new Set();
				this._actorTimers.set(actor, set);
			}

			set.add(id);
		}
	}

	_clearActorTimers(actor) {
		const set = this._actorTimers.get(actor);

		if (!set) {
			return;
		}

		for (const id of set) {
			this._timeouts.delete(id);
			GLib.source_remove(id);
		}

		this._actorTimers.delete(actor);
	}

	_watch(actor) {
		const window = actor?.meta_window;

		if (!window || this._panes.has(actor)) {
			return;
		}

		this._panes.set(actor, null);
		window.connectObject(
			'position-changed', () => this._queueSync(),
			'size-changed', () => this._queueSync(),
			'notify::minimized', () => this._queueSync(),
			this);
		actor.connectObject(
			'first-frame', () => this._probe(actor),
			'notify::visible', () => this._queueSync(),
			'destroy', () => {
				this._clearActorTimers(actor);
				this._probing.delete(actor);
				this._reprobe.delete(actor);
				this._unwatch(actor);

				if (this._panes.get(actor)) {
					this._paneCount = Math.max(0, this._paneCount - 1);
				}

				this._panes.delete(actor);
				this._queueSync();
			}, this);

		if (actor.get_texture()) {
			this._probe(actor);
		}

		// Some apps map their window first and fill it later.
		if (WINDOWS.includes(window.window_type)) {
			for (const delay of [1200, 5000]) {
				this._later(delay, () => this._panes.has(actor) && !this._panes.get(actor) && this._probe(actor), actor);
			}
		}
	}

	_unwatch(actor) {
		actor.meta_window?.disconnectObject(this);
		actor.disconnectObject(this);
	}

	async _probe(actor) {
		if (!this._panes?.has(actor)) {
			return;
		}

		if (this._probing.has(actor)) {
			this._reprobe.add(actor);
			return;
		}

		const window = actor.meta_window;

		if (![...WINDOWS, ...POPUPS].includes(window?.window_type)) {
			return;
		}

		this._probing.add(actor);

		try {
			const isPopup = POPUPS.includes(window.window_type);
			const cacheKey = isPopup && window.wm_class
				? `${window.wm_class}\0${window.get_gtk_application_id?.() ?? ''}\0${window.window_type}` : null;
			let dark = null;
			let insets = null;

			try {
				if (window._meniscusShotHud || window.get_gtk_application_id?.() === 'io.samvivan.meniscus.ShotHud') {
					dark = St.Settings.get().color_scheme === St.SystemColorScheme.PREFER_DARK;
				} else {
					dark = cacheKey && this._tintCache.has(cacheKey)
						? this._tintCache.get(cacheKey) : await readTint(actor);
				}

				if (cacheKey && dark !== null) {
					this._tintCache.set(cacheKey, dark);
				}

				if (dark !== null) {
					insets = isPopup ? await readInsets(actor) : NO_INSETS;
				}
			} catch (error) {
				console.warn(`glass-surfaces: no glass for ${window?.wm_class}: ${error.message}`);
			}

			// Closed, or the extension turned off, in the meantime.
			if (!this._panes?.has(actor)) {
				return;
			}

			const previous = this._panes.get(actor);

			if (previous) {
				previous.destroy();
				this._paneCount = Math.max(0, this._paneCount - 1);
			}

			const next = dark === null ? null
				: new WindowPane(actor, dark, insets, this._solid, this._wallpaper, this._frugal, this._ultra);

			this._panes.set(actor, next);

			if (next) {
				this._paneCount++;
			}

			this._queueSync();
		} finally {
			this._probing.delete(actor);

			if (this._reprobe.delete(actor) && this._panes?.has(actor)) {
				this._probe(actor);
			}
		}
	}

	// Once per frame at most, however many windows move.
	_queueSync() {
		this._laterId ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
			this._laterId = 0;
			this._sync();
			return GLib.SOURCE_REMOVE;
		});
	}

	_sync() {
		if (!this._paneCount) {
			return;
		}

		const actors = global.get_window_actors();
		const shown = [];

		for (let i = 0; i < actors.length; i++) {
			const actor = actors[i];

			if (actor.visible && !actor.is_destroyed() && !actor.meta_window.minimized) {
				shown.push({ actor, frame: actor.meta_window.get_frame_rect() });
			}
		}

		const behind = this._behind;

		for (let index = 0; index < shown.length; index++) {
			const entry = shown[index];
			const pane = this._panes.get(entry.actor);

			if (!pane) {
				continue;
			}

			let covered = entry.actor.meta_window.is_fullscreen();

			if (!covered) {
				for (let j = index + 1; j < shown.length; j++) {
					if (contains(shown[j].frame, entry.frame)) {
						covered = true;
						break;
					}
				}
			}

			// Behind a window that covers it the glass would cost time and never be seen.
			pane.visible = !covered;

			if (pane.visible) {
				behind.length = 0;

				for (let j = 0; j < index; j++) {
					if (shown[j].frame.overlap(entry.frame)) {
						behind.push(shown[j].actor);
					}
				}

				pane.sync(entry.frame, behind);
			}
		}

		behind.length = 0;
	}
}
