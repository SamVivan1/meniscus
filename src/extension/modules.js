// The parts of the top bar that people pick. What is off is never even created.
import { KeepAwake } from './awake.js';
import { Bartender } from './bartender.js';
import { FocusMode } from './focus.js';
import { PanelGestures } from './gestures.js';
import { Island } from './island.js';
import { MeniscusLink } from './link.js';
import { Logo } from './logo.js';
import { Media } from './media.js';
import { AppMixer } from './mixer.js';
import { ScreenshotTools } from './screenshot.js';
import { Spotlight } from './spotlight.js';
import { TilingAssistant } from './tiling.js';
import { Tray } from './tray.js';
import { Vitals } from './vitals.js';

const MODULES = {
	// From left to right.
	'show-logo': Logo,
	'show-media': Media,
	'show-island': Island,
	'show-bartender': Bartender,
	'show-tray': Tray,
	'show-awake': KeepAwake,
	'show-mixer': AppMixer,
	'show-focus': FocusMode,
	'show-link': MeniscusLink,
	'show-vitals': Vitals,
	'show-spotlight': Spotlight,
	'show-screenshot': ScreenshotTools,
	'show-tiling': TilingAssistant,
	'panel-gestures': PanelGestures,
};

const NOT_IN_BAR = new Set([
	'show-awake', 'show-island', 'show-mixer', 'show-focus', 'show-link',
	'show-spotlight', 'show-screenshot', 'show-tiling', 'panel-gestures',
]);

export class Modules {
	/**
	 * @param {Gio.Settings} settings
	 * @param {string} path of the extension
	 * @param {boolean} locked
	 * @param {?object} hooks optional callbacks for cross-module runtime controls
	 */
	constructor(settings, path, locked, hooks = null) {
		this._running = [];

		for (const [key, Module] of Object.entries(MODULES)) {
			if (settings.get_boolean(key) && (!locked || Module.onLock)) {
				// One that fails must not take the others along, nor the glass.
				this._guard(key, () => this._running.push([key, new Module(settings, path, locked, hooks)]));
			}
		}
	}

	get(key) {
		return this._running.find(([name]) => name === key)?.[1] ?? null;
	}

	/** Whether any of them is in the top bar itself. */
	get inBar() {
		return this._running.some(([key]) => !NOT_IN_BAR.has(key));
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
