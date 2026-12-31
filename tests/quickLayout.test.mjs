import assert from 'node:assert/strict';
import test from 'node:test';

import {
	computeQuickPageLayout,
	partitionSubmenuChildren,
} from '../src/extension/quickLayout.js';

test('computeQuickPageLayout fits moderate content on 1080p and 1440p without the old 360px cap', () => {
	const fhd = computeQuickPageLayout({
		workAreaHeight: 1048,
		scale: 1,
		panelChromeHeight: 56,
		pageVerticalOverhead: 4,
		headerHeight: 44,
		footerHeight: 42,
		contentNaturalHeight: 450,
	});

	assert.equal(fhd.compact, false);
	assert.equal(fhd.needsScroll, false);
	assert.ok(fhd.maxScrollCssPx > 360, `expected > 360px budget on 1080p, got ${fhd.maxScrollCssPx}`);
	assert.equal(fhd.targetPageH, 4 + 44 + 42 + 450);

	const qhd = computeQuickPageLayout({
		workAreaHeight: 1408,
		scale: 1,
		panelChromeHeight: 56,
		pageVerticalOverhead: 4,
		headerHeight: 44,
		footerHeight: 42,
		contentNaturalHeight: 700,
	});

	assert.equal(qhd.compact, false);
	assert.equal(qhd.needsScroll, false);
	assert.equal(qhd.targetPageH, 4 + 44 + 42 + 700);
});

test('computeQuickPageLayout scales accurately on HiDPI fractional scale (1920x1200 @1.25x)', () => {
	const layout = computeQuickPageLayout({
		workAreaHeight: 1160,
		scale: 1.25,
		panelChromeHeight: 70,
		pageVerticalOverhead: 5,
		headerHeight: 55,
		footerHeight: 52,
		contentNaturalHeight: 620,
	});

	assert.equal(layout.compact, false);
	assert.equal(layout.needsScroll, false);
	assert.equal(layout.maxScrollCssPx, Math.floor(layout.maxScrollStagePx / 1.25));
	assert.equal(layout.targetPageH, 5 + 55 + 52 + 620);

	const overflow = computeQuickPageLayout({
		workAreaHeight: 1160,
		scale: 1.25,
		panelChromeHeight: 70,
		pageVerticalOverhead: 5,
		headerHeight: 55,
		footerHeight: 52,
		contentNaturalHeight: 1400,
	});

	assert.equal(overflow.needsScroll, true);
	assert.equal(overflow.targetPageH, overflow.maxPageH);
});

test('computeQuickPageLayout enables compact mode and clamps overflow on short 768p screens', () => {
	const fits = computeQuickPageLayout({
		workAreaHeight: 736,
		scale: 1,
		panelChromeHeight: 56,
		pageVerticalOverhead: 4,
		headerHeight: 40,
		footerHeight: 38,
		contentNaturalHeight: 380,
	});

	assert.equal(fits.compact, true);
	assert.equal(fits.needsScroll, false);
	assert.equal(fits.targetPageH, 4 + 40 + 38 + 380);

	const tall = computeQuickPageLayout({
		workAreaHeight: 736,
		scale: 1,
		panelChromeHeight: 56,
		pageVerticalOverhead: 4,
		headerHeight: 40,
		footerHeight: 38,
		contentNaturalHeight: 900,
	});

	assert.equal(tall.compact, true);
	assert.equal(tall.needsScroll, true);
	assert.ok(tall.targetPageH <= tall.maxPageH);
});

test('computeQuickPageLayout shrinks short subpages (Option A) and handles invalid inputs', () => {
	const focus = computeQuickPageLayout({
		workAreaHeight: 1048,
		scale: 1,
		panelChromeHeight: 56,
		pageVerticalOverhead: 4,
		headerHeight: 44,
		footerHeight: 0,
		contentNaturalHeight: 210,
	});

	assert.equal(focus.needsScroll, false);
	assert.equal(focus.targetPageH, 4 + 44 + 210);
	assert.ok(focus.targetPageH < 300);

	const fallback = computeQuickPageLayout({
		workAreaHeight: NaN,
		scale: -2,
		contentNaturalHeight: -10,
	});

	assert.equal(fallback.compact, false);
	assert.equal(fallback.needsScroll, false);
	assert.equal(fallback.targetPageH, 120);
});

test('computeQuickPageLayout tolerates 2px subpixel rounding before showing a scrollbar', () => {
	const base = computeQuickPageLayout({
		workAreaHeight: 1000,
		scale: 1,
		panelChromeHeight: 50,
		pageVerticalOverhead: 4,
		headerHeight: 40,
		footerHeight: 40,
		contentNaturalHeight: 100,
	});

	const withinTolerance = computeQuickPageLayout({
		workAreaHeight: 1000,
		scale: 1,
		panelChromeHeight: 50,
		pageVerticalOverhead: 4,
		headerHeight: 40,
		footerHeight: 40,
		contentNaturalHeight: base.maxScrollStagePx + 2,
	});

	assert.equal(withinTolerance.needsScroll, false);

	const beyondTolerance = computeQuickPageLayout({
		workAreaHeight: 1000,
		scale: 1,
		panelChromeHeight: 50,
		pageVerticalOverhead: 4,
		headerHeight: 40,
		footerHeight: 40,
		contentNaturalHeight: base.maxScrollStagePx + 3,
	});

	assert.equal(beyondTolerance.needsScroll, true);
});

test('partitionSubmenuChildren extracts sticky footer only after section cards', () => {
	// Sound Output / Wi-Fi / Bluetooth: [label, section, label, section, sep, footerItem]
	const sound = partitionSubmenuChildren([
		{ isSeparator: false, isSection: false, isFooterCandidate: false },
		{ isSeparator: false, isSection: true, isFooterCandidate: false },
		{ isSeparator: false, isSection: false, isFooterCandidate: false },
		{ isSeparator: false, isSection: true, isFooterCandidate: false },
		{ isSeparator: true, isSection: false, isFooterCandidate: false },
		{ isSeparator: false, isSection: false, isFooterCandidate: true },
	]);

	assert.deepEqual(sound.bodyIndices, [0, 1, 2, 3]);
	assert.deepEqual(sound.hiddenSepIndices, [4]);
	assert.deepEqual(sound.footerIndices, [5]);

	// Focus Mode: [section]
	const focus = partitionSubmenuChildren([
		{ isSeparator: false, isSection: true, isFooterCandidate: false },
	]);

	assert.deepEqual(focus.bodyIndices, [0]);
	assert.deepEqual(focus.hiddenSepIndices, []);
	assert.deepEqual(focus.footerIndices, []);

	// Power Off menu: no sections, must NOT extract Log Out / Power Off items as a footer.
	const power = partitionSubmenuChildren([
		{ isSeparator: false, isSection: false, isFooterCandidate: true },
		{ isSeparator: false, isSection: false, isFooterCandidate: true },
		{ isSeparator: true, isSection: false, isFooterCandidate: false },
		{ isSeparator: false, isSection: false, isFooterCandidate: true },
		{ isSeparator: false, isSection: false, isFooterCandidate: true },
	]);

	assert.deepEqual(power.bodyIndices, [0, 1, 2, 3, 4]);
	assert.deepEqual(power.hiddenSepIndices, []);
	assert.deepEqual(power.footerIndices, []);
});
