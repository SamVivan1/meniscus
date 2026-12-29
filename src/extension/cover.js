// The picture of an album, with round corners.
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

const SIZE = 200;

Gio._promisify(Gio.File.prototype, 'read_async');

function stream(url, cancellable) {
	const [, data] = /^data:[^,]*;base64,(.*)$/s.exec(url) ?? [];

	return data ? Gio.MemoryInputStream.new_from_bytes(GLib.base64_decode(data))
		: Gio.File.new_for_uri(url).read_async(GLib.PRIORITY_DEFAULT, cancellable);
}

/** The middle of the picture, as a small square. Decoding a large one would hold up the Shell, so a thread does that. */
async function square(url, cancellable) {
	const input = await stream(url, cancellable);
	const picture = await new Promise((resolve, reject) => {
		GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(input, SIZE * 2, SIZE * 2, true, cancellable, (_source, result) => {
			try {
				resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(result));
			} catch (error) {
				reject(error);
			}
		});
	});
	const { width, height } = picture;
	const side = Math.min(width, height);

	return picture.new_subpixbuf(Math.floor((width - side) / 2), Math.floor((height - side) / 2), side, side)
		.scale_simple(SIZE, SIZE, GdkPixbuf.InterpType.BILINEAR);
}

/**
 * @param {string} url
 * @param {Gio.Cancellable} cancellable
 * @returns {Promise<{surface: Cairo.ImageSurface, color: number[]} | null>} the picture and its average color
 */
export async function loadCover(url, cancellable) {
	if (!url) {
		return null;
	}

	// Cairo reads pictures from files only. This one stays in memory, and is gone right away.
	const [file, output] = temporary();

	try {
		const picture = await square(url, cancellable);
		const color = [...picture.scale_simple(1, 1, GdkPixbuf.InterpType.BILINEAR).get_pixels()].slice(0, 3);

		await new Promise((resolve, reject) => {
			picture.save_to_streamv_async(output, 'png', ['compression'], ['1'], cancellable, (_source, result) => {
				try {
					resolve(GdkPixbuf.Pixbuf.save_to_stream_finish(result));
				} catch (error) {
					reject(error);
				}
			});
		});
		output.close(null);

		return { surface: Cairo.ImageSurface.createFromPNG(file.get_path()), color };
	} catch (error) {
		if (!cancellable.is_cancelled()) {
			console.debug(`glass-surfaces: no cover: ${error.message}`);
		}

		return null;
	} finally {
		try {
			file.delete(null);
		} catch {
			// Already gone.
		}
	}
}

function temporary() {
	const file = Gio.File.new_for_path(`${GLib.get_user_runtime_dir()}/glass-surfaces-${GLib.uuid_string_random()}.png`);

	return [file, file.create(Gio.FileCreateFlags.PRIVATE, null)];
}

/** Shows a note until it gets a picture. */
export const Cover = GObject.registerClass(
	class GlassSurfacesCover extends St.Bin {
		_init(style) {
			super._init({ style_class: `glass-cover ${style}`, y_align: Clutter.ActorAlign.CENTER });
			this._note = new St.Icon({ icon_name: 'audio-x-generic-symbolic' });
			this._picture = new St.DrawingArea({ x_expand: true, y_expand: true });
			this._picture.connect('repaint', () => this._paint());
			this.child = this._note;
			this.connect('destroy', () => {
				this._surface = null;
				this._note.get_parent() ? this._picture.destroy() : this._note.destroy();
			});
		}

		/** @param {Cairo.ImageSurface | null} surface */
		setPicture(surface) {
			this._surface = surface;
			this.child = surface ? this._picture : this._note;
			this._picture.queue_repaint();
		}

		_paint() {
			const context = this._picture.get_context();
			const [width, height] = this._picture.get_surface_size();
			const radius = this.get_theme_node().get_border_radius(St.Corner.TOPLEFT);

			if (this._surface && width && height) {
				context.arc(width - radius, radius, radius, -Math.PI / 2, 0);
				context.arc(width - radius, height - radius, radius, 0, Math.PI / 2);
				context.arc(radius, height - radius, radius, Math.PI / 2, Math.PI);
				context.arc(radius, radius, radius, Math.PI, 1.5 * Math.PI);
				context.closePath();
				context.clip();
				context.scale(width / SIZE, height / SIZE);
				context.setSourceSurface(this._surface, 0, 0);
				context.paint();
			}

			context.$dispose();
		}
	}
);
