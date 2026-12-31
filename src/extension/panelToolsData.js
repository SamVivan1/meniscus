// Pure helpers for Top Bar Bartender auto-collapse and Panel Scroll Gestures.
// Free of any gi:// imports so Node can unit-test it directly.

export const PROTECTED_ROLES = new Set([
	'activities',
	'appMenu',
	'dateMenu',
	'quickSettings',
	'a11y',
	'dwellClick',
	'keyboard',
	'screenRecording',
	'screenSharing',
	'glass-surfaces-logo',
	'glass-surfaces-media',
	'glass-surfaces-tray',
	'glass-surfaces-vitals',
	'glass-surfaces-bartender',
	'glass-surfaces-spotlight',
]);

/** Returns true only for third-party right-box status area roles safe to collapse. */
export function isCollapsibleRole(role) {
	return typeof role === 'string' && role.length > 0 && !PROTECTED_ROLES.has(role);
}

/** Returns true only when a status area indicator is both collapsible and actually visible. */
export function isCollapsibleIndicator({ role, indicatorVisible, containerVisible, alreadyManaged = false }) {
	if (!isCollapsibleRole(role)) {
		return false;
	}

	if (indicatorVisible === false) {
		return false;
	}

	if (!alreadyManaged && containerVisible === false) {
		return false;
	}

	return true;
}

/** Maps a pointer X coordinate along the top bar into left, center, or right gesture zone. */
export function scrollZone(x, panelX = 0, panelWidth = 1000) {
	if (!Number.isFinite(panelWidth) || panelWidth <= 0) {
		return 'center';
	}

	const ratio = Math.max(0, Math.min(1, (x - panelX) / panelWidth));

	if (ratio < 0.30) {
		return 'left';
	}

	if (ratio <= 0.70) {
		return 'center';
	}

	return 'right';
}

/** Applies a discrete step delta and clamps cleanly within [min, max]. */
export function clampStep(current, deltaSteps, stepSize = 0.05, min = 0, max = 1) {
	const base = Number.isFinite(current) ? current : 0;
	const next = base + (Number(deltaSteps) || 0) * stepSize;
	const clamped = Math.max(min, Math.min(max, next));

	return Math.round(clamped * 10000) / 10000;
}

/** Maps a Clutter scroll direction label to a workspace navigation delta. */
export function workspaceDirection(directionName) {
	if (directionName === 'up' || directionName === 'left') {
		return -1;
	}

	if (directionName === 'down' || directionName === 'right') {
		return 1;
	}

	return 0;
}

/**
 * Computes staggered progress for an icon revealed inside the unified Bartender pill.
 * `local` may slightly overshoot 1.0 for a liquid spring pop; `clamped` stays in [0, 1] for opacity.
 */
export function bartenderItemProgress(progress, index, count) {
	const p = Math.max(0, Number.isFinite(progress) ? progress : 0);
	const total = Math.max(1, Math.floor(count) || 1);
	const idx = Math.max(0, Math.min(total - 1, Math.floor(index) || 0));
	const step = total > 1 ? Math.min(0.1, 0.3 / (total - 1)) : 0;
	const start = idx * step;
	const span = Math.max(0.45, 1 - start);
	const local = Math.max(0, Math.min(1.12, (p - start) / span));
	const clamped = Math.max(0, Math.min(1, local));

	return { local, clamped };
}

/**
 * Interpolates a unified right-anchored glass pill from the collapsed chevron width
 * out to the full union of the anchor and its contiguous revealed items.
 * Returns { centerX, centerY, halfW, halfH, anchorOffsetX }.
 */
export function mergePillRects(anchorRect, itemRects, progress) {
	const p = Math.max(0, Math.min(1.12, Number.isFinite(progress) ? progress : 0));
	const ax1 = anchorRect.x1;
	const ax2 = anchorRect.x2;
	const ay1 = anchorRect.y1;
	const ay2 = anchorRect.y2;
	const anchorW = Math.max(0, ax2 - ax1);

	let ux1 = ax1;
	let ux2 = ax2;
	let uy1 = ay1;
	let uy2 = ay2;

	for (const rect of itemRects) {
		if (!rect) {
			continue;
		}

		ux1 = Math.min(ux1, rect.x1);
		ux2 = Math.max(ux2, rect.x2);
		uy1 = Math.min(uy1, rect.y1);
		uy2 = Math.max(uy2, rect.y2);
	}

	const collapsedX1 = ux2 - anchorW;
	const x1 = collapsedX1 + (ux1 - collapsedX1) * p;
	const x2 = ux2;
	const clampedP = Math.max(0, Math.min(1, p));
	const anchorOffsetX = (collapsedX1 - ax1) * (1 - clampedP);

	return {
		centerX: (x1 + x2) / 2,
		centerY: (uy1 + uy2) / 2,
		halfW: Math.max(anchorW / 2, (x2 - x1) / 2),
		halfH: Math.max(0, (uy2 - uy1) / 2),
		anchorOffsetX,
	};
}
