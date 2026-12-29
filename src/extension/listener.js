// Hears what the computer plays, never the microphone. Nothing is kept.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { Bands } from './bands.js';

Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async');

// pw-record writes this much at once, some 23 times a second at 48 kHz.
const CHUNK = 4096;
const COMMAND = ['pw-record', '--raw', '--rate', '48000', '--channels', '1', '--format', 's16', '--latency', '20ms',
	// The output instead of an input, whichever is the default.
	'-P', '{ stream.capture.sink = true, node.name = glass-surfaces }', '-'];

export class Listener {
	/** @param {(levels: number[]) => void} onLevels */
	constructor(onLevels) {
		this._onLevels = onLevels;
		this._cancellable = new Gio.Cancellable();
		this._process = Gio.Subprocess.new(COMMAND, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
		this._stream = this._process.get_stdout_pipe();
		this._listen(this._stream).catch(error => {
			if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
				console.warn(`glass-surfaces: listening failed: ${error.message}`);
			}
		});
	}

	stop() {
		this._cancellable.cancel();

		try {
			this._stream?.close(null);
		} catch {
			// Stream already closed.
		}

		this._stream = null;
		this._process.force_exit();
	}

	async _listen(stream) {
		const bands = new Bands();

		for (;;) {
			const bytes = await stream.read_bytes_async(CHUNK, GLib.PRIORITY_DEFAULT, this._cancellable);

			if (this._cancellable.is_cancelled()) {
				return;
			}

			if (!bytes.get_size()) {
				this._onLevels(bands.read([]).map(() => 0));
				return;
			}

			const raw = bytes.toArray();
			const samples = (raw.byteOffset & 1) === 0
				? new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength >> 1)
				: new Int16Array(raw.slice().buffer, 0, raw.byteLength >> 1);

			this._onLevels(bands.read(samples));
		}
	}
}
