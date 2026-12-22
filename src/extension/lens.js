// Lens shader, taken from lib/glass.js of samvivan-gnome-widget: keep the two in step.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

// ClutterOffscreenEffect grows its texture by 3px, 2 of them before the actor's origin.
const TEXTURE_GROWTH = 3;
const TEXTURE_ORIGIN = 2;

const GLASS_DECLARATIONS = `
uniform float lens_width;
uniform float lens_height;
uniform float glass_margin;
uniform float glass_radius;
uniform float glass_dark;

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

float glass_noise(vec2 point) {
	return fract(52.9829189 * fract(dot(point, vec2(0.06711056, 0.00583715)))) - 0.5;
}
`;

const GLASS_CODE = `
vec2 texture_size = vec2(lens_width, lens_height) + ${TEXTURE_GROWTH}.0;
vec2 position = cogl_tex_coord_in[0].xy * texture_size - ${TEXTURE_ORIGIN}.0;
vec2 center = vec2(lens_width, lens_height) * 0.5;
vec2 point = position - center;
vec2 half_size = center - glass_margin;
float dist = glass_distance(point, half_size);
vec2 normal = glass_normal(point, half_size);

// The bezel is as wide as the corner radius and bends the wallpaper inward: hard at the
// rim, where the image folds back on itself, and not at all in the middle. Each channel bends by a slightly
// different amount, which splits the light into the coloured fringes of thick glass.
float bezel = clamp(1.0 + dist / glass_radius, 0.0, 1.0);
vec2 bend = -normal * bezel * bezel * glass_radius * 2.0;
vec2 origin = position + ${TEXTURE_ORIGIN}.0;
vec3 color = vec3(
	texture2D(cogl_sampler0, (origin + bend) / texture_size).r,
	texture2D(cogl_sampler0, (origin + bend * 0.93) / texture_size).g,
	texture2D(cogl_sampler0, (origin + bend * 0.86) / texture_size).b);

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
color += glass_noise(position) / 128.0;

float coverage = 1.0 - smoothstep(-0.5, 0.5, dist);
cogl_color_out = vec4(clamp(color, 0.0, 1.0), 1.0) * coverage * cogl_color_in.a;
`;

// A snippet on the offscreen pipeline avoids the Clutter.ShaderEffect API, which keeps changing.
export const LensEffect = GObject.registerClass(
	class GlassSurfacesLensEffect extends Clutter.OffscreenEffect {
		setUniforms(uniforms) {
			this._uniforms = uniforms;
			this.queue_repaint();
		};

		vfunc_paint_target(node, paintContext) {
			const pipeline = this.get_pipeline();

			if (pipeline && pipeline !== this._pipeline) {
				const snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, GLASS_DECLARATIONS, null);

				snippet.set_replace(GLASS_CODE);
				pipeline.add_snippet(snippet);
				this._pipeline = pipeline;
			};

			for (const [name, value] of Object.entries(this._uniforms ?? {})) {
				pipeline?.set_uniform_1f(pipeline.get_uniform_location(name), value);
			};

			super.vfunc_paint_target(node, paintContext);
		};
	}
);
