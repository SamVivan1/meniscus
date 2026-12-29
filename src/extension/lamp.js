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
const FAST_DURATION = 220;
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
		 * @param {boolean} [coarse] lighter mesh tessellation under heavy load
		 */
		_init(icon, sideways, coarse = false) {
			const columns = coarse ? 3 : COLUMNS;
			const rows = coarse ? 12 : ROWS;

			super._init({ x_tiles: sideways ? rows : columns, y_tiles: sideways ? columns : rows });
			this._icon = icon;
			this._sideways = sideways;
			// 0 for the whole window, 1 for all of it in the icon.
			this.progress = 0;
		}

		prepare() {
			const actor = this.actor;

			if (!actor) {
				return;
			}

			const sideways = this._sideways;
			const ax = sideways ? actor.y : actor.x;
			const ay = sideways ? actor.x : actor.y;
			const aw = sideways ? actor.height : actor.width;
			const ah = sideways ? actor.width : actor.height;
			const icon = this._icon;
			const ix = sideways ? icon.y : icon.x;
			const iy = sideways ? icon.x : icon.y;
			const iw = sideways ? icon.height : icon.width;
			const ih = sideways ? icon.width : icon.height;
			const mouth = iy + ih / 2;
			const down = mouth > ay + ah / 2;

			this._ax = ax;
			this._ay = ay;
			this._aw = aw;
			this._ah = ah;
			this._ix = ix;
			this._iw = iw;
			this._mouth = mouth;
			this._down = down;
			this._far = down ? ay : ay + ah;
			this._near = down ? ay + ah : ay;
			this._bend = ease(this.progress, 0, BENT);
			this._slide = ease(this.progress, SLIDES, 1);
		}

		vfunc_deform_vertex(width, height, vertex) {
			const sideways = this._sideways;
			const tx = sideways ? vertex.ty : vertex.tx;
			const ty = sideways ? vertex.tx : vertex.ty;
			const far = this._far;
			const mouth = this._mouth;
			const bend = this._bend;
			const stretched = far + (this._near + (mouth - this._near) * bend - far) * (this._down ? ty : 1 - ty);
			const row = stretched + (mouth - stretched) * this._slide;
			const narrow = bend * ease((row - far) / (mouth - far), 0, 1);
			const column = (this._ax + tx * this._aw + (this._ix + tx * this._iw - (this._ax + tx * this._aw)) * narrow - this._ax) / this._aw;
			const line = (row - this._ay) / this._ah;

			vertex.x = (sideways ? line : column) * width;
			vertex.y = (sideways ? column : line) * height;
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
		const fast = perf.fastMinimize();

		if (fast) {
			// Zero-FBO GPU-composited scale & glide to/from the dock icon (no Clutter.DeformEffect overhead).
			const { width, height } = actor;
			const targetScaleX = width > 0 ? Math.max(0.08, icon.width / width) : 0.1;
			const targetScaleY = height > 0 ? Math.max(0.08, icon.height / height) : 0.1;
			const targetTx = icon.x + (icon.width - width * targetScaleX) / 2 - x;
			const targetTy = icon.y + (icon.height - height * targetScaleY) / 2 - y;
			const timeline = new Clutter.Timeline({ actor, duration: Math.max(FAST_DURATION * Math.abs(to - from), 1) });
			let progress = from;
			const drawFast = () => {
				const raw = mix(from, to, timeline.get_progress());
				const t = ease(raw, 0, 1);

				progress = raw;
				actor.set_pivot_point(0, 0);
				actor.set_scale(mix(1, targetScaleX, t), mix(1, targetScaleY, t));
				actor.translation_x = targetTx * t;
				actor.translation_y = targetTy * t;
				actor.opacity = Math.round(255 * (1 - ease(raw, 0.55, 1)));
			};
			const finishFast = () => {
				if (!this._running.delete(actor)) {
					return;
				}

				this._left = progress;
				timeline.stop();
				actor.disconnectObject(timeline);
				actor.set_scale(1, 1);
				actor.translation_x = 0;
				actor.translation_y = 0;
				actor.opacity = 255;
				WindowGlass.setActorMotionFrugal(actor, false);
				perf.endForeground();

				if (minimize) {
					Main.wm._minimizeWindowDone(global.window_manager, actor);
				} else {
					Main.wm._unminimizeWindowDone(global.window_manager, actor);
				}
			};

			this._running.set(actor, finishFast);
			timeline.connect('new-frame', drawFast);
			timeline.connect('completed', finishFast);
			actor.connectObject('destroy', () => {
				if (this._running.delete(actor)) {
					timeline.stop();
					WindowGlass.setActorMotionFrugal(actor, false);
					perf.endForeground();
				}
			}, timeline);
			WindowGlass.setActorMotionFrugal(actor, true);
			perf.beginForeground();
			drawFast();
			timeline.start();
			return;
		}

		const effect = new LampEffect(icon, this._isSideways(actor.meta_window, icon), perf.state === 'heavy');
		const timeline = new Clutter.Timeline({ actor, duration: Math.max(DURATION * Math.abs(to - from), 1) });
		const draw = () => {
			effect.progress = mix(from, to, timeline.get_progress());
			// What is left behind the icon in the end.
			actor.opacity = 255 * (1 - ease(effect.progress, 0.85, 1));
			effect.prepare();
			effect.invalidate();
			actor.queue_redraw();
		};
		const finish = () => {
			if (!this._running.delete(actor)) {
				return;
			}

			this._left = effect.progress;
			timeline.stop();
			actor.disconnectObject(effect);
			WindowGlass.setActorMotionFrugal(actor, false);
			perf.endForeground();

			if (minimize) {
				Main.wm._minimizeWindowDone(global.window_manager, actor);
				actor.remove_effect(effect);
			} else {
				actor.remove_effect(effect);
				Main.wm._unminimizeWindowDone(global.window_manager, actor);
			}
		};

		this._running.set(actor, finish);
		timeline.connect('new-frame', draw);
		timeline.connect('completed', finish);
		actor.connectObject('destroy', () => {
			if (this._running.delete(actor)) {
				timeline.stop();
				WindowGlass.setActorMotionFrugal(actor, false);
				perf.endForeground();
			}
		}, effect);
		WindowGlass.setActorMotionFrugal(actor, true);
		perf.beginForeground();
		actor.add_effect(effect);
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
