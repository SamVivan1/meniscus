// Depth behind an open app folder: everything else in the overview draws back and out of focus.
import Clutter from 'gi://Clutter';
import Graphene from 'gi://Graphene';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { AppFolderDialog } from 'resource:///org/gnome/shell/ui/appDisplay.js';
import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { Spring } from './liquid.js';
import { motionAllowed } from './motion.js';
import { perf } from './perf.js';

const RADIUS = 28;
// How much smaller and darker everything gets that is not in the folder.
const RECEDE = 0.1;
const DIM = 0.25;

export class FolderDepth {
	constructor() {
		const depth = this;

		// Only what is inside gets smaller, so that the blur never ends before the screen does.
		this._screen = Main.overview._overview;
		this._stage = this._screen.controls;
		this._spring = new Spring(0, 220, 0.9);
		this._timeline = new Clutter.Timeline({ actor: Main.uiGroup, duration: 1000, repeat_count: -1 });
		this._timeline.connect('new-frame', () => this._tick(this._timeline.get_delta() / 1000));
		this._blur = new Shell.BlurEffect({ mode: Shell.BlurMode.ACTOR, radius: 0, brightness: 1, enabled: false });
		this._screen.add_effect(this._blur);
		this._pivot = this._stage.pivot_point;
		this._stage.pivot_point = new Graphene.Point({ x: 0.5, y: 0.5 });

		this._injections = new InjectionManager();
		this._injections.overrideMethod(AppFolderDialog.prototype, 'popup', original => function (...args) {
			original.apply(this, args);

			if (this._isOpen) {
				depth._follow(this);
			}
		});
		// It flies from and to where its icon rests, not to where that is while everything is further away.
		for (const method of ['_zoomAndFadeIn', '_zoomAndFadeOut']) {
			this._injections.overrideMethod(AppFolderDialog.prototype, method, original => function (...args) {
				const { scale_x: scale } = depth._stage;

				depth._stage.set_scale(1, 1);
				original.apply(this, args);
				depth._stage.set_scale(scale, scale);
			});
		}
	}

	destroy() {
		this._injections.clear();
		this._leave();
		this._timeline.stop();
		this._timeline = null;
		this._stage.set_scale(1, 1);
		this._stage.pivot_point = this._pivot;
		this._screen.remove_effect(this._blur);
	}

	_follow(dialog) {
		this._leave();
		this._dialog = dialog;
		dialog.connectObject(
			'open-state-changed', (_dialog, open) => open || this._leave(),
			// Also when the overview closes around it.
			'hide', () => this._leave(),
			'destroy', () => this._leave(),
			this);
		this._go(1);
	}

	_leave() {
		this._dialog?.disconnectObject(this);
		this._dialog = null;
		this._go(0);
	}

	_go(target) {
		this._spring.target = target;
		this._spring.tune(perf.stiffness(220), perf.damping(0.9));

		if (motionAllowed() && this._stage.mapped) {
			this._timeline.start();
		} else {
			this._spring.settle();
			this._draw();
		}
	}

	_tick(seconds) {
		this._spring.step(seconds);

		if (this._spring.rests(0.002 * perf.restScale())) {
			this._timeline.stop();
		}

		this._draw();
	}

	_draw() {
		const { value } = this._spring;
		const near = Math.clamp(value, 0, 1);
		const scale = motionAllowed() ? 1 - RECEDE * value : 1;

		this._stage.set_scale(scale, scale);

		if (perf.frugalGlass()) {
			this._blur.enabled = false;
			return;
		}

		const step = perf.state === 'full' ? 7 : RADIUS;
		const targetRadius = near <= 0.01 ? 0 : Math.min(RADIUS, Math.max(step, Math.ceil((RADIUS * near) / step) * step));
		const scaledRadius = Math.round(targetRadius * St.ThemeContext.get_for_stage(global.stage).scale_factor);

		this._blur.enabled = near > 0;

		if (scaledRadius !== this._lastRadius) {
			this._lastRadius = scaledRadius;
			this._blur.radius = scaledRadius;
		}

		this._blur.brightness = 1 - DIM * near;
	}
}
