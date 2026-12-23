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
		this._listen(this._process.get_stdout_pipe()).catch(error => {
			if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
				console.warn(`glass-surfaces: listening failed: ${error.message}`);
			}
		});
	}

	stop() {
		this._cancellable.cancel();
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

			this._onLevels(bands.read(new Int16Array(bytes.toArray().slice().buffer, 0, bytes.get_size() >> 1)));
		}
	}
}
