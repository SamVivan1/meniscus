// On-demand GPU "water / taut cloth" inward press effect for app windows.
// Attaches a single cached Clutter.OffscreenEffect only while a press is active or rebounding,
// then removes it immediately on settle for zero idle RAM and battery overhead.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { dimpleRadius, isDragExceeded } from './dimpleData.js';
import { Spring } from './liquid.js';
import { motion, motionAllowed } from './motion.js';
import { perf } from './perf.js';

const DIMPLE_WINDOWS = [
	Meta.WindowType.NORMAL,
	Meta.WindowType.DIALOG,
	Meta.WindowType.MODAL_DIALOG,
	Meta.WindowType.UTILITY,
	Meta.WindowType.DROPDOWN_MENU,
	Meta.WindowType.POPUP_MENU,
	Meta.WindowType.COMBO,
];

const PRESS_STIFFNESS = 380;
const PRESS_DAMPING = 0.74;
const RELEASE_STIFFNESS = 320;
const RELEASE_DAMPING = 0.56;
const DRAG_RELEASE_STIFFNESS = 340;
const DRAG_RELEASE_DAMPING = 0.6;
// With u * (1 - u^2)^2 peaking at ~0.286, 36 * scale yields ~10.3px peak inward pull at depth=1.
const DIMPLE_STRENGTH = 36;
const REST_EPSILON = 0.002;

const DECLARATIONS = `
uniform float dimple_width;
uniform float dimple_height;
uniform float dimple_x;
uniform float dimple_y;
uniform float dimple_radius;
uniform float dimple_depth;
uniform float dimple_strength;
`;

const FRAGMENT = `
vec2 uv = cogl_tex_coord_in[0].xy;
vec2 size = vec2(max(dimple_width, 1.0), max(dimple_height, 1.0));
vec2 p = uv * size;
vec2 delta = p - vec2(dimple_x, dimple_y);
float dist = length(delta);

if (abs(dimple_depth) < 0.001 || dimple_radius <= 0.0 || dist >= dimple_radius) {
	cogl_color_out = texture2D(cogl_sampler0, uv) * cogl_color_in.a;
} else {
	float u = dist / dimple_radius;
	float t = 1.0 - u * u;
	float h = t * t;
	float edge = smoothstep(0.0, 18.0, min(min(p.x, size.x - p.x), min(p.y, size.y - p.y)));
	vec2 dir = dist > 0.001 ? delta / dist : vec2(0.0);
	float pull = u * h * dimple_strength * dimple_depth * edge;
	vec2 suv = clamp((p + dir * pull) / size, vec2(0.0), vec2(1.0));
	vec4 tex = texture2D(cogl_sampler0, suv);

	// Subtle premultiplied-alpha-safe concave cloth/water shading.
	float slope = 4.0 * u * t * dimple_depth * edge;
	float lit = dot(dir * slope, vec2(-0.54325069, -0.83957054));
	float shade = clamp(-lit, 0.0, 1.0) * 0.055 + max(dimple_depth, 0.0) * h * 0.035 * edge;
	float glow = clamp(lit, 0.0, 1.0) * 0.045;
	tex.rgb *= (1.0 - shade);
	tex.rgb += (tex.a - tex.rgb) * glow;
	cogl_color_out = tex * cogl_color_in.a;
}
`;

let snippet = null;

function getSnippet() {
	if (!snippet) {
		snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, null);
		snippet.set_replace(FRAGMENT);
	}

	return snippet;
}

const DimpleEffect = GObject.registerClass(
	class GlassSurfacesDimpleEffect extends Clutter.OffscreenEffect {
		setUniforms(uniforms) {
			if (!this._uniformMap) {
				this._uniformMap = new Map();
				this._uniformList = [];
			}

			let changed = false;

			for (const name in uniforms) {
				const value = uniforms[name];
				let entry = this._uniformMap.get(name);

				if (!entry) {
					entry = { name, value, location: undefined };
					this._uniformMap.set(name, entry);
					this._uniformList.push(entry);
					changed = true;
				} else if (Math.abs(entry.value - value) > 1e-4) {
					entry.value = value;
					changed = true;
				}
			}

			if (changed) {
				this.queue_repaint();
			}
		}

		vfunc_paint_target(node, paintContext) {
			const pipeline = this.get_pipeline();

			if (pipeline && pipeline !== this._pipeline) {
				pipeline.add_snippet(getSnippet());
				this._pipeline = pipeline;

				if (this._uniformList) {
					for (let i = 0; i < this._uniformList.length; i++) {
						this._uniformList[i].location = undefined;
					}
				}
			}

			if (pipeline && this._uniformList) {
				const list = this._uniformList;

				for (let i = 0; i < list.length; i++) {
					const entry = list[i];
					let location = entry.location;

					if (location === undefined) {
						location = pipeline.get_uniform_location(entry.name);
						entry.location = location;
					}

					if (location < 0) {
						continue;
					}

					pipeline.set_uniform_1f(location, entry.value);
				}
			}

			super.vfunc_paint_target(node, paintContext);
		}
	}
);

function findWindowActor(actor) {
	for (let current = actor; current; current = current.get_parent()) {
		if (current instanceof Meta.WindowActor) {
			return current;
		}
	}

	return null;
}

function surfaceOf(windowActor) {
	return windowActor.get_children().find(child => child instanceof Meta.SurfaceActor) ?? null;
}

export class WindowDimple {
	constructor() {
		this._active = null;
		this._scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;

		global.display.connectObject('grab-op-begin', () => this._detach(), this);

		this._filter = Clutter.event_add_filter(global.stage, event => {
			switch (event.type()) {
			case Clutter.EventType.BUTTON_PRESS:
				if (event.get_button() === 1) {
					this._press(event);
				}
				break;
			case Clutter.EventType.TOUCH_BEGIN:
				this._press(event);
				break;
			case Clutter.EventType.MOTION:
			case Clutter.EventType.TOUCH_UPDATE:
				if (this._active?.pressed) {
					this._move(event);
				}
				break;
			case Clutter.EventType.BUTTON_RELEASE:
				if (event.get_button() === 1 && this._active?.pressed) {
					this._release(RELEASE_STIFFNESS, RELEASE_DAMPING);
				}
				break;
			case Clutter.EventType.TOUCH_END:
			case Clutter.EventType.TOUCH_CANCEL:
				if (this._active?.pressed) {
					this._release(RELEASE_STIFFNESS, RELEASE_DAMPING);
				}
				break;
			}

			return Clutter.EVENT_PROPAGATE;
		});
	}

	destroy() {
		if (this._filter) {
			Clutter.event_remove_filter(this._filter);
			this._filter = 0;
		}

		global.display.disconnectObject(this);
		this._detach();
	}

	_press(event) {
		if (!motionAllowed() || !perf.allowRipples() || !(motion.strength > 0)
			|| Main.overview.visible || Main.modalCount > 0) {
			return;
		}

		const eventActor = global.stage.get_event_actor(event);
		const windowActor = findWindowActor(eventActor);
		const window = windowActor?.meta_window;

		if (!window || !DIMPLE_WINDOWS.includes(window.window_type)) {
			return;
		}

		const surface = surfaceOf(windowActor);

		if (!surface?.mapped) {
			return;
		}

		const { width, height } = surface;
		const radius = dimpleRadius(width, height, this._scale);

		if (!(radius > 0)) {
			return;
		}

		const [sx, sy] = event.get_coords();
		const [ok, lx, ly] = surface.transform_stage_point(sx, sy);

		if (!ok || lx < 0 || lx > width || ly < 0 || ly > height) {
			return;
		}

		const targetDepth = Math.clamp(motion.strength, 0.25, 1.35);

		if (this._active && this._active.surface === surface) {
			const active = this._active;

			active.x = lx;
			active.y = ly;
			active.startX = lx;
			active.startY = ly;
			active.radius = radius;
			active.pressed = true;
			active.spring.target = targetDepth;
			active.spring.tune(perf.stiffness(PRESS_STIFFNESS), perf.damping(PRESS_DAMPING));
			this._syncUniforms(active);
			return;
		}

		this._detach();

		const effect = new DimpleEffect();
		const spring = new Spring(0, perf.stiffness(PRESS_STIFFNESS), perf.damping(PRESS_DAMPING));
		const timeline = new Clutter.Timeline({ actor: surface, duration: 1000, repeat_count: -1 });
		const active = {
			surface,
			effect,
			spring,
			timeline,
			x: lx,
			y: ly,
			startX: lx,
			startY: ly,
			radius,
			pressed: true,
			skipFirst: true,
		};

		spring.target = targetDepth;
		this._active = active;

		surface.connectObject(
			'destroy', () => this._detach(),
			'notify::mapped', () => !surface.mapped && this._detach(),
			this);
		surface.add_effect(effect);
		this._syncUniforms(active);

		timeline.connect('new-frame', () => this._tick(timeline.get_delta() / 1000));
		timeline.start();
	}

	_move(event) {
		const active = this._active;

		if (!active?.pressed) {
			return;
		}

		const [sx, sy] = event.get_coords();
		const [ok, lx, ly] = active.surface.transform_stage_point(sx, sy);

		if (!ok) {
			this._release(DRAG_RELEASE_STIFFNESS, DRAG_RELEASE_DAMPING);
			return;
		}

		if (isDragExceeded(active.startX, active.startY, lx, ly, this._scale)) {
			this._release(DRAG_RELEASE_STIFFNESS, DRAG_RELEASE_DAMPING);
			return;
		}

		active.x = Math.clamp(lx, 0, active.surface.width);
		active.y = Math.clamp(ly, 0, active.surface.height);
		this._syncUniforms(active);
	}

	_release(stiffness, damping) {
		const active = this._active;

		if (!active) {
			return;
		}

		active.pressed = false;
		active.spring.target = 0;
		active.spring.tune(perf.stiffness(stiffness), perf.damping(damping));
	}

	_tick(seconds) {
		const active = this._active;

		if (!active) {
			return;
		}

		if (active.skipFirst) {
			active.skipFirst = false;
			this._syncUniforms(active);
			return;
		}

		perf.sample(seconds);
		active.spring.step(seconds);

		if (!active.pressed && active.spring.rests(REST_EPSILON * perf.restScale())) {
			this._detach();
			return;
		}

		this._syncUniforms(active);
	}

	_syncUniforms(active) {
		const { width, height } = active.surface;

		if (!(width > 0 && height > 0)) {
			return;
		}

		active.effect.setUniforms({
			dimple_width: width,
			dimple_height: height,
			dimple_x: active.x,
			dimple_y: active.y,
			dimple_radius: active.radius,
			dimple_depth: active.spring.value,
			dimple_strength: DIMPLE_STRENGTH * this._scale,
		});
	}

	_detach() {
		const active = this._active;

		if (!active) {
			return;
		}

		this._active = null;
		active.timeline.stop();
		active.surface.disconnectObject(this);

		if (active.effect.get_actor() === active.surface) {
			active.surface.remove_effect(active.effect);
		}
	}
}
