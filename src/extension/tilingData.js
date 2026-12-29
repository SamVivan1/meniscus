// Pure geometry, layout, snap detection, adaptive tiling, and synced neighbor resize math
// for Meniscus built-in Tiling Assistant. Zero GNOME/GI dependencies for fast Node unit tests.

export const ZONE_DEFS = Object.freeze({
	'left-50': { x: 0, y: 0, w: 0.5, h: 1 },
	'right-50': { x: 0.5, y: 0, w: 0.5, h: 1 },
	'left-65': { x: 0, y: 0, w: 0.65, h: 1 },
	'right-35': { x: 0.65, y: 0, w: 0.35, h: 1 },
	'left-35': { x: 0, y: 0, w: 0.35, h: 1 },
	'right-65': { x: 0.35, y: 0, w: 0.65, h: 1 },
	'top-50': { x: 0, y: 0, w: 1, h: 0.5 },
	'bottom-50': { x: 0, y: 0.5, w: 1, h: 0.5 },
	'top-left': { x: 0, y: 0, w: 0.5, h: 0.5 },
	'top-right': { x: 0.5, y: 0, w: 0.5, h: 0.5 },
	'bottom-left': { x: 0, y: 0.5, w: 0.5, h: 0.5 },
	'bottom-right': { x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
	'third-1': { x: 0, y: 0, w: 1 / 3, h: 1 },
	'third-2': { x: 1 / 3, y: 0, w: 1 / 3, h: 1 },
	'third-3': { x: 2 / 3, y: 0, w: 1 / 3, h: 1 },
	'two-thirds-left': { x: 0, y: 0, w: 2 / 3, h: 1 },
	'two-thirds-right': { x: 1 / 3, y: 0, w: 2 / 3, h: 1 },
	maximize: { x: 0, y: 0, w: 1, h: 1, maximize: true },
});

/** Curated top-edge Liquid Glass Snap Layout presets (strictly richer than Ubuntu Tiling Assistant). */
export const LAYOUT_PRESETS = Object.freeze([
	{
		id: 'halves',
		name: '50 / 50',
		zones: [
			{ id: 'left-50', x: 0, y: 0, w: 0.5, h: 1 },
			{ id: 'right-50', x: 0.5, y: 0, w: 0.5, h: 1 },
		],
	},
	{
		id: 'main-side',
		name: '65 / 35',
		zones: [
			{ id: 'left-65', x: 0, y: 0, w: 0.65, h: 1 },
			{ id: 'right-35', x: 0.65, y: 0, w: 0.35, h: 1 },
		],
	},
	{
		id: 'thirds',
		name: '3 Columns',
		zones: [
			{ id: 'third-1', x: 0, y: 0, w: 1 / 3, h: 1 },
			{ id: 'third-2', x: 1 / 3, y: 0, w: 1 / 3, h: 1 },
			{ id: 'third-3', x: 2 / 3, y: 0, w: 1 / 3, h: 1 },
		],
	},
	{
		id: 'main-stack',
		name: 'Main + Stack',
		zones: [
			{ id: 'left-50', x: 0, y: 0, w: 0.5, h: 1 },
			{ id: 'top-right', x: 0.5, y: 0, w: 0.5, h: 0.5 },
			{ id: 'bottom-right', x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
		],
	},
	{
		id: 'quarters',
		name: '2 × 2 Grid',
		zones: [
			{ id: 'top-left', x: 0, y: 0, w: 0.5, h: 0.5 },
			{ id: 'top-right', x: 0.5, y: 0, w: 0.5, h: 0.5 },
			{ id: 'bottom-left', x: 0, y: 0.5, w: 0.5, h: 0.5 },
			{ id: 'bottom-right', x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
		],
	},
	{
		id: 'maximize',
		name: 'Maximize',
		zones: [
			{ id: 'maximize', x: 0, y: 0, w: 1, h: 1, maximize: true },
		],
	},
]);

export function rectRight(r) {
	return r.x + r.width;
}

export function rectBottom(r) {
	return r.y + r.height;
}

export function rectArea(r) {
	return Math.max(0, r.width) * Math.max(0, r.height);
}

export function rectsEqualApprox(a, b, tolerance = 8) {
	if (!a || !b) {
		return false;
	}

	return Math.abs(a.x - b.x) <= tolerance
		&& Math.abs(a.y - b.y) <= tolerance
		&& Math.abs(a.width - b.width) <= tolerance
		&& Math.abs(a.height - b.height) <= tolerance;
}

export function rectContainsPoint(r, px, py) {
	return px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height;
}

export function rectIntersection(a, b) {
	const x1 = Math.max(a.x, b.x);
	const y1 = Math.max(a.y, b.y);
	const x2 = Math.min(a.x + a.width, b.x + b.width);
	const y2 = Math.min(a.y + a.height, b.y + b.height);

	if (x2 <= x1 || y2 <= y1) {
		return null;
	}

	return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

/**
 * Converts a normalized zone ({x, y, w, h} in [0..1]) into exact integer pixel coordinates
 * inside `workArea`, applying clean `outerGap` at screen edges and `innerGap` between adjacent tiles.
 */
export function computeZoneRect(workArea, zone, innerGap = 6, outerGap = 6, maximizeWithGap = false) {
	const eps = 0.002;
	const iGap = Math.max(0, Math.round(innerGap));
	const oGap = Math.max(0, Math.round(outerGap));

	const isFull = zone.maximize || (zone.x <= eps && zone.y <= eps && zone.w >= 1 - eps && zone.h >= 1 - eps);

	if (isFull && !maximizeWithGap) {
		return {
			x: Math.round(workArea.x),
			y: Math.round(workArea.y),
			width: Math.round(workArea.width),
			height: Math.round(workArea.height),
			maximize: true,
		};
	}

	const usableX = workArea.x + oGap;
	const usableY = workArea.y + oGap;
	const usableW = Math.max(100, workArea.width - oGap * 2);
	const usableH = Math.max(100, workArea.height - oGap * 2);

	const rawX1 = usableX + zone.x * usableW;
	const rawY1 = usableY + zone.y * usableH;
	const rawX2 = usableX + (zone.x + zone.w) * usableW;
	const rawY2 = usableY + (zone.y + zone.h) * usableH;

	const leftInset = zone.x > eps ? Math.floor(iGap / 2) : 0;
	const rightInset = zone.x + zone.w < 1 - eps ? Math.ceil(iGap / 2) : 0;
	const topInset = zone.y > eps ? Math.floor(iGap / 2) : 0;
	const bottomInset = zone.y + zone.h < 1 - eps ? Math.ceil(iGap / 2) : 0;

	const x = Math.round(rawX1 + leftInset);
	const y = Math.round(rawY1 + topInset);
	const x2 = Math.round(rawX2 - rightInset);
	const y2 = Math.round(rawY2 - bottomInset);

	return {
		x,
		y,
		width: Math.max(120, x2 - x),
		height: Math.max(100, y2 - y),
		maximize: Boolean(isFull && !maximizeWithGap),
	};
}

/**
 * Computes a clean centered floating window rect (70% width x 80% height).
 */
export function computeCenterRect(workArea) {
	const width = Math.max(320, Math.round(workArea.width * 0.7));
	const height = Math.max(240, Math.round(workArea.height * 0.8));

	return {
		x: Math.round(workArea.x + (workArea.width - width) / 2),
		y: Math.round(workArea.y + (workArea.height - height) / 2),
		width,
		height,
		maximize: false,
	};
}

/**
 * Detects which snap zone (or top layout picker trigger) the pointer is hitting during a window drag.
 * Returns `{ zoneId, pickerTrigger }` or `null`.
 */
export function detectEdgeSnap(pointerX, pointerY, workArea, edgeMargin = 18, cornerRatio = 0.16, pickerEnabled = true) {
	const leftDist = pointerX - workArea.x;
	const rightDist = workArea.x + workArea.width - pointerX;
	const topDist = pointerY - workArea.y;
	const bottomDist = workArea.y + workArea.height - pointerY;

	// Outside this monitor's work area bounds (with a small grace margin for panel/edge).
	if (leftDist < -4 || rightDist < -4 || topDist < -48 || bottomDist < -48) {
		return null;
	}

	const cornerH = Math.max(80, Math.round(workArea.height * cornerRatio));
	const cornerW = Math.max(120, Math.round(workArea.width * cornerRatio));

	const nearLeft = leftDist <= edgeMargin;
	const nearRight = rightDist <= edgeMargin;
	const nearTop = topDist <= edgeMargin;
	const nearBottom = bottomDist <= edgeMargin;

	if (!nearLeft && !nearRight && !nearTop && !nearBottom) {
		return null;
	}

	if (nearLeft) {
		if (topDist <= cornerH) {
			return { zoneId: 'top-left', pickerTrigger: false };
		}

		if (bottomDist <= cornerH) {
			return { zoneId: 'bottom-left', pickerTrigger: false };
		}

		return { zoneId: 'left-50', pickerTrigger: false };
	}

	if (nearRight) {
		if (topDist <= cornerH) {
			return { zoneId: 'top-right', pickerTrigger: false };
		}

		if (bottomDist <= cornerH) {
			return { zoneId: 'bottom-right', pickerTrigger: false };
		}

		return { zoneId: 'right-50', pickerTrigger: false };
	}

	if (nearTop) {
		if (leftDist <= cornerW) {
			return { zoneId: 'top-left', pickerTrigger: false };
		}

		if (rightDist <= cornerW) {
			return { zoneId: 'top-right', pickerTrigger: false };
		}

		// Top-center: trigger Layout Picker when enabled (and still offer maximize on drop if not hovering a layout).
		const centerBand = Math.abs((pointerX - workArea.x) - workArea.width / 2) <= Math.min(300, workArea.width * 0.25);

		return {
			zoneId: 'maximize',
			pickerTrigger: Boolean(pickerEnabled && centerBand),
		};
	}

	// nearBottom
	if (leftDist <= cornerW) {
		return { zoneId: 'bottom-left', pickerTrigger: false };
	}

	if (rightDist <= cornerW) {
		return { zoneId: 'bottom-right', pickerTrigger: false };
	}

	return { zoneId: 'bottom-50', pickerTrigger: false };
}

/**
 * Smart Super+Arrow cycling & quarter-chaining state machine.
 * - Super+Left cycles: left-50 -> left-65 -> left-35 -> left-50 (or from top/bottom-right -> top/bottom-left)
 * - Super+Right cycles: right-50 -> right-65 -> right-35 -> right-50
 * - Super+Up: left-* -> top-left, right-* -> top-right, bottom-left -> left-50, bottom-right -> right-50, else maximize
 * - Super+Down: maximize -> restore, left-* -> bottom-left, right-* -> bottom-right, top-left -> left-50, top-right -> right-50, else restore
 */
export function nextCycleZone(currentZoneId, direction) {
	const cur = currentZoneId ?? null;

	if (direction === 'left') {
		if (cur === 'left-50') {
			return 'left-65';
		}

		if (cur === 'left-65') {
			return 'left-35';
		}

		if (cur === 'top-right') {
			return 'top-left';
		}

		if (cur === 'bottom-right') {
			return 'bottom-left';
		}

		return 'left-50';
	}

	if (direction === 'right') {
		if (cur === 'right-50') {
			return 'right-65';
		}

		if (cur === 'right-65') {
			return 'right-35';
		}

		if (cur === 'top-left') {
			return 'top-right';
		}

		if (cur === 'bottom-left') {
			return 'bottom-right';
		}

		return 'right-50';
	}

	if (direction === 'up') {
		if (cur === 'left-50' || cur === 'left-65' || cur === 'left-35') {
			return 'top-left';
		}

		if (cur === 'right-50' || cur === 'right-65' || cur === 'right-35') {
			return 'top-right';
		}

		if (cur === 'bottom-left') {
			return 'left-50';
		}

		if (cur === 'bottom-right') {
			return 'right-50';
		}

		if (cur === 'bottom-50') {
			return 'top-50';
		}

		return 'maximize';
	}

	if (direction === 'down') {
		if (cur === 'maximize') {
			return 'restore';
		}

		if (cur === 'left-50' || cur === 'left-65' || cur === 'left-35') {
			return 'bottom-left';
		}

		if (cur === 'right-50' || cur === 'right-65' || cur === 'right-35') {
			return 'bottom-right';
		}

		if (cur === 'top-left') {
			return 'left-50';
		}

		if (cur === 'top-right') {
			return 'right-50';
		}

		if (cur === 'top-50') {
			return 'bottom-50';
		}

		return 'restore';
	}

	return null;
}

/**
 * Finds the largest clean unfilled rectangular region in `workArea` given currently tiled window rects.
 * Used for both the Tiling Popup (auto-fill companion) and adaptive free-space snapping.
 */
export function computeFreeRect(workArea, tiledRects, innerGap = 6, outerGap = 6) {
	const oGap = Math.max(0, Math.round(outerGap));
	const iGap = Math.max(0, Math.round(innerGap));
	const usable = {
		x: Math.round(workArea.x + oGap),
		y: Math.round(workArea.y + oGap),
		width: Math.max(100, Math.round(workArea.width - oGap * 2)),
		height: Math.max(100, Math.round(workArea.height - oGap * 2)),
	};

	const active = (tiledRects ?? []).filter(r => r && r.width > 40 && r.height > 40);

	if (active.length === 0) {
		return null;
	}

	// Build candidate free rectangles by subtracting each tiled rect from current free regions.
	let free = [usable];

	for (const occ of active) {
		// Expand occupied rect by innerGap so candidate free zones respect gap cleanly.
		const cut = {
			x: occ.x - iGap,
			y: occ.y - iGap,
			width: occ.width + iGap * 2,
			height: occ.height + iGap * 2,
		};
		const next = [];

		for (const f of free) {
			const hit = rectIntersection(f, cut);

			if (!hit) {
				next.push(f);
				continue;
			}

			// Left slice
			if (hit.x > f.x) {
				next.push({ x: f.x, y: f.y, width: hit.x - f.x, height: f.height });
			}

			// Right slice
			const fRight = rectRight(f);
			const hRight = rectRight(hit);

			if (hRight < fRight) {
				next.push({ x: hRight, y: f.y, width: fRight - hRight, height: f.height });
			}

			// Top slice
			if (hit.y > f.y) {
				next.push({ x: f.x, y: f.y, width: f.width, height: hit.y - f.y });
			}

			// Bottom slice
			const fBottom = rectBottom(f);
			const hBottom = rectBottom(hit);

			if (hBottom < fBottom) {
				next.push({ x: f.x, y: hBottom, width: f.width, height: fBottom - hBottom });
			}
		}

		// Filter out tiny slivers and keep bounded count (max 24 largest regions).
		free = next
			.filter(r => r.width >= 200 && r.height >= 160)
			.sort((a, b) => rectArea(b) - rectArea(a))
			.slice(0, 24);
	}

	if (free.length === 0) {
		return null;
	}

	const best = free[0];
	const minArea = rectArea(usable) * 0.16;

	return rectArea(best) >= minArea ? { ...best, maximize: false } : null;
}

/**
 * Adaptive tiling while holding Shift during drag:
 * If pointer is over a free region, snaps to that free region;
 * otherwise if hovering an existing tiled window, splits that window cleanly in half.
 */
export function detectAdaptiveSnap(pointerX, pointerY, workArea, tiledRects, innerGap = 6, outerGap = 6) {
	const freeRect = computeFreeRect(workArea, tiledRects, innerGap, outerGap);

	if (freeRect && rectContainsPoint(freeRect, pointerX, pointerY)) {
		return { rect: freeRect, splitTarget: null };
	}

	const iGap = Math.max(0, Math.round(innerGap));

	for (const entry of tiledRects ?? []) {
		if (!rectContainsPoint(entry, pointerX, pointerY)) {
			continue;
		}

		const relX = (pointerX - entry.x) / Math.max(1, entry.width);
		const relY = (pointerY - entry.y) / Math.max(1, entry.height);
		const distH = Math.min(relX, 1 - relX);
		const distV = Math.min(relY, 1 - relY);

		if (distH <= distV) {
			const halfW = Math.floor((entry.width - iGap) / 2);

			if (halfW < 180) {
				return null;
			}

			const leftRect = { x: entry.x, y: entry.y, width: halfW, height: entry.height, maximize: false };
			const rightRect = {
				x: entry.x + halfW + iGap,
				y: entry.y,
				width: entry.width - halfW - iGap,
				height: entry.height,
				maximize: false,
			};

			return relX < 0.5
				? { rect: leftRect, splitTarget: { id: entry.id, rect: rightRect } }
				: { rect: rightRect, splitTarget: { id: entry.id, rect: leftRect } };
		}

		const halfH = Math.floor((entry.height - iGap) / 2);

		if (halfH < 140) {
			return null;
		}

		const topRect = { x: entry.x, y: entry.y, width: entry.width, height: halfH, maximize: false };
		const bottomRect = {
			x: entry.x,
			y: entry.y + halfH + iGap,
			width: entry.width,
			height: entry.height - halfH - iGap,
			maximize: false,
		};

		return relY < 0.5
			? { rect: topRect, splitTarget: { id: entry.id, rect: bottomRect } }
			: { rect: bottomRect, splitTarget: { id: entry.id, rect: topRect } };
	}

	return null;
}

/**
 * Computes synchronized geometry updates for tiled neighbors sharing a border with the resized window.
 * Each neighbor entry is `{ id, rect }`. Returns an array of `{ id, rect }` updates.
 */
export function computeSyncedNeighborResize(before, after, neighbors, innerGap = 6, minW = 200, minH = 150) {
	const iGap = Math.max(0, Math.round(innerGap));
	const tol = Math.max(12, iGap + 10);
	const updates = [];

	const dxLeft = after.x - before.x;
	const dxRight = rectRight(after) - rectRight(before);
	const dyTop = after.y - before.y;
	const dyBottom = rectBottom(after) - rectBottom(before);

	for (const n of neighbors ?? []) {
		const r = n.rect;
		let nx = r.x;
		let ny = r.y;
		let nw = r.width;
		let nh = r.height;
		let changed = false;

		const vOverlap = Math.min(rectBottom(before), rectBottom(r)) - Math.max(before.y, r.y) > 20;
		const hOverlap = Math.min(rectRight(before), rectRight(r)) - Math.max(before.x, r.x) > 20;

		// Right edge of resized window touches Left edge of neighbor
		if (dxRight !== 0 && vOverlap && Math.abs((rectRight(before) + iGap) - r.x) <= tol) {
			const nextX = rectRight(after) + iGap;
			const nextW = rectRight(r) - nextX;

			if (nextW >= minW) {
				nx = nextX;
				nw = nextW;
				changed = true;
			}
		}

		// Left edge of resized window touches Right edge of neighbor
		if (dxLeft !== 0 && vOverlap && Math.abs((rectRight(r) + iGap) - before.x) <= tol) {
			const nextW = (after.x - iGap) - r.x;

			if (nextW >= minW) {
				nw = nextW;
				changed = true;
			}
		}

		// Bottom edge of resized window touches Top edge of neighbor
		if (dyBottom !== 0 && hOverlap && Math.abs((rectBottom(before) + iGap) - r.y) <= tol) {
			const nextY = rectBottom(after) + iGap;
			const nextH = rectBottom(r) - nextY;

			if (nextH >= minH) {
				ny = nextY;
				nh = nextH;
				changed = true;
			}
		}

		// Top edge of resized window touches Bottom edge of neighbor
		if (dyTop !== 0 && hOverlap && Math.abs((rectBottom(r) + iGap) - before.y) <= tol) {
			const nextH = (after.y - iGap) - r.y;

			if (nextH >= minH) {
				nh = nextH;
				changed = true;
			}
		}

		if (changed) {
			updates.push({
				id: n.id,
				rect: {
					x: Math.round(nx),
					y: Math.round(ny),
					width: Math.round(nw),
					height: Math.round(nh),
				},
			});
		}
	}

	return updates;
}
