// Pure profile definitions for Focus Mode in Quick Settings.
// Free of any gi:// imports so Node can unit-test it directly.

export const FOCUS_PROFILES = {
	off: {
		id: 'off',
		label: 'Off',
		subtitle: '',
		iconName: 'window-close-symbolic',
		dnd: false,
		hideBadges: false,
		forceFrugal: false,
		timerSec: 0,
	},
	work: {
		id: 'work',
		label: 'Work',
		subtitle: 'DND · Quiet Dock',
		iconName: 'accessories-text-editor-symbolic',
		dnd: true,
		hideBadges: true,
		forceFrugal: false,
		timerSec: 0,
	},
	gaming: {
		id: 'gaming',
		label: 'Gaming',
		subtitle: 'DND · Save GPU',
		iconName: 'input-gaming-symbolic',
		dnd: true,
		hideBadges: true,
		forceFrugal: true,
		timerSec: 0,
	},
	deep: {
		id: 'deep',
		label: 'Deep Focus',
		subtitle: 'DND · 25m Timer',
		iconName: 'alarm-symbolic',
		dnd: true,
		hideBadges: true,
		forceFrugal: false,
		timerSec: 1500,
	},
};

export const FOCUS_ORDER = ['work', 'gaming', 'deep', 'off'];

export function getFocusProfile(id) {
	return FOCUS_PROFILES[id] ?? FOCUS_PROFILES.off;
}
