// Magic lamp: a minimized window is poured into its icon in the dock, and comes out of it again.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { Flight } from './flight.js';
import { Jelly, motionAllowed } from './motion.js';
import { perf } from './perf.js';
import { WindowGlass } from './windows.js';

const DURATION = 400;
const COLUMNS = 6;
const ROWS = 32;
// It bends towards the icon first, and slides down the funnel after that.
const BENT = 0.35;
const SLIDES = 0.22;

const mix = (from, to, part) => from + (to - from) * part;
// Smooth at both ends, for the part of `value` between `from` and `to`.
const ease = (value, from, to) => {
	const part = Math.clamp((value - from) / (to - from), 0, 1);

	return part ** 3 * (part * (6 * part - 15) + 10);
};

const LampEffect = GObject.registerClass(
	class GlassSurfacesLampEffect extends Clutter.DeformEffect {
		/**
		 * @param {{x: number, y: number, width: number, height: number}} icon on the stage
		 * @param {boolean} sideways whether the icon is at the left or right of the screen
		 */
		_init(icon, sideways) {
			super._init({ x_tiles: sideways ? ROWS : COLUMNS, y_tiles: sideways ? COLUMNS : ROWS });
			this._icon = icon;
			this._sideways = sideways;
			// 0 for the whole window, 1 for all of it in the icon.
			this.progress = 0;
		}

		vfunc_deform_vertex(width, height, vertex) {
			// Written for an icon above or below; sideways, both swap their axes.
			const turn = box => this._sideways
				? { x: box.y, y: box.x, width: box.height, height: box.width } : box;
			const { x, y, width: windowWidth, height: windowHeight } = turn(this.actor);
			const icon = turn(this._icon);
			const [tx, ty] = this._sideways ? [vertex.ty, vertex.tx] : [vertex.tx, vertex.ty];
			const mouth = icon.y + icon.height / 2;
			// The edge next to the icon goes first, whichever that is.
			const down = mouth > y + windowHeight / 2;
			const far = down ? y : y + windowHeight;
			const near = down ? y + windowHeight : y;
			const bend = ease(this.progress, 0, BENT);
			const stretched = mix(far, mix(near, mouth, bend), down ? ty : 1 - ty);
			const row = mix(stretched, mouth, ease(this.progress, SLIDES, 1));
			const narrow = bend * ease((row - far) / (mouth - far), 0, 1);

			const column = (mix(x + tx * windowWidth, icon.x + tx * icon.width, narrow) - x) / windowWidth;
			const line = (row - y) / windowHeight;

			vertex.x = (this._sideways ? line : column) * width;
			vertex.y = (this._sideways ? column : line) * height;
		}

		// This kind of effect tests against a depth buffer that GNOME 51 leaves unset, and would draw nothing.
		vfunc_paint_target(node, context) {
			context.get_framebuffer().clear4f(Cogl.BufferBit.DEPTH, 0, 0, 0, 0);
			super.vfunc_paint_target(node, context);
		}

		// It leaves the window, so everything gets painted.
		vfunc_modify_paint_volume() {
			return false;
		}
	}
);

export class MagicLamp {
	constructor() {
		// Window actor -> how to finish its animation.
		this._running = new Map();
		// The Shell connected first, so its own animation is there already.
		global.window_manager.connectObject(
			'minimize', (_wm, actor) => this._pour(actor, true),
			'unminimize', (_wm, actor) => this._pour(actor, false),
			'kill-window-effects', (_wm, actor) => {
				this._left = null;
				this._running.get(actor)?.();
			},
			this);
	}

	destroy() {
		global.window_manager.disconnectObject(this);
		[...this._running.values()].forEach(finish => finish());
	}

	_pour(actor, minimize) {
		const own = minimize ? Main.wm._minimizing : Main.wm._unminimizing;

		// Without an animation of the Shell, or with one of another extension, there is nothing to replace.
		if (!motionAllowed() || !own?.delete(actor)) {
			return;
		}

		// The Shell took it off its list above, so this does not end the minimizing itself.
		actor.remove_all_transitions();
		Jelly.of(actor)?.stop();
		own.add(actor);

		const { x, y } = actor.meta_window.get_buffer_rect();

		actor.set_position(x, y);
		actor.set_scale(1, 1);
		actor.opacity = 255;
		// One that was still growing or opening goes on with that inside the lamp, which does the fading.
		const flight = Flight.of(actor);

		flight?.alpha.settle();
		flight?.draw();

		const icon = this._iconOf(actor.meta_window);
		const to = minimize ? 1 : 0;
		// Turned around halfway, it goes back from there.
		const from = this._left ?? 1 - to;
		const simple = perf.state === 'heavy';
		const effect = simple ? null : new LampEffect(icon, this._isSideways(actor.meta_window, icon));
		const duration = Math.max((simple ? 220 : DURATION) * Math.abs(to - from), 1);
		const timeline = new Clutter.Timeline({ actor, duration });
		const draw = () => {
			const progress = mix(from, to, timeline.get_progress());

			this._progress = progress;

			if (effect) {
				effect.progress = progress;
				// What is left behind the icon in the end.
				actor.opacity = 255 * (1 - ease(progress, 0.85, 1));
				effect.invalidate();
				global.stage.queue_redraw();
			} else {
				const scale = mix(1, 0.25, ease(progress, 0, 1));

				actor.set_pivot_point(0.5, 0.5);
				actor.set_scale(scale, scale);
				actor.opacity = 255 * (1 - ease(progress, 0, 1));
			}
		};
		const finish = () => {
			if (!this._running.delete(actor)) {
				return;
			}

			this._left = effect ? effect.progress : this._progress;
			timeline.stop();
			actor.disconnectObject(key);
			WindowGlass.setActorMotionFrugal(actor, false);
			perf.endForeground();

			if (minimize) {
				Main.wm._minimizeWindowDone(global.window_manager, actor);

				if (effect) {
					actor.remove_effect(effect);
				} else {
					actor.set_scale(1, 1);
					actor.opacity = 255;
				}
			} else {
				if (effect) {
					actor.remove_effect(effect);
				} else {
					actor.set_scale(1, 1);
					actor.opacity = 255;
				}

				Main.wm._unminimizeWindowDone(global.window_manager, actor);
			}
		};
		const key = effect ?? timeline;

		this._running.set(actor, finish);
		timeline.connect('new-frame', draw);
		timeline.connect('completed', finish);
		actor.connectObject('destroy', () => {
			if (this._running.delete(actor)) {
				timeline.stop();
				WindowGlass.setActorMotionFrugal(actor, false);
				perf.endForeground();
			}
		}, key);
		WindowGlass.setActorMotionFrugal(actor, true);
		perf.beginForeground();

		if (effect) {
			actor.add_effect(effect);
		}

		draw();
		timeline.start();
	}

	_isSideways(window, { x, y, width, height }) {
		const monitor = this._monitorOf(window);
		const [left, top] = [x + width / 2 - monitor.x, y + height / 2 - monitor.y];

		return Math.min(left, monitor.width - left) < Math.min(top, monitor.height - top);
	}

	_monitorOf(window) {
		return Main.layoutManager.monitors[window.get_monitor()] ?? Main.layoutManager.primaryMonitor;
	}

	_iconOf(window) {
		const [found, icon] = window.get_icon_geometry();

		if (found && icon.width) {
			return icon;
		}

		const monitor = this._monitorOf(window);

		return { x: monitor.x + monitor.width / 2 - 24, y: monitor.y + monitor.height - 48, width: 48, height: 48 };
	}
}
