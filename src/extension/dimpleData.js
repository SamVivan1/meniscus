// Pure math for the water/cloth inward press (dimple) effect, free of Shell imports so Node can test it.

const DRAG_CANCEL_PX = 24;

/**
 * Computes the dimple radius in surface pixels for a window of the given size.
 * Returns 0 for surfaces too small to host a natural depression.
 */
export function dimpleRadius(width, height, scale = 1) {
	if (!(width >= 64 && height >= 64) || !(scale > 0)) {
		return 0;
	}

	const minDim = Math.min(width, height);

	return Math.max(130 * scale, Math.min(220 * scale, minDim * 0.36));
}

/**
 * Radial inward pull offset (in pixels) at `distance` from the press point.
 * Sampling at `p + dir * pull` shifts surrounding pixels inward toward the press center.
 */
export function dimplePull(distance, radius, strength, depth) {
	if (!(radius > 0) || !(distance > 0) || distance >= radius) {
		return 0;
	}

	const u = distance / radius;
	const t = 1 - u * u;

	return u * t * t * strength * depth;
}

/** Returns true once pointer movement exceeds the drag-cancel threshold. */
export function isDragExceeded(startX, startY, curX, curY, scale = 1) {
	return Math.hypot(curX - startX, curY - startY) > DRAG_CANCEL_PX * scale;
}

/**
 * Inward lean and slight sink for a GNOME Shell neighbor at offset `(dx, dy)` from the pressed control.
 * Uses a smooth C1 falloff `weight = (1 - u^2)^2` that vanishes cleanly at `reach * scale`.
 */
export function inwardPull(dx, dy, reach, scale = 1, maxPull = 7, maxSink = 2.5) {
	const dist = Math.hypot(dx, dy);
	const scaledReach = reach * scale;

	if (!(dist > 0) || !(scaledReach > 0) || dist >= scaledReach) {
		return { leanX: 0, leanY: 0, sink: 0 };
	}

	const u = dist / scaledReach;
	const t = 1 - u * u;
	const weight = t * t;

	return {
		leanX: -(dx / dist) * maxPull * scale * weight || 0,
		leanY: -(dy / dist) * maxPull * scale * weight || 0,
		sink: -maxSink * scale * weight || 0,
	};
}
