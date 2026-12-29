// Panel Scroll Gestures: scroll left = brightness, center = workspace, right = volume.
// Single signal handler on Main.panel; zero polling, zero allocations.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { getMixerControl } from 'resource:///org/gnome/shell/ui/status/volume.js';

import { clampStep, scrollZone, workspaceDirection } from './panelToolsData.js';

const STEP = 0.05;
const WS_COOLDOWN_MS = 180;
const SMOOTH_THRESHOLD = 0.6;

export class PanelGestures {
	constructor() {
		this._control = getMixerControl();
		this._lastWsMs = 0;
		this._smoothAcc = 0;

		Main.panel.connectObject('scroll-event', (_actor, event) => this._onScroll(event), this);
	}

	_isInsideMedia(actor) {
		const media = Main.panel.statusArea['glass-surfaces-media'];

		if (!media?.container) {
			return false;
		}

		for (let cur = actor; cur; cur = cur.get_parent()) {
			if (cur === media.container) {
				return true;
			}
		}

		return false;
	}

	_onScroll(event) {
		if (Main.overview.visible || Main.sessionMode.isLocked || this._isInsideMedia(event.get_source())) {
			return Clutter.EVENT_PROPAGATE;
		}

		const dir = event.get_scroll_direction();
		let delta = 0;
		let wsDir = 0;

		if (dir === Clutter.ScrollDirection.UP || dir === Clutter.ScrollDirection.LEFT) {
			delta = 1;
			wsDir = workspaceDirection(dir === Clutter.ScrollDirection.UP ? 'up' : 'left');
		} else if (dir === Clutter.ScrollDirection.DOWN || dir === Clutter.ScrollDirection.RIGHT) {
			delta = -1;
			wsDir = workspaceDirection(dir === Clutter.ScrollDirection.DOWN ? 'down' : 'right');
		} else if (dir === Clutter.ScrollDirection.SMOOTH) {
			const [, dy] = event.get_scroll_delta();

			this._smoothAcc += dy;

			if (Math.abs(this._smoothAcc) < SMOOTH_THRESHOLD) {
				return Clutter.EVENT_PROPAGATE;
			}

			delta = this._smoothAcc < 0 ? 1 : -1;
			wsDir = this._smoothAcc < 0 ? -1 : 1;
			this._smoothAcc = 0;
		} else {
			return Clutter.EVENT_PROPAGATE;
		}

		const [x] = event.get_coords();
		const [panelX] = Main.panel.get_transformed_position();
		const [panelW] = Main.panel.get_transformed_size();
		const zone = scrollZone(x, panelX, panelW);

		if (zone === 'left') {
			return this._stepBrightness(delta) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
		}

		if (zone === 'center') {
			return this._stepWorkspace(wsDir, event.get_time()) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
		}

		return this._stepVolume(delta) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
	}

	_stepBrightness(delta) {
		const scale = Main.brightnessManager?.globalScale;

		if (!scale) {
			return false;
		}

		const next = clampStep(scale.value, delta, STEP, 0.05, 1);

		scale.value = next;
		Main.osdWindowManager?.showAll?.(
			Gio.ThemedIcon.new('display-brightness-symbolic'),
			'Brightness',
			next,
			1
		);
		return true;
	}

	_stepWorkspace(wsDir, time) {
		if (!wsDir) {
			return false;
		}

		const now = GLib.get_monotonic_time() / 1000;

		if (now - this._lastWsMs < WS_COOLDOWN_MS) {
			return true;
		}

		const active = global.workspace_manager.get_active_workspace();
		const direction = wsDir < 0 ? Meta.MotionDirection.LEFT : Meta.MotionDirection.RIGHT;
		const neighbor = active?.get_neighbor(direction);

		if (neighbor && neighbor !== active) {
			this._lastWsMs = now;
			neighbor.activate(time);
			return true;
		}

		return false;
	}

	_stepVolume(delta) {
		const sink = this._control?.get_default_sink?.();
		const maxNorm = this._control?.get_vol_max_norm?.() || 65536;

		if (!sink) {
			return false;
		}

		const currentRatio = sink.is_muted ? 0 : sink.volume / maxNorm;
		const nextRatio = clampStep(currentRatio, delta, STEP, 0, 1);

		sink.set_volume(Math.round(nextRatio * maxNorm));
		sink.push_volume();

		const muted = nextRatio <= 0;

		if (muted !== Boolean(sink.is_muted)) {
			sink.change_is_muted(muted);
		}

		Main.osdWindowManager?.showAll?.(
			Gio.ThemedIcon.new(muted ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic'),
			'Volume',
			nextRatio,
			1
		);
		return true;
	}

	destroy() {
		Main.panel?.disconnectObject(this);
		this._control = null;
	}
}
