// Pure logic for Floating Screenshot Thumbnail HUD and Pin to Screen overlays.
// Zero GNOME/GI dependencies so it can be unit-tested directly under Node.

export const DEFAULT_HUD_DURATION_MS = 5000;
export const DEFAULT_MAX_PINS = 6;
export const HUD_WIDTH = 304;
export const HUD_HEIGHT = 216;
export const HUD_EDGE_MARGIN = 20;
export const HUD_DOCK_CLEARANCE = 96;

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const MIN_PIN_EDGE = 120;
const MIN_VISIBLE_PX = 64;
const OPACITY_STEPS = [1.0, 0.72, 0.42];

/** Returns true if a filename looks like a finished screenshot image (not hidden or temporary). */
export function isScreenshotFilename(name) {
	if (typeof name !== 'string' || !name || name.startsWith('.')) {
		return false;
	}

	const lower = name.toLowerCase();

	if (lower.endsWith('.tmp') || lower.endsWith('.part') || lower.includes('.goutputstream')) {
		return false;
	}

	const dot = lower.lastIndexOf('.');

	return dot > 0 && IMAGE_EXTENSIONS.has(lower.slice(dot));
}

/**
 * Deduplicates rapid screenshot notifications (e.g. Shell screenshot-taken signal + inotify FileMonitor).
 * Strictly bounded so memory stays O(1).
 */
export class ScreenshotDeduplicator {
	constructor(windowMs = 2500, maxEntries = 32) {
		this._windowMs = Math.max(100, windowMs);
		this._maxEntries = Math.max(4, maxEntries);
		this._seen = new Map();
	}

	/** Returns true if `path` should be processed, false if it was just handled. */
	accept(path, nowMs = Date.now()) {
		const key = String(path ?? '').trim();

		if (!key) {
			return false;
		}

		const prev = this._seen.get(key);

		if (prev !== undefined && nowMs - prev < this._windowMs) {
			return false;
		}

		this._seen.delete(key);
		this._seen.set(key, nowMs);

		if (this._seen.size > this._maxEntries) {
			const cutoff = nowMs - this._windowMs;

			for (const [k, ts] of this._seen) {
				if (ts < cutoff || this._seen.size > this._maxEntries) {
					this._seen.delete(k);
				} else {
					break;
				}
			}
		}

		return true;
	}

	clear() {
		this._seen.clear();
	}

	get size() {
		return this._seen.size;
	}
}

/**
 * Computes the floating HUD stage coordinates for the requested corner, clearing the dock.
 */
export function computeHudPosition(workArea, hudWidth = HUD_WIDTH, hudHeight = HUD_HEIGHT, corner = 'bottom-right', dockClearance = HUD_DOCK_CLEARANCE) {
	const w = Math.max(160, Math.round(hudWidth));
	const h = Math.max(120, Math.round(hudHeight));
	const clearance = Math.max(HUD_EDGE_MARGIN, Math.round(dockClearance));

	const isLeft = corner === 'bottom-left';
	const rawX = isLeft
		? workArea.x + HUD_EDGE_MARGIN
		: workArea.x + workArea.width - w - HUD_EDGE_MARGIN;
	const rawY = workArea.y + workArea.height - h - clearance;

	const x = Math.max(workArea.x + 8, Math.min(rawX, workArea.x + workArea.width - w - 8));
	const y = Math.max(workArea.y + 8, Math.min(rawY, workArea.y + workArea.height - h - 8));

	return { x: Math.round(x), y: Math.round(y), width: w, height: h };
}

/**
 * Computes initial pinned screenshot dimensions preserving aspect ratio and fitting comfortably on screen.
 */
export function computePinFitSize(imgWidth, imgHeight, workArea, maxFraction = 0.42) {
	const iw = Math.max(1, Number(imgWidth) || 320);
	const ih = Math.max(1, Number(imgHeight) || 200);
	const aspect = iw / ih;

	const maxW = Math.max(MIN_PIN_EDGE, Math.round(workArea.width * maxFraction));
	const maxH = Math.max(MIN_PIN_EDGE, Math.round(workArea.height * maxFraction));

	let w = iw;
	let h = ih;

	if (w > maxW || h > maxH) {
		const scale = Math.min(maxW / w, maxH / h);

		w = Math.round(w * scale);
		h = Math.round(h * scale);
	}

	if (w < MIN_PIN_EDGE && h < MIN_PIN_EDGE) {
		if (aspect >= 1) {
			w = MIN_PIN_EDGE;
			h = Math.max(64, Math.round(w / aspect));
		} else {
			h = MIN_PIN_EDGE;
			w = Math.max(64, Math.round(h * aspect));
		}
	}

	return { width: Math.max(64, w), height: Math.max(64, h) };
}

/**
 * Zooms a pinned screenshot by `deltaSteps` (positive = grow, negative = shrink),
 * preserving aspect ratio and keeping it centered and within monitor bounds.
 */
export function computePinZoom(rect, aspect, deltaSteps, workArea) {
	const ratio = Math.max(0.1, Math.min(10, Number(aspect) || (rect.width / Math.max(1, rect.height))));
	const factor = Math.pow(1.12, deltaSteps);
	const maxW = Math.max(MIN_PIN_EDGE, Math.round(workArea.width * 0.85));
	const maxH = Math.max(MIN_PIN_EDGE, Math.round(workArea.height * 0.85));

	let nextW = Math.round(rect.width * factor);
	let nextH = Math.round(nextW / ratio);

	if (nextW > maxW) {
		nextW = maxW;
		nextH = Math.round(nextW / ratio);
	}

	if (nextH > maxH) {
		nextH = maxH;
		nextW = Math.round(nextH * ratio);
	}

	const minW = ratio >= 1 ? MIN_PIN_EDGE : Math.max(64, Math.round(MIN_PIN_EDGE * ratio));
	const minH = ratio >= 1 ? Math.max(64, Math.round(MIN_PIN_EDGE / ratio)) : MIN_PIN_EDGE;

	if (nextW < minW) {
		nextW = minW;
		nextH = Math.round(nextW / ratio);
	}

	if (nextH < minH) {
		nextH = minH;
		nextW = Math.round(nextH * ratio);
	}

	const cx = rect.x + rect.width / 2;
	const cy = rect.y + rect.height / 2;

	return clampPinRect({
		x: Math.round(cx - nextW / 2),
		y: Math.round(cy - nextH / 2),
		width: Math.max(64, nextW),
		height: Math.max(64, nextH),
	}, workArea);
}

/** Keeps at least `minVisible` pixels of a pinned screenshot inside the monitor work area. */
export function clampPinRect(rect, workArea, minVisible = MIN_VISIBLE_PX) {
	const keep = Math.min(minVisible, Math.floor(rect.width / 2), Math.floor(rect.height / 2));
	const minX = workArea.x - rect.width + keep;
	const maxX = workArea.x + workArea.width - keep;
	const minY = workArea.y;
	const maxY = workArea.y + workArea.height - keep;

	return {
		x: Math.round(Math.max(minX, Math.min(rect.x, maxX))),
		y: Math.round(Math.max(minY, Math.min(rect.y, maxY))),
		width: Math.round(rect.width),
		height: Math.round(rect.height),
	};
}

/** Cycles pin opacity through crisp presets: 100% -> 72% -> 42% -> 100%. */
export function nextOpacityStep(current) {
	const value = Number.isFinite(current) ? current : 1.0;

	for (const step of OPACITY_STEPS) {
		if (step < value - 0.05) {
			return step;
		}
	}

	return OPACITY_STEPS[0];
}

/** Clamps incremental scroll opacity adjustments to a usable 25%..100% range. */
export function adjustOpacity(current, deltaSteps) {
	const base = Number.isFinite(current) ? current : 1.0;

	return Math.round(Math.max(0.25, Math.min(1.0, base + deltaSteps * 0.08)) * 100) / 100;
}

/** Bounded pin registry ensuring we never exceed `maxPins` (evicting oldest pin cleanly). */
export class PinRegistry {
	constructor(maxPins = DEFAULT_MAX_PINS) {
		this._maxPins = Math.max(1, Math.min(12, Math.round(maxPins)));
		this._items = [];
	}

	setMaxPins(maxPins) {
		this._maxPins = Math.max(1, Math.min(12, Math.round(maxPins)));
		const evicted = [];

		while (this._items.length > this._maxPins) {
			evicted.push(this._items.shift());
		}

		return evicted;
	}

	add(item) {
		const evicted = [];

		while (this._items.length >= this._maxPins) {
			evicted.push(this._items.shift());
		}

		this._items.push(item);
		return evicted;
	}

	remove(item) {
		const idx = this._items.indexOf(item);

		if (idx >= 0) {
			this._items.splice(idx, 1);
			return true;
		}

		return false;
	}

	clear() {
		const all = [...this._items];

		this._items.length = 0;
		return all;
	}

	get count() {
		return this._items.length;
	}

	get items() {
		return [...this._items];
	}
}
