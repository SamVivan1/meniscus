// Lens shader, taken from lib/glass.js of samvivan-gnome-widget: keep the two in step.
// The liquid part (growth along the dock, the drop and the shadow) is only here, and off while its uniforms are 0.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

// ClutterOffscreenEffect grows its texture by 3px, 2 of them before the actor's origin.
const TEXTURE_GROWTH = 3;
const TEXTURE_ORIGIN = 2;

// A snippet cache lets all sheets share compiled fragment programs.
const SNIPPETS = new Map();

// Reset optional uniforms on every sheet so values never leak across pipelines sharing a snippet.
const DEFAULT_UNIFORMS = {
	glass_quality: 1,
	glass_shift_x: 0,
	glass_shift_y: 0,
	glass_grow_x: 0,
	glass_grow_y: 0,
	glass_shadow: 0,
	glass_bulge_x: 0,
	glass_bulge_y: 0,
	drop_x: 0,
	drop_y: 0,
	drop_radius: 0,
	drop_stretch_x: 0,
	drop_stretch_y: 0,
};

const GLASS_DECLARATIONS = `
uniform float lens_width;
uniform float lens_height;
uniform float glass_margin;
uniform float glass_radius;
uniform float glass_dark;
uniform float glass_quality;
uniform float glass_shift_x;
uniform float glass_shift_y;
uniform float glass_grow_x;
uniform float glass_grow_y;
uniform float glass_shadow;
uniform float glass_bulge_x;
uniform float glass_bulge_y;
uniform float drop_x;
uniform float drop_y;
uniform float drop_radius;
uniform float drop_stretch_x;
uniform float drop_stretch_y;

float glass_distance(vec2 point, vec2 half_size) {
	vec2 q = abs(point) - half_size + glass_radius;
	return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - glass_radius;
}

vec2 glass_normal(vec2 point, vec2 half_size) {
	vec2 q = abs(point) - half_size + glass_radius;
	vec2 corner = max(q, 0.0);
	vec2 direction = length(corner) > 0.001 ? normalize(corner)
		: (q.x > q.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
	return direction * sign(point);
}

// The sides swell in the middle, while the corners stay.
vec2 bulged(vec2 point, vec2 half_size) {
	vec2 along = clamp(point / half_size, -1.0, 1.0);
	return half_size + vec2(glass_bulge_x * (1.0 - along.y * along.y), glass_bulge_y * (1.0 - along.x * along.x));
}

// Seen from the drop, which gets longer and flatter the faster it moves.
vec2 drop_point(vec2 point) {
	return (point - vec2(drop_x, drop_y)) 
		/ vec2(1.0 + drop_stretch_x - 0.5 * drop_stretch_y, 1.0 + drop_stretch_y - 0.5 * drop_stretch_x);
}

// The drop melts into the pane instead of crossing it with a crease.
float liquid_distance(vec2 point, vec2 half_size) {
	half_size = bulged(point, half_size);
	float pane = glass_distance(point - vec2(glass_shift_x, glass_shift_y), half_size + vec2(glass_grow_x, glass_grow_y));
	if (drop_radius < 1.0) {
		return pane;
	}
	float drop = length(drop_point(point)) - drop_radius;
	float blend = drop_radius * 0.6;
	float part = clamp(0.5 + 0.5 * (pane - drop) / blend, 0.0, 1.0);
	return mix(pane, drop, part) - blend * part * (1.0 - part);
}

vec2 liquid_normal(vec2 point, vec2 half_size) {
	if (drop_radius < 1.0) {
		return glass_normal(point - vec2(glass_shift_x, glass_shift_y),
			bulged(point, half_size) + vec2(glass_grow_x, glass_grow_y));
	}
	vec2 slope = vec2(
		liquid_distance(point + vec2(1.0, 0.0), half_size) - liquid_distance(point - vec2(1.0, 0.0), half_size),
		liquid_distance(point + vec2(0.0, 1.0), half_size) - liquid_distance(point - vec2(0.0, 1.0), half_size));
	return slope / max(length(slope), 0.001);
}

float glass_noise(vec2 point) {
	return fract(52.9829189 * fract(dot(point, vec2(0.06711056, 0.00583715)))) - 0.5;
}
`;

// One pane that fills the sheet.
const PANE = `
vec2 point = position - center;
vec2 half_size = center - glass_margin;
`;

// Several of them on one sheet: every pixel belongs to the nearest one.
const pillDeclarations = count => `uniform float pills[${count * 4}];\n`;
const pillCode = count => `
vec2 point = vec2(100000.0);
vec2 half_size = vec2(glass_radius);
float nearest = 100000.0;
for (int i = 0; i < ${count}; i++) {
	vec2 pill_half = vec2(pills[i * 4 + 2], pills[i * 4 + 3]);
	if (pill_half.x <= 0.0) {
		break;
	}
	vec2 pill_point = position - glass_margin - vec2(pills[i * 4], pills[i * 4 + 1]);
	float pill_distance = glass_distance(pill_point, pill_half);
	if (pill_distance < nearest) {
		nearest = pill_distance;
		point = pill_point;
		half_size = pill_half;
	}
}
`;

const glassCode = shape => `
vec2 texture_size = vec2(lens_width, lens_height) + ${TEXTURE_GROWTH}.0;
vec2 position = cogl_tex_coord_in[0].xy * texture_size - ${TEXTURE_ORIGIN}.0;
vec2 center = vec2(lens_width, lens_height) * 0.5;
${shape}
float dist = liquid_distance(point, half_size);
vec2 normal = liquid_normal(point, half_size);

// The bezel is as wide as the corner radius and bends the wallpaper inward: hard at the
// rim, where the image folds back on itself, and not at all in the middle. Each channel bends by a slightly
// different amount, which splits the light into the coloured fringes of thick glass.
float bezel = clamp(1.0 + dist / glass_radius, 0.0, 1.0);
vec2 bend = -normal * bezel * bezel * glass_radius * 2.0;

// The drop is a lens of its own inside the pane.
float bead = drop_radius < 1.0 ? 2.0 : length(drop_point(point)) / drop_radius;
if (bead < 1.0) {
	bend -= (point - vec2(drop_x, drop_y)) * bead * bead * bead * 0.7;
}

vec2 origin = position + ${TEXTURE_ORIGIN}.0;
vec4 base_sample = texture2D(cogl_sampler0, (origin + bend) / texture_size);
vec3 color;
if ((bezel <= 0.001 && bead >= 1.0) || glass_quality < 0.5) {
	color = base_sample.rgb;
} else {
	color = vec3(
		base_sample.r,
		texture2D(cogl_sampler0, (origin + bend * 0.93) / texture_size).g,
		texture2D(cogl_sampler0, (origin + bend * 0.86) / texture_size).b);
}
// The blur mixes in the nothing beyond the edge of the screen, which would darken glass that is close to it.
color /= max(base_sample.a, 0.05);

float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
color = clamp(mix(vec3(luma), color, 1.5), 0.0, 1.0);

// Bright wallpaper is dimmed more in dark style (and dark lifted more in light style) to keep text readable.
vec3 dark_glass = color * mix(0.86, 0.42, luma) + 0.035;
vec3 light_glass = mix(color, vec3(1.0), mix(0.72, 0.42, luma));
color = mix(light_glass, dark_glass, glass_dark);

// Light falls from the top left and leaves through the bottom right.
float facing = dot(normal, normalize(vec2(-0.55, -0.85)));
float lit = 0.22 + 0.78 * pow(abs(facing), 1.6) * (facing > 0.0 ? 1.0 : 0.65);
float rim = smoothstep(-1.9, -0.7, dist);
float glow = bezel * bezel * bezel;
float strength = mix(0.95, 0.62, glass_dark);
color += (1.0 - color) * lit * (rim * strength + glow * 0.13);
color += (1.0 - color) * 0.05 * (1.0 - smoothstep(-half_size.y, half_size.y * 0.2, point.y));
if (bead < 1.0) {
	float ring = smoothstep(1.0 - 3.0 / drop_radius, 1.0 - 1.0 / drop_radius, bead);
	color += (1.0 - color) * (0.08 + 0.22 * ring) * smoothstep(1.0, 1.0 - 1.0 / drop_radius, bead);
}
color += glass_noise(position) / 128.0;

float coverage = 1.0 - smoothstep(-0.5, 0.5, dist);
float shadow = 0.0;
if (glass_shadow > 0.001 && coverage < 0.999) {
	float below = max(liquid_distance(point - vec2(0.0, 5.0), half_size), 0.0);
	shadow = glass_shadow * exp(-below * below / 110.0) * (1.0 - coverage);
}
cogl_color_out = (vec4(clamp(color, 0.0, 1.0), 1.0) * coverage + vec4(0.0, 0.0, 0.0, shadow)) * cogl_color_in.a;
`;

function getSnippet(pills) {
	const key = pills || 0;
	let snippet = SNIPPETS.get(key);

	if (!snippet) {
		snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
			key ? GLASS_DECLARATIONS + pillDeclarations(key) : GLASS_DECLARATIONS, null);
		snippet.set_replace(glassCode(key ? pillCode(key) : PANE));
		SNIPPETS.set(key, snippet);
	}

	return snippet;
}

// A snippet on the offscreen pipeline avoids the Clutter.ShaderEffect API, which keeps changing.
export const LensEffect = GObject.registerClass(
	class GlassSurfacesLensEffect extends Clutter.OffscreenEffect {
		setUniforms(uniforms) {
			this._uniforms = { ...DEFAULT_UNIFORMS, ...uniforms };
			this.queue_repaint();
		};

		vfunc_paint_target(node, paintContext) {
			const pipeline = this.get_pipeline();

			if (pipeline && pipeline !== this._pipeline) {
				pipeline.add_snippet(getSnippet(this.pills));
				this._pipeline = pipeline;
				this._locations = new Map();
			};

			if (pipeline && this._uniforms) {
				for (const [name, value] of Object.entries(this._uniforms)) {
					let location = this._locations.get(name);

					if (location === undefined) {
						location = pipeline.get_uniform_location(name);
						this._locations.set(name, location);
					}

					if (location < 0) {
						continue;
					}

					if (Array.isArray(value)) {
						pipeline.set_uniform_float(location, 1, value.length, value);
					} else {
						pipeline.set_uniform_1f(location, value);
					}
				}
			}

			super.vfunc_paint_target(node, paintContext);
		};
	}
);
