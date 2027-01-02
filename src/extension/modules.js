// The parts of the top bar and desktop that people pick. What is off is never even imported or created.
const MODULE_LOADERS = {
	// From left to right.
	'show-logo': () => import('./logo.js').then(m => m.Logo),
	'show-media': () => import('./media.js').then(m => m.Media),
	'show-island': () => import('./island.js').then(m => m.Island),
	'show-bartender': () => import('./bartender.js').then(m => m.Bartender),
	'show-tray': () => import('./tray.js').then(m => m.Tray),
	'show-awake': () => import('./awake.js').then(m => m.KeepAwake),
	'show-mixer': () => import('./mixer.js').then(m => m.AppMixer),
	'show-focus': () => import('./focus.js').then(m => m.FocusMode),
	'show-link': () => import('./link.js').then(m => m.MeniscusLink),
	'show-vitals': () => import('./vitals.js').then(m => m.Vitals),
	'show-spotlight': () => import('./spotlight.js').then(m => m.Spotlight),
	'show-screenshot': () => import('./screenshot.js').then(m => m.ScreenshotTools),
	'show-tiling': () => import('./tiling.js').then(m => m.TilingAssistant),
	'panel-gestures': () => import('./gestures.js').then(m => m.PanelGestures),
};

const MODULE_ORDER = Object.keys(MODULE_LOADERS);
const LOADED_CLASSES = new Map();

// Modules that expose static onLock = true (verified across src/extension/*.js).
const LOCK_ENABLED_KEYS = new Set(['show-logo', 'show-media', 'show-link', 'show-island']);

const NOT_IN_BAR = new Set([
	'show-awake', 'show-island', 'show-mixer', 'show-focus', 'show-link',
	'show-spotlight', 'show-screenshot', 'show-tiling', 'panel-gestures',
]);

// Modules whose toggle does not affect top-bar layout/pills or activities visibility and can reconcile in place.
export const INDEPENDENT_MODULE_KEYS = new Set(
	[...NOT_IN_BAR].filter(key => key !== 'show-island')
);

export class Modules {
	/**
	 * @param {Gio.Settings} settings
	 * @param {string} path of the extension
	 * @param {boolean} locked
	 * @param {?object} hooks optional callbacks for cross-module runtime controls
	 */
	constructor(settings, path, locked, hooks = null) {
		this._settings = settings;
		this._path = path;
		this._locked = Boolean(locked);
		this._hooks = hooks;
		this._running = [];
		this._destroyed = false;
		this._generation = 0;
		this._loadQueue = Promise.resolve();

		const activeKeys = MODULE_ORDER.filter(key => this._shouldRun(key));

		if (activeKeys.every(key => LOADED_CLASSES.has(key))) {
			for (const key of activeKeys) {
				this._startLoaded(key, LOADED_CLASSES.get(key));
			}
		} else {
			const gen = this._generation;

			this._loadQueue = this._loadActive(activeKeys, gen);
		}
	}

	_shouldRun(key) {
		return Boolean(
			MODULE_LOADERS[key]
			&& this._settings.get_boolean(key)
			&& (!this._locked || LOCK_ENABLED_KEYS.has(key))
		);
	}

	async _loadClass(key) {
		if (LOADED_CLASSES.has(key)) {
			return LOADED_CLASSES.get(key);
		}

		const loader = MODULE_LOADERS[key];

		if (!loader) {
			return null;
		}

		const Module = await loader();

		LOADED_CLASSES.set(key, Module);
		return Module;
	}

	async _loadActive(keys, gen) {
		for (const key of keys) {
			if (this._destroyed || gen !== this._generation) {
				return;
			}

			if (!this._shouldRun(key) || this.get(key)) {
				continue;
			}

			try {
				const Module = await this._loadClass(key);

				if (this._destroyed || gen !== this._generation || !this._shouldRun(key) || this.get(key)) {
					continue;
				}

				this._startLoaded(key, Module);
			} catch (error) {
				console.error(`glass-surfaces: ${key} failed: ${error.message}\n${error.stack}`);
			}
		}
	}

	_startLoaded(key, Module) {
		if (!Module || this._destroyed || this.get(key)) {
			return;
		}

		if (this._locked && !Module.onLock) {
			return;
		}

		// One that fails must not take the others along, nor the glass.
		this._guard(key, () => {
			const instance = new Module(this._settings, this._path, this._locked, this._hooks);
			const entry = [key, instance];
			const targetOrder = MODULE_ORDER.indexOf(key);
			const insertAt = this._running.findIndex(([existingKey]) => MODULE_ORDER.indexOf(existingKey) > targetOrder);

			if (insertAt === -1) {
				this._running.push(entry);
			} else {
				this._running.splice(insertAt, 0, entry);
			}
		});
	}

	_stopKey(key) {
		const index = this._running.findIndex(([name]) => name === key);

		if (index === -1) {
			return false;
		}

		const [, module] = this._running.splice(index, 1)[0];

		this._guard(key, () => module.destroy());
		return true;
	}

	/** Starts or stops a single module according to its current GSettings key. */
	reconcile(key) {
		if (this._destroyed || !MODULE_LOADERS[key]) {
			return false;
		}

		const shouldRun = this._shouldRun(key);
		const isRunning = Boolean(this.get(key));

		if (!shouldRun) {
			return this._stopKey(key);
		}

		if (isRunning) {
			return true;
		}

		if (LOADED_CLASSES.has(key)) {
			this._startLoaded(key, LOADED_CLASSES.get(key));
			return true;
		}

		const gen = this._generation;

		this._loadQueue = this._loadQueue.then(() => this._loadActive([key], gen));
		return true;
	}

	/** Stops and restarts a single module if it should be active. */
	reload(key) {
		if (this._destroyed || !MODULE_LOADERS[key]) {
			return false;
		}

		this._stopKey(key);
		return this.reconcile(key);
	}

	get(key) {
		return this._running.find(([name]) => name === key)?.[1] ?? null;
	}

	/** Whether any of them is in the top bar itself. */
	get inBar() {
		if (this._locked) {
			return this._running.some(([key]) => !NOT_IN_BAR.has(key));
		}

		return MODULE_ORDER.some(key => !NOT_IN_BAR.has(key) && this._settings.get_boolean(key));
	}

	destroy() {
		this._destroyed = true;
		this._generation++;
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
