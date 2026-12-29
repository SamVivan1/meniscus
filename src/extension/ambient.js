// A crisp Blender-rendered 3D glass bloom wallpaper, gently animated per monitor by one fragment shader.
// Shared by the desktop, the blurred overview backdrop and the overview's workspace cards.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { motionAllowed } from './motion.js';
import { perf } from './perf.js';

const MAXIMIZED = Meta.MaximizeFlags.HORIZONTAL | Meta.MaximizeFlags.VERTICAL;
const FRAME_MS = 100;
const PRESSURED_MS = 125;
const BATTERY_MS = 200;
const INTERFACE_SCHEMA = 'org.gnome.desktop.interface';
const BACKGROUND_SCHEMA = 'org.gnome.desktop.background';

const ASSETS_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('assets');
const BLOOM_URI = {
	dark: ASSETS_DIR.get_child('bloom-dark.jpg').get_uri(),
	light: ASSETS_DIR.get_child('bloom-light.jpg').get_uri(),
};

function resolveWallpaperUri(source, dark, backgroundSettings) {
	if (source === 'current' && backgroundSettings) {
		const keys = dark ? ['picture-uri-dark', 'picture-uri'] : ['picture-uri'];

		for (const key of keys) {
			const raw = backgroundSettings.get_string(key);

			if (!raw || !raw.trim()) {
				continue;
			}

			try {
				const file = Gio.File.new_for_commandline_arg(raw.trim());

				if (file.query_exists(null)) {
					return file.get_uri();
				}
			} catch {
				// Invalid URI or path; try the next fallback.
			}
		}
	}

	return dark >= 0.5 ? BLOOM_URI.dark : BLOOM_URI.light;
}

function insertAboveBackground(container, surface, anchor = null) {
	if (anchor && anchor.get_parent() === container) {
		container.insert_child_above(surface, anchor);
		return;
	}

	let lastBackground = null;

	for (const child of container.get_children()) {
		if (child instanceof Meta.BackgroundActor) {
			lastBackground = child;
		}
	}

	if (lastBackground) {
		container.insert_child_above(surface, lastBackground);
	} else {
		container.insert_child_at_index(surface, 0);
	}
}

function restackAboveBackground(container, surface, anchor) {
	if (!anchor || surface.get_parent() !== container || anchor.get_parent() !== container) {
		return;
	}

	container.set_child_above_sibling(surface, anchor);
}

const DEFAULTS = {
	ambient_time: 0,
	ambient_aspect: 1.6,
	ambient_dark: 1,
	ambient_quality: 1,
	ambient_width: 1600,
	ambient_height: 1000,
	ambient_radius: 0,
	ambient_clip_x: 0,
	ambient_clip_y: 0,
	ambient_clip_w: 1,
	ambient_clip_h: 1,
};

const DECLARATIONS = `
uniform float ambient_time;
uniform float ambient_aspect;
uniform float ambient_dark;
uniform float ambient_quality;
uniform float ambient_width;
uniform float ambient_height;
uniform float ambient_radius;
uniform float ambient_clip_x;
uniform float ambient_clip_y;
uniform float ambient_clip_w;
uniform float ambient_clip_h;
`;

const FRAGMENT = `
vec2 uv = cogl_tex_coord_in[0].xy;
float t = ambient_time;
float dark = clamp(ambient_dark, 0.0, 1.0);
float quality = clamp(ambient_quality, 0.0, 1.0);
vec2 centered = uv - 0.5;

// Gentle breathing zoom + slow organic liquid drift (clamped safely away from edges).
float edgeFade = smoothstep(0.0, 0.14, uv.x) * smoothstep(1.0, 0.86, uv.x)
	* smoothstep(0.0, 0.14, uv.y) * smoothstep(1.0, 0.86, uv.y);
float breath = 1.0 + 0.018 * sin(t * 0.22);
vec2 drift = vec2(
	sin(uv.y * 5.2 + t * 0.34) * 0.0085 + sin(t * 0.18) * 0.006,
	cos(uv.x * 4.4 - t * 0.28) * 0.0065 + cos(t * 0.16) * 0.004
) * edgeFade;
vec2 suv = clamp(centered / breath + 0.5 + drift, vec2(0.002), vec2(0.998));

// Sample the crisp Blender-rendered 3D glass bloom.
vec3 col = texture2D(cogl_sampler0, suv).rgb;

if (quality > 0.5) {
	// Subtle living iridescent sheen sweeping slowly across the bright curved rims.
	float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
	float rimMask = smoothstep(mix(0.68, 0.42, dark), mix(0.98, 0.88, dark), luma);
	float sweep = sin(uv.x * 3.8 - uv.y * 2.4 + t * 0.42);
	float glint = pow(max(sweep, 0.0), 6.0) * rimMask;
	vec3 glintTint = mix(vec3(0.96, 0.99, 1.00), vec3(0.72, 0.90, 1.00), dark);
	vec3 prism = mix(vec3(0.88, 0.94, 1.00), vec3(1.00, 0.84, 0.94), 0.5 + 0.5 * sin(uv.y * 4.5 + t * 0.25));
	col += mix(glintTint, prism, 0.32) * glint * mix(0.10, 0.24, dark);

	// Soft breathing ambient glow behind the bloom core.
	vec2 gc = centered - vec2(0.04, 0.08);
	float glow = exp(-dot(gc, gc) * 4.8);
	float pulse = 0.5 + 0.5 * sin(t * 0.30);
	col += mix(vec3(0.18, 0.50, 0.92), vec3(0.06, 0.32, 0.82), dark) * glow * pulse * mix(0.04, 0.08, dark);

	// Fixed sub-pixel dither prevents gradient banding without shimmer.
	vec2 cell = floor(uv * vec2(ambient_width, ambient_height));
	float noise = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
	col += noise / 255.0;
}

float mask = 1.0;
if (ambient_radius > 0.0 || ambient_clip_x > 0.0 || ambient_clip_y > 0.0 || ambient_clip_w < 1.0 || ambient_clip_h < 1.0) {
	vec2 size = vec2(ambient_width, ambient_height);
	vec2 p = uv * size;
	vec2 rMin = vec2(ambient_clip_x, ambient_clip_y) * size;
	vec2 rSize = vec2(ambient_clip_w, ambient_clip_h) * size;
	vec2 halfSize = rSize * 0.5;
	vec2 center = rMin + halfSize;
	float r = min(ambient_radius, min(halfSize.x, halfSize.y));
	vec2 q = abs(p - center) - (halfSize - vec2(r));
	float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
	mask = 1.0 - smoothstep(-0.75, 0.75, dist);
}
cogl_color_out = vec4(clamp(col, 0.0, 1.0), 1.0) * (cogl_color_in.a * mask);
`;

let snippet = null;

function getSnippet() {
	if (!snippet) {
		snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, null);
		snippet.set_replace(FRAGMENT);
	}

	return snippet;
}

const AmbientEffect = GObject.registerClass(
	class GlassSurfacesAmbientEffect extends Clutter.OffscreenEffect {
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

/** One monitor-sized piece of wallpaper. Fills its allocation when `fill` is set. */
export const AmbientSurface = GObject.registerClass(
	class GlassSurfacesAmbientSurface extends St.Bin {
		_init({ width = 0, height = 0, fill = false, monitorIndex = -1, uri = null } = {}) {
			const params = {
				x_expand: fill,
				y_expand: fill,
				reactive: false,
			};

			if (!fill) {
				params.width = width;
				params.height = height;
			}

			super._init(params);

			this._fill = Boolean(fill);
			this.monitorIndex = monitorIndex;
			this.snapshot = false;
			this._fallback = { width: width || 1, height: height || 1 };
			this._frame = { time: 0, dark: 1, quality: 1 };
			this._clip = { radius: 0, x: 0, y: 0, w: 1, h: 1 };
			this._uniforms = { ...DEFAULTS };
			this._imageUri = null;
			this._effect = new AmbientEffect();
			this.add_effect(this._effect);
			this._applyImage(uri ?? BLOOM_URI.dark);
			this.connect('notify::allocation', () => this._sync());
		}

		vfunc_get_preferred_width(forHeight) {
			if (this._fill) {
				return [0, 0];
			}

			return super.vfunc_get_preferred_width(forHeight);
		}

		vfunc_get_preferred_height(forWidth) {
			if (this._fill) {
				return [0, 0];
			}

			return super.vfunc_get_preferred_height(forWidth);
		}

		setClip(radius, rect = null, monitor = null) {
			const nextRadius = Math.max(0, radius || 0);

			if (rect && monitor && monitor.width > 0 && monitor.height > 0) {
				this._clip.radius = nextRadius;
				this._clip.x = (rect.x - monitor.x) / monitor.width;
				this._clip.y = (rect.y - monitor.y) / monitor.height;
				this._clip.w = rect.width / monitor.width;
				this._clip.h = rect.height / monitor.height;
			} else {
				this._clip.radius = nextRadius;
				this._clip.x = 0;
				this._clip.y = 0;
				this._clip.w = 1;
				this._clip.h = 1;
			}

			this._sync();
		}

		_applyImage(uri) {
			if (!uri || this._imageUri === uri) {
				return;
			}

			this._imageUri = uri;
			this.set_style(
				`background-image: url("${uri}"); background-size: cover; background-position: center; background-repeat: no-repeat;`
			);
		}

		setFrame(time, dark, quality, uri = null) {
			const nextUri = uri ?? (dark >= 0.5 ? BLOOM_URI.dark : BLOOM_URI.light);

			if (this._frame.time === time && this._frame.dark === dark && this._frame.quality === quality && this._imageUri === nextUri) {
				return;
			}

			this._frame.time = time;
			this._frame.dark = dark;
			this._frame.quality = quality;
			this._applyImage(nextUri);
			this._sync();
		}

		_sync() {
			const width = this.width || this._fallback.width;
			const height = this.height || this._fallback.height;

			this._uniforms.ambient_time = this._frame.time;
			this._uniforms.ambient_aspect = width / Math.max(height, 1);
			this._uniforms.ambient_dark = this._frame.dark;
			this._uniforms.ambient_quality = this._frame.quality;
			this._uniforms.ambient_width = width;
			this._uniforms.ambient_height = height;
			this._uniforms.ambient_radius = this._clip.radius;
			this._uniforms.ambient_clip_x = this._clip.x;
			this._uniforms.ambient_clip_y = this._clip.y;
			this._uniforms.ambient_clip_w = this._clip.w;
			this._uniforms.ambient_clip_h = this._clip.h;
			this._effect?.setUniforms(this._uniforms);
		}
	}
);

/** Where `BlurredWallpaper` and the overview hook find the active wallpaper, if there is one. */
export const ambientView = {
	stage: null,

	attach(container, options) {
		return this.stage?.attachSurface(container, options) ?? null;
	},

	attachWorkspace(workspace, monitorIndex) {
		return this.stage?.attachWorkspace(workspace, monitorIndex) ?? null;
	},
};

/**
 * Owns the animated surfaces and the single timer that moves them.
 * @param {Gio.Settings} settings
 * @param {{ battery: boolean, glassOpen: () => boolean }} options
 */
export class AmbientWallpaper {
	constructor(settings, { battery = false, glassOpen = () => false } = {}) {
		this._settings = settings;
		this._glassOpen = glassOpen;
		this._onBattery = Boolean(battery);
		this._interface = new Gio.Settings({ schema_id: INTERFACE_SCHEMA });
		this._background = new Gio.Settings({ schema_id: BACKGROUND_SCHEMA });
		this._dark = this._interface.get_string('color-scheme') === 'prefer-dark' ? 1 : 0;
		this._source = settings.get_string('ambient-source');
		this._uri = resolveWallpaperUri(this._source, this._dark, this._background);
		this._surfaces = new Set();
		this._workspaceGroups = new WeakSet();
		this._windows = new Set();
		this._monitors = Main.layoutManager.monitors;
		this._backgroundGroup = Main.layoutManager._backgroundGroup;

		if (!this._backgroundGroup) {
			throw new Error('no desktop background group');
		}

		this._time = 0;
		this._speed = settings.get_int('ambient-motion') / 50;
		this._active = new Set();
		this._frozen = false;
		this._frozenTime = 0;
		this._frozenDrawn = false;
		this._quality = 1;
		this._timer = 0;
		this._timerMs = 0;
		this._intervalMs = 0;
		this._lastTick = 0;
		this._destroyed = false;

		ambientView.stage = this;
		this._createLiveSurfaces();
		this._connect();
		perf.onStateChange(this, () => this._refresh());

		if (Main.overview.visible) {
			this._attachExistingWorkspaces();
		}

		this._refresh();
	}

	_currentTime() {
		return this._frozen ? this._frozenTime : this._time;
	}

	_createLiveSurfaces() {
		for (const monitor of this._monitors) {
			const surface = new AmbientSurface({
				width: monitor.width,
				height: monitor.height,
				monitorIndex: monitor.index,
				uri: this._uri,
			});
			const bgManager = Main.layoutManager._bgManagers?.[monitor.index];

			surface.set_position(monitor.x, monitor.y);
			surface.setFrame(this._currentTime(), this._dark, this._quality, this._uri);
			this._register(surface);
			insertAboveBackground(this._backgroundGroup, surface, bgManager?.backgroundActor ?? null);

			if (bgManager) {
				bgManager.connectObject('changed', () => {
					restackAboveBackground(this._backgroundGroup, surface, bgManager.backgroundActor);
				}, surface);
				surface.connect('destroy', () => {
					bgManager.disconnectObject(surface);
				});
			}
		}
	}

	_register(surface) {
		this._surfaces.add(surface);
		surface.connect('destroy', () => {
			this._surfaces?.delete(surface);
		});
	}

	attachSurface(container, { monitorIndex = -1, width = 0, height = 0, fill = false, snapshot = false, anchor = null, belowOverlays = false } = {}) {
		if (this._destroyed) {
			return null;
		}

		const surface = new AmbientSurface({ width, height, fill, monitorIndex, uri: this._uri });

		surface.snapshot = snapshot;
		surface.setFrame(this._currentTime(), this._dark, this._quality, this._uri);
		this._register(surface);

		if (belowOverlays) {
			insertAboveBackground(container, surface, anchor);
		} else {
			container.add_child(surface);
		}

		return surface;
	}

	attachWorkspace(workspace, monitorIndex) {
		const container = workspace?._backgroundGroup;

		if (this._destroyed || !container || this._workspaceGroups.has(container)) {
			return null;
		}

		this._workspaceGroups.add(container);
		const monitor = this._monitors.find(({ index }) => index === monitorIndex);
		const surface = this.attachSurface(container, {
			monitorIndex,
			width: monitor?.width ?? 1,
			height: monitor?.height ?? 1,
			fill: true,
			snapshot: true,
			anchor: workspace._bgManager?.backgroundActor ?? null,
			belowOverlays: true,
		});

		if (!surface) {
			return null;
		}

		const syncClip = () => {
			try {
				const radius = workspace._bgManager?.backgroundActor?.content?.rounded_clip_radius ?? 0;

				surface.setClip(radius, workspace._workarea ?? null, monitor ?? null);
			} catch {
				// Leave the card unclipped if the Shell does not expose rounded clips.
			}
		};

		const onBackgroundChanged = () => {
			restackAboveBackground(container, surface, workspace._bgManager?.backgroundActor ?? null);
			syncClip();
		};

		workspace._stateAdjustment?.connectObject('notify::value', syncClip, surface);
		workspace._bgManager?.connectObject('changed', onBackgroundChanged, surface);
		global.display.connectObject('workareas-changed', syncClip, surface);
		surface.connect('destroy', () => {
			workspace._stateAdjustment?.disconnectObject(surface);
			workspace._bgManager?.disconnectObject(surface);
			global.display.disconnectObject(surface);
		});
		syncClip();
		return surface;
	}

	_connect() {
		Main.overview.connectObject(
			'showing', () => {
				this._attachExistingWorkspaces();
				this._refresh();
			},
			'hidden', () => this._refresh(),
			this);
		global.display.connectObject(
			'window-created', (_display, window) => this._watchWindow(window),
			'notify::focus-window', () => this._refresh(),
			'in-fullscreen-changed', () => this._refresh(),
			'window-entered-monitor', () => this._refresh(),
			'window-left-monitor', () => this._refresh(),
			this);
		this._interface.connectObject('changed::color-scheme', () => this._syncPalette(), this);
		this._background.connectObject(
			'changed::picture-uri', () => this._syncSource(),
			'changed::picture-uri-dark', () => this._syncSource(),
			this);
		this._settings.connectObject(
			'changed::ambient-motion', () => this._refresh(),
			'changed::ambient-source', () => this._syncSource(),
			this);
		St.Settings.get().connectObject(
			'notify::enable-animations', () => this._refresh(),
			'notify::reduced-motion', () => this._refresh(),
			this);

		for (const actor of global.get_window_actors()) {
			this._watchWindow(actor.meta_window);
		}
	}

	_attachExistingWorkspaces() {
		const display = Main.overview._overview?.controls?._workspacesDisplay;
		const views = display?._workspacesViews ?? [];

		for (const view of views) {
			for (const workspace of view._workspaces ?? []) {
				if (workspace._background) {
					this.attachWorkspace(workspace._background, workspace.monitorIndex ?? view._monitorIndex);
				}
			}
		}
	}

	_watchWindow(window) {
		if (!window || this._windows.has(window)) {
			return;
		}

		this._windows.add(window);
		window.connectObject(
			'notify::fullscreen', () => this._refresh(),
			'notify::maximized-horizontally', () => this._refresh(),
			'notify::maximized-vertically', () => this._refresh(),
			'notify::minimized', () => this._refresh(),
			'unmanaged', () => {
				this._windows?.delete(window);
				this._refresh();
			},
			this);
	}

	_syncPalette() {
		const dark = this._interface.get_string('color-scheme') === 'prefer-dark' ? 1 : 0;

		if (dark === this._dark) {
			return;
		}

		this._dark = dark;
		this._uri = resolveWallpaperUri(this._source, this._dark, this._background);
		this._paintAll();
	}

	_syncSource() {
		this._source = this._settings.get_string('ambient-source');
		const nextUri = resolveWallpaperUri(this._source, this._dark, this._background);

		if (nextUri === this._uri) {
			return;
		}

		this._uri = nextUri;
		this._paintAll();
	}

	setPower(onBattery) {
		onBattery = Boolean(onBattery);

		if (onBattery === this._onBattery) {
			return;
		}

		this._onBattery = onBattery;
		this._refresh();
	}

	refresh() {
		if (!this._destroyed) {
			this._refresh();
		}
	}

	_covered(monitor) {
		if (global.display.get_monitor_in_fullscreen(monitor.index)) {
			return true;
		}

		const focus = global.display.focus_window;

		return Boolean(focus
			&& !focus.minimized
			&& focus.get_monitor() === monitor.index
			&& (focus.get_maximize_flags() & MAXIMIZED) === MAXIMIZED);
	}

	_refresh() {
		if (this._destroyed) {
			return;
		}

		const frozen = Main.overview.visible || Main.sessionMode.isLocked;
		const state = perf.state;
		const battery = this._onBattery;
		const quality = battery ? 0 : 1;
		const motion = this._settings.get_int('ambient-motion');
		const canMove = !frozen && motionAllowed() && motion > 0 && state !== 'heavy' && !this._glassOpen();
		const active = new Set();

		if (canMove) {
			for (const monitor of this._monitors) {
				if (!this._covered(monitor)) {
					active.add(monitor.index);
				}
			}
		}

		const wasFrozen = this._frozen;
		const qualityChanged = quality !== this._quality;

		this._frozen = frozen;
		if (frozen && !wasFrozen) {
			this._frozenTime = this._time;
		}

		this._active = active;
		this._quality = quality;
		this._speed = motion / 50;
		this._intervalMs = active.size > 0
			? (battery ? BATTERY_MS : state === 'pressured' ? PRESSURED_MS : FRAME_MS)
			: 0;

		if (frozen) {
			if (!wasFrozen || !this._frozenDrawn) {
				this._paintAll();
				this._frozenDrawn = true;
			}
		} else {
			this._frozenDrawn = false;

			if (active.size > 0 && (!this._timer || qualityChanged)) {
				this._paintLive();
			}
		}

		this._syncTimer();
	}

	_paintAll() {
		const time = this._currentTime();

		for (const surface of this._surfaces) {
			surface.setFrame(time, this._dark, this._quality, this._uri);
		}
	}

	_paintLive() {
		const time = this._currentTime();

		for (const surface of this._surfaces) {
			if (surface.snapshot || !this._active.has(surface.monitorIndex)) {
				continue;
			}

			if (!surface.mapped || surface.get_paint_opacity() <= 0) {
				continue;
			}

			surface.setFrame(time, this._dark, this._quality, this._uri);
		}
	}

	_syncTimer() {
		const interval = this._intervalMs;

		if (interval === this._timerMs && (this._timer || interval === 0)) {
			return;
		}

		if (this._timer) {
			GLib.source_remove(this._timer);
			this._timer = 0;
		}

		this._timerMs = interval;

		if (!interval) {
			return;
		}

		this._lastTick = GLib.get_monotonic_time() / 1e6;
		this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, interval, () => {
			this._tick();
			return GLib.SOURCE_CONTINUE;
		});
	}

	_tick() {
		if (this._destroyed || this._frozen || !this._active.size) {
			return;
		}

		const now = GLib.get_monotonic_time() / 1e6;
		const elapsed = Math.min(0.3, Math.max(0, now - this._lastTick));

		this._lastTick = now;
		this._time += elapsed * this._speed;
		this._paintLive();
	}

	destroy() {
		if (this._destroyed) {
			return;
		}

		this._destroyed = true;

		if (this._timer) {
			GLib.source_remove(this._timer);
			this._timer = 0;
		}

		Main.overview.disconnectObject(this);
		global.display.disconnectObject(this);
		this._interface.disconnectObject(this);
		this._background.disconnectObject(this);
		this._settings.disconnectObject(this);
		St.Settings.get().disconnectObject(this);
		perf.disconnectOwner(this);

		for (const window of this._windows) {
			window.disconnectObject(this);
		}

		this._windows.clear();

		for (const surface of [...this._surfaces]) {
			if (this._surfaces.has(surface)) {
				surface.destroy();
			}
		}

		this._surfaces.clear();

		if (ambientView.stage === this) {
			ambientView.stage = null;
		}
	}
}
