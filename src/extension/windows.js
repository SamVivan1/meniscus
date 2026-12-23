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

// Text sits right on this glass, so what is behind it has to be calmer than behind a menu.
const BLUR_RADIUS = 24;

// $wm_radius and $mn_radius of the GTK themes.
const WINDOW_RADIUS = 24;
const POPUP_RADIUS = 16;

const POPUPS = [Meta.WindowType.DROPDOWN_MENU, Meta.WindowType.POPUP_MENU, Meta.WindowType.COMBO];
const WINDOWS = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY];

const NO_INSETS = { left: 0, top: 0, right: 0, bottom: 0 };

const WindowPane = GObject.registerClass(
	class GlassSurfacesWindowPane extends GlassSheet {
		/** @param {?Clutter.Actor} wallpaper blurred already, to look at instead of what is really behind the window */
		_init(actor, dark, insets, solid, wallpaper) {
			super._init(LENS_MARGIN, BLUR_RADIUS);

			this._actor = actor;
			this._dark = dark;
			this._insets = insets;
			// Surface of a window behind this one -> its clone.
			this._clones = new Map();
			this._solid = solid;
			this._wallpaper = wallpaper;

			if (wallpaper) {
				this._frost.clear_effects();
			}

			this._backdrop.add_child(new Clutter.Clone({ source: wallpaper ?? Main.layoutManager._backgroundGroup }));
			actor.insert_child_at_index(this, 0);
		}

		/** @param {Meta.WindowActor[]} behind windows that this one overlaps, lowest first */
		sync(frame, behind) {
			const { meta_window: window } = this._actor;
			const popup = POPUPS.includes(window.window_type);

			this._radius = window.get_maximize_flags() ? 0 : (popup ? POPUP_RADIUS : WINDOW_RADIUS) * this._scale;

			const { left, top, right, bottom } = this._insets;
			const [x, y] = [frame.x + left, frame.y + top];
			const [width, height] = [frame.width - left - right, frame.height - top - bottom];

			this.set_position(x - this._actor.x, y - this._actor.y);
			this.set_size(width, height);

			// The app stays see-through under High Contrast, so it gets a plain backing instead.
			if (this._solid) {
				this._lens.hide();
				this.style = `background-color: ${this._dark ? '#1e1e1e' : '#ffffff'}; border-radius: ${this._radius / this._scale}px;`;
				return;
			}

			this._look(x, y, width, height);

			if (this._wallpaper) {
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

			let index = 1;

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

				clone.set_position(actor.x + surface.x, actor.y + surface.y);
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

	const pixbuf = GdkPixbuf.Pixbuf.new_from_stream(
		Gio.MemoryInputStream.new_from_bytes(stream.steal_as_bytes()), null);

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

	return clear > strip.width * 0.1 ? light / clear < 0.5 : null;
}

/** GTK counts the room for a popover's arrow as part of it, on whichever side that is. */
async function readInsets(actor) {
	const { width, height } = actor.meta_window.get_frame_rect();
	const image = await readPixels(actor, 0, 0, width, height);

	if (!image) {
		return NO_INSETS;
	}

	// More than a shadow, for most of the line.
	const filled = (x, y) => image.data[y * image.stride + x * 4 + 3] > 80;
	const lineFilled = (length, at) => {
		let count = 0;

		for (let i = 0; i < length; i++) {
			count += at(i) ? 1 : 0;
		}

		return count > length * 0.6;
	};
	const row = y => lineFilled(image.width, x => filled(x, y));
	const column = x => lineFilled(image.height, y => filled(x, y));
	const inset = isFilled => {
		const limit = Math.round(24 * image.scale);
		let depth = 0;

		while (depth < limit && !isFilled(depth)) {
			depth++;
		}

		return depth < limit ? Math.round(depth / image.scale) : 0;
	};

	return {
		left: inset(column), right: inset(depth => column(image.width - 1 - depth)),
		top: inset(row), bottom: inset(depth => row(image.height - 1 - depth)),
	};
}

export class WindowGlass {
	/**
	 * @param {boolean} solid plain backing instead of glass
	 * @param {boolean} frugal only the wallpaper behind the glass, which is blurred once for all windows
	 */
	constructor(solid, frugal) {
		this._solid = solid;

		if (frugal && !solid) {
			this._wallpaper = new BlurredWallpaper(BLUR_RADIUS, 1);
			this._wallpaper.hide();
			Main.uiGroup.insert_child_at_index(this._wallpaper, 0);
		}

		// Window actor -> its pane, or null while it has none.
		this._panes = new Map();
		this._timeouts = new Set();

		global.display.connectObject(
			'window-created', (_display, window) => this._watch(window.get_compositor_private()),
			'restacked', () => this._queueSync(),
			this);
		// Apps repaint in their other variant a moment later.
		St.Settings.get().connectObject('notify::color-scheme', () =>
			this._later(700, () => this._panes.keys().forEach(actor => this._probe(actor))), this);
		global.get_window_actors().forEach(actor => this._watch(actor));
	}

	destroy() {
		global.display.disconnectObject(this);
		St.Settings.get().disconnectObject(this);
		this._timeouts.forEach(id => GLib.source_remove(id));
		this._timeouts.clear();

		if (this._laterId) {
			global.compositor.get_laters().remove(this._laterId);
			this._laterId = 0;
		}

		for (const [actor, pane] of this._panes) {
			this._unwatch(actor);
			pane?.destroy();
		}

		this._panes = null;
		this._wallpaper?.destroy();
		this._wallpaper = null;
	}

	_later(delay, callback) {
		const id = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, delay, () => {
			this._timeouts.delete(id);
			callback();
		});

		this._timeouts.add(id);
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
				this._unwatch(actor);
				this._panes.delete(actor);
				this._queueSync();
			}, this);
		this._probe(actor);

		// Some apps map their window first and fill it later.
		if (WINDOWS.includes(window.window_type)) {
			for (const delay of [1200, 5000]) {
				this._later(delay, () => this._panes.has(actor) && !this._panes.get(actor) && this._probe(actor));
			}
		}
	}

	_unwatch(actor) {
		actor.meta_window?.disconnectObject(this);
		actor.disconnectObject(this);
	}

	async _probe(actor) {
		if (![...WINDOWS, ...POPUPS].includes(actor.meta_window?.window_type)) {
			return;
		}

		let dark = null;
		let insets = null;

		try {
			dark = await readTint(actor);

			if (dark !== null) {
				insets = POPUPS.includes(actor.meta_window.window_type)
					? await readInsets(actor) : NO_INSETS;
			}
		} catch (error) {
			console.warn(`glass-surfaces: no glass for ${actor.meta_window?.wm_class}: ${error.message}`);
		}

		// Closed, or the extension turned off, in the meantime.
		if (!this._panes?.has(actor)) {
			return;
		}

		this._panes.get(actor)?.destroy();
		this._panes.set(actor, dark === null ? null : new WindowPane(actor, dark, insets, this._solid, this._wallpaper));
		this._queueSync();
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
		const shown = global.get_window_actors()
			.filter(actor => actor.visible && !actor.is_destroyed() && !actor.meta_window.minimized)
			.map(actor => ({ actor, frame: actor.meta_window.get_frame_rect() }));

		shown.forEach(({ actor, frame }, index) => {
			const pane = this._panes.get(actor);

			if (!pane) {
				return;
			}

			// Behind a window that covers it the glass would cost time and never be seen.
			pane.visible = !actor.meta_window.is_fullscreen()
				&& !shown.slice(index + 1).some(({ frame: above }) => contains(above, frame));

			if (pane.visible) {
				pane.sync(frame, shown.slice(0, index)
					.filter(({ frame: below }) => below.overlap(frame)).map(({ actor: below }) => below));
			}
		});
	}
}
