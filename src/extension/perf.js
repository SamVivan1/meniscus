// GNOME Shell singleton wrapping Budget with idle cooldown, foreground tracking, and state listeners.
import GLib from 'gi://GLib';

import { Budget } from './budget.js';

const nowMs = () => GLib.get_monotonic_time() / 1000;

class PerfGovernor {
	constructor() {
		this._budget = new Budget();
		this._listeners = new Map();
		this._foreground = 0;
		this._lastSampleMs = 0;
	}

	get state() {
		return this._budget.state;
	}

	get enabled() {
		return this._budget.enabled;
	}

	set enabled(value) {
		const before = this._budget.state;

		this._budget.enabled = value;
		this._notifyIfChanged(before);
	}

	get powerMode() {
		return this._budget.powerMode;
	}

	set powerMode(mode) {
		const beforeState = this._budget.state;
		const beforeMode = this._budget.powerMode;

		this._budget.powerMode = mode;

		if (this._budget.state !== beforeState || this._budget.powerMode !== beforeMode) {
			this._notify();
		}
	}

	get foregroundBusy() {
		return this._foreground > 0;
	}

	beginForeground() {
		this._foreground++;
	}

	endForeground() {
		this._foreground = Math.max(0, this._foreground - 1);
	}

	sample(seconds) {
		const before = this._budget.state;
		const now = nowMs();

		if (this._lastSampleMs > 0) {
			this._budget.coolDown(now - this._lastSampleMs);
		}

		this._lastSampleMs = now;
		this._budget.sample(seconds);
		this._notifyIfChanged(before);
	}

	stiffness(base) {
		return this._budget.stiffness(base);
	}

	damping(base) {
		return this._budget.damping(base);
	}

	restScale() {
		return this._budget.restScale();
	}

	quality() {
		return this._budget.quality();
	}

	allowRipples() {
		return this._budget.allowRipples();
	}

	allowWaterfall() {
		return this._budget.allowWaterfall();
	}

	frugalMotion() {
		return this._budget.frugalMotion();
	}

	frugalGlass() {
		return this._budget.frugalGlass();
	}

	ultraLight() {
		return this._budget.ultraLight();
	}

	allowHoverSwell() {
		return this._budget.allowHoverSwell();
	}

	allowDragJelly() {
		return this._budget.allowDragJelly();
	}

	fastMinimize() {
		return this._budget.fastMinimize();
	}

	onStateChange(owner, callback) {
		this._listeners.set(owner, callback);
	}

	disconnectOwner(owner) {
		this._listeners.delete(owner);
	}

	reset() {
		const before = this._budget.state;

		this._budget.reset();
		this._foreground = 0;
		this._lastSampleMs = 0;
		this._notifyIfChanged(before);
	}

	_notifyIfChanged(before) {
		if (this._budget.state !== before) {
			this._notify();
		}
	}

	_notify() {
		for (const callback of this._listeners.values()) {
			callback(this._budget.state);
		}
	}
}

export const perf = new PerfGovernor();
