// Pure viewport-aware layout math for Quick Settings drill-down submenu pages.
// Zero GI imports so Node unit tests can exercise every resolution and edge case directly.

export const COMPACT_WORKAREA_LOGICAL_HEIGHT = 800;
export const SAFE_VERTICAL_MARGIN_LOGICAL = 56;
export const MAX_WORKAREA_RATIO = 0.80;
export const MIN_SCROLL_LOGICAL_HEIGHT = 120;
export const MIN_PAGE_LOGICAL_HEIGHT = 120;

const SCROLL_ROUNDING_TOLERANCE_PX = 2;

/**
 * Computes the adaptive card height, scroll budget, scrollbar need, and compact density
 * for a Quick Settings submenu page in stage pixels.
 *
 * @param {object} params
 * @param {number} [params.workAreaHeight] active monitor workArea height in stage pixels
 * @param {number} [params.scale] stage theme scale factor
 * @param {number} [params.panelChromeHeight] vertical padding/border/margin of `.quick-settings`
 * @param {number} [params.pageVerticalOverhead] vertical padding/border of `.glass-qs-page`
 * @param {number} [params.headerHeight] natural height of the submenu header row
 * @param {number} [params.footerHeight] natural height of the sticky footer container
 * @param {number} [params.contentNaturalHeight] natural height of the scrollable body container
 * @returns {{ compact: boolean, maxPageH: number, maxScrollStagePx: number, maxScrollCssPx: number, needsScroll: boolean, targetPageH: number }}
 */
export function computeQuickPageLayout({
	workAreaHeight,
	scale = 1,
	panelChromeHeight = 0,
	pageVerticalOverhead = 0,
	headerHeight = 0,
	footerHeight = 0,
	contentNaturalHeight = 0,
} = {}) {
	const safeScale = Number.isFinite(scale) && scale > 0 ? Math.max(0.5, scale) : 1;
	const safeWorkH = Number.isFinite(workAreaHeight) && workAreaHeight > 0
		? workAreaHeight
		: 900 * safeScale;
	const safeChromeH = Number.isFinite(panelChromeHeight) && panelChromeHeight > 0
		? panelChromeHeight
		: 0;
	const safePageOverhead = Number.isFinite(pageVerticalOverhead) && pageVerticalOverhead > 0
		? pageVerticalOverhead
		: 0;
	const safeHeaderH = Number.isFinite(headerHeight) && headerHeight > 0 ? headerHeight : 0;
	const safeFooterH = Number.isFinite(footerHeight) && footerHeight > 0 ? footerHeight : 0;
	const natContentH = Number.isFinite(contentNaturalHeight) && contentNaturalHeight > 0
		? Math.ceil(contentNaturalHeight)
		: 0;

	const logicalWorkH = safeWorkH / safeScale;
	const compact = logicalWorkH <= COMPACT_WORKAREA_LOGICAL_HEIGHT;

	const minPagePx = Math.round(MIN_PAGE_LOGICAL_HEIGHT * safeScale);
	const maxOuterCardH = Math.max(
		minPagePx,
		Math.round(Math.min(
			safeWorkH - SAFE_VERTICAL_MARGIN_LOGICAL * safeScale,
			safeWorkH * MAX_WORKAREA_RATIO
		))
	);
	const maxPageH = Math.max(minPagePx, maxOuterCardH - Math.round(safeChromeH));
	const fixedH = safePageOverhead + safeHeaderH + safeFooterH;
	const maxScrollStagePx = Math.max(
		Math.round(MIN_SCROLL_LOGICAL_HEIGHT * safeScale),
		Math.floor(maxPageH - fixedH)
	);

	const needsScroll = natContentH > maxScrollStagePx + SCROLL_ROUNDING_TOLERANCE_PX;
	const scrollHeight = needsScroll ? maxScrollStagePx : natContentH;
	const targetPageH = Math.max(
		minPagePx,
		Math.min(maxPageH, Math.ceil(fixedH + scrollHeight))
	);
	const maxScrollCssPx = Math.max(
		MIN_SCROLL_LOGICAL_HEIGHT,
		Math.floor(maxScrollStagePx / safeScale)
	);

	return {
		compact,
		maxPageH,
		maxScrollStagePx,
		maxScrollCssPx,
		needsScroll,
		targetPageH,
	};
}

/**
 * Splits submenu children (excluding header) into scrollable body, sticky footer,
 * and trailing separator indices to hide when a footer is extracted.
 *
 * @param {Array<{ isSeparator?: boolean, isSection?: boolean, isFooterCandidate?: boolean }>} descriptors
 * @returns {{ bodyIndices: number[], footerIndices: number[], hiddenSepIndices: number[] }}
 */
export function partitionSubmenuChildren(descriptors = []) {
	if (!Array.isArray(descriptors) || descriptors.length === 0) {
		return { bodyIndices: [], footerIndices: [], hiddenSepIndices: [] };
	}

	let lastSepIdx = -1;

	for (let i = 0; i < descriptors.length; i++) {
		if (descriptors[i]?.isSeparator) {
			lastSepIdx = i;
		}
	}

	let extractFooter = false;

	if (lastSepIdx >= 0) {
		const hasSectionBefore = descriptors.slice(0, lastSepIdx).some(item => Boolean(item?.isSection));
		const after = descriptors.slice(lastSepIdx + 1);

		if (
			hasSectionBefore
			&& after.length >= 1
			&& after.length <= 2
			&& after.every(item =>
				Boolean(item?.isFooterCandidate)
				&& !item?.isSection
				&& !item?.isSeparator
			)
		) {
			extractFooter = true;
		}
	}

	const bodyIndices = [];
	const footerIndices = [];
	const hiddenSepIndices = [];

	for (let i = 0; i < descriptors.length; i++) {
		if (extractFooter && i === lastSepIdx) {
			hiddenSepIndices.push(i);
		} else if (extractFooter && i > lastSepIdx) {
			footerIndices.push(i);
		} else {
			bodyIndices.push(i);
		}
	}

	return { bodyIndices, footerIndices, hiddenSepIndices };
}
