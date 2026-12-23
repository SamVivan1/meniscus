// Windows pop up on a spring from slightly smaller, and fall away when they close.
import Meta from 'gi://Meta';
import St from 'gi://St';

import { ExtensionState } from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { Flight } from './flight.js';
import { Jelly, atEdges, motion, motionAllowed } from './motion.js';

const RISE = 24;
const BURN = 'burn-my-windows@schneegans.github.com';

const WINDOW = { from: 0.92, to: 0.95, stiffness: 320, damping: 0.6, leaving: 1600, rise: RISE };
const DIALOG = { from: 0.96, to: 0.97, stiffness: 520, damping: 0.7, leaving: 3000, rise: 0 };

const styleOf = actor => actor.meta_window.window_type === Meta.WindowType.NORMAL ? WINDOW : DIALOG;

export class WindowPop {
	/** @param {[number, number]} from which way the dock is, or 0, 0 without one */
	constructor(from) {
		this._from = from;
		// The Shell connected first, so its own animation is there already.
		global.window_manager.connectObject(
			'map', (_wm, actor) => this._open(actor),
			'destroy', (_wm, actor) => this._close(actor),
			this);
	}

	destroy() {
		global.window_manager.disconnectObject(this);
		this._gone = true;
	}

	/** Without an animation of the Shell, or with one of another extension, there is nothing to replace. */
	_replaces(list, actor) {
		return !this._gone && motionAllowed() && list?.has(actor)
			&& Main.extensionManager.lookup(BURN)?.state !== ExtensionState.ACTIVE;
	}

	/** Stops what the Shell does with the actor, and leaves it to us to tell when that is done. */
	_take(list, actor) {
		list.delete(actor);
		actor.remove_all_transitions();
		Jelly.of(actor)?.stop();
		list.add(actor);
	}

	async _open(actor) {
		const { _mapping: mapping } = Main.wm;

		if (!this._replaces(mapping, actor)) {
			return;
		}

		// The Shell waits here too, and starts its own animation right before this goes on.
		await Main.wm._waitForOverviewToHide();

		if (!this._replaces(mapping, actor)) {
			return;
		}

		this._take(mapping, actor);

		const { from, stiffness, damping, rise } = styleOf(actor);
		const { meta_window: window } = actor;
		const { width, height } = window.get_frame_rect();
		const strength = Math.min(motion.strength, 1);
		const distance = strength * rise * St.ThemeContext.get_for_stage(global.stage).scale_factor;
		const less = strength * (1 - from);
		const flight = new Flight(actor);

		flight.width.value = -less * width;
		flight.height.value = -less * height;
		flight.x.value = less * width / 2 + this._from[0] * distance;
		flight.y.value = less * height / 2 + this._from[1] * distance;
		flight.alpha.value = 0;
		actor.opacity = 0;
		flight.fly(stiffness, atEdges(window) ? 1 : damping,
			() => Main.wm._mapWindowDone(global.window_manager, actor));
	}

	_close(actor) {
		const { _destroying: destroying } = Main.wm;

		if (!this._replaces(destroying, actor)) {
			return;
		}

		const { to, leaving } = styleOf(actor);
		const { meta_window: window } = actor;
		const frame = window.get_frame_rect();
		const less = (1 - to) * Math.min(motion.strength, 1);

		this._take(destroying, actor);

		// One that is still opening turns around from where it is.
		const flight = Flight.of(actor) ?? new Flight(actor);

		flight.hold(frame, window.get_buffer_rect());
		flight.width.target = -less * frame.width;
		flight.height.target = -less * frame.height;
		flight.x.target = less * frame.width / 2;
		flight.y.target = less * frame.height / 2;
		flight.alpha.target = 0;
		flight.alpha.tune(leaving, 1);
		flight.fly(leaving, 1, () => Main.wm._destroyWindowDone(global.window_manager, actor));
	}
}
