// The parts of the top bar that people pick. What is off is never even created.
import { KeepAwake } from './awake.js';
import { Island } from './island.js';
import { Logo } from './logo.js';
import { Media } from './media.js';
import { Tray } from './tray.js';
import { Vitals } from './vitals.js';

const MODULES = {
	// From left to right.
	'show-logo': Logo,
	'show-media': Media,
	'show-island': Island,
	'show-tray': Tray,
	'show-awake': KeepAwake,
	'show-vitals': Vitals,
};

export class Modules {
	/**
	 * @param {Gio.Settings} settings
	 * @param {string} path of the extension
	 * @param {boolean} locked
	 */
	constructor(settings, path, locked) {
		this._running = [];

		for (const [key, Module] of Object.entries(MODULES)) {
			if (settings.get_boolean(key) && (!locked || Module.onLock)) {
				// One that fails must not take the others along, nor the glass.
				this._guard(key, () => this._running.push([key, new Module(settings, path, locked)]));
			}
		}
	}

	/** Whether any of them is in the top bar itself. */
	get inBar() {
		return this._running.some(([key]) => key !== 'show-awake' && key !== 'show-island');
	}

	destroy() {
		this._running.forEach(([key, module]) => this._guard(key, () => module.destroy()));
		this._running = [];
	}

	_guard(key, act) {
		try {
			act();
		} catch (error) {
			console.error(`glass-surfaces: ${key} failed: ${error.message}\n${error.stack}`);
		}
	}
}
