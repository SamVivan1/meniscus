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
