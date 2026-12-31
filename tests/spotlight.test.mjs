import assert from 'node:assert/strict';
import test from 'node:test';

import {
	ClipboardStore,
	FrecencyStore,
	PREFIX_PRESETS,
	buildWebSearch,
	canonicalizeAccelerator,
	detectDirectUrl,
	evaluateColor,
	evaluateDateTime,
	evaluateMath,
	evaluateUnitConversion,
	expandSnippet,
	findPrefixConflicts,
	findShortcutConflict,
	fuzzyMatch,
	imageExtForMime,
	isImagePath,
	normalizeAccelerator,
	parseClipboardUriList,
	parsePrefixEntries,
	parseQuery,
	parseSnippets,
	previewStats,
	rankAndGroup,
	resolvePrefixes,
	scoreEntry,
	searchEmojis,
	serializePrefixEntries,
} from '../src/extension/spotlightData.js';

test('fuzzyMatch rewards exact, prefix, boundary, and rejects non-matches', () => {
	const exact = fuzzyMatch('firefox', 'Firefox');
	const prefix = fuzzyMatch('fire', 'Firefox');
	const subseq = fuzzyMatch('fx', 'Firefox');

	assert.ok(exact && prefix && subseq);
	assert.ok(exact.score > prefix.score);
	assert.ok(prefix.score > subseq.score);
	assert.equal(fuzzyMatch('zzz', 'Firefox'), null);

	const boundary = fuzzyMatch('code', 'Visual Studio Code');
	const midword = fuzzyMatch('ode', 'Visual Studio Code');

	assert.ok(boundary.score > midword.score);
	assert.ok(scoreEntry('term', { title: 'Ptyxis', keywords: ['terminal', 'console'] }) > 0);
});

test('parseQuery detects all prefixes and web bangs', () => {
	assert.deepEqual(parseQuery('   '), { mode: 'home', text: '', bang: null });
	assert.deepEqual(parseQuery('= 2+2'), { mode: 'calc', text: '2+2', bang: null });
	assert.deepEqual(parseQuery('> lock'), { mode: 'commands', text: 'lock', bang: null });
	assert.deepEqual(parseQuery('~/Downloads'), { mode: 'path', text: '~/Downloads', bang: null });
	assert.deepEqual(parseQuery('/etc/hosts'), { mode: 'path', text: '/etc/hosts', bang: null });
	assert.deepEqual(parseQuery('f report'), { mode: 'files', text: 'report', bang: null });
	assert.deepEqual(parseQuery('cb token'), { mode: 'clipboard', text: 'token', bang: null });
	assert.deepEqual(parseQuery('cb'), { mode: 'clipboard', text: '', bang: null });
	assert.deepEqual(parseQuery('c report.pdf'), { mode: 'clipboard', text: 'report.pdf', bang: null });
	assert.deepEqual(parseQuery('c  my file.png'), { mode: 'clipboard', text: 'my file.png', bang: null });
	assert.deepEqual(parseQuery('c'), { mode: 'all', text: 'c', bang: null });
	assert.deepEqual(parseQuery('w code'), { mode: 'windows', text: 'code', bang: null });
	assert.deepEqual(parseQuery('w '), { mode: 'windows', text: '', bang: null });
	assert.deepEqual(parseQuery('w'), { mode: 'all', text: 'w', bang: null });
	assert.deepEqual(parseQuery('c '), { mode: 'clipboard', text: '', bang: null });
	assert.deepEqual(parseQuery(':fire'), { mode: 'emoji', text: 'fire', bang: null });
	assert.deepEqual(parseQuery('emoji rocket'), { mode: 'emoji', text: 'rocket', bang: null });
	assert.deepEqual(parseQuery('$ htop'), { mode: 'shell', text: 'htop', bang: null });
	assert.deepEqual(parseQuery('!run ls'), { mode: 'shell', text: 'ls', bang: null });
	assert.deepEqual(parseQuery('; standup'), { mode: 'snippets', text: 'standup', bang: null });
	assert.deepEqual(parseQuery('s iso'), { mode: 'snippets', text: 'iso', bang: null });
	assert.deepEqual(parseQuery('? meniscus'), { mode: 'web', text: 'meniscus', bang: null });
	assert.deepEqual(parseQuery('!gh meniscus'), { mode: 'web', text: 'meniscus', bang: 'gh' });
	assert.deepEqual(parseQuery('firefox'), { mode: 'all', text: 'firefox', bang: null });
});

test('evaluateMath safely computes arithmetic, functions, percentages, and bases', () => {
	assert.equal(evaluateMath('2 + 3 * 4').formatted, '14');
	assert.equal(evaluateMath('(2 + 3) * 4').formatted, '20');
	assert.equal(evaluateMath('2^10').formatted, '1024');
	assert.equal(evaluateMath('2**8').formatted, '256');
	assert.equal(evaluateMath('5!').formatted, '120');
	assert.equal(evaluateMath('171!'), null);
	assert.equal(evaluateMath('sqrt(144)').formatted, '12');
	assert.equal(evaluateMath('20% of 450').formatted, '90');
	assert.equal(evaluateMath('200 + 15%').formatted, '230');
	assert.equal(evaluateMath('200 - 10%').formatted, '180');
	assert.equal(evaluateMath('0xff').formatted, '255');
	assert.equal(evaluateMath('0b1010 + 0o7').formatted, '17');
	assert.equal(evaluateMath('255 to hex').formatted, '0xFF');
	assert.equal(evaluateMath('42 to bin').formatted, '0b101010');
	assert.equal(evaluateMath('493 to oct').formatted, '0o755');
	assert.equal(evaluateMath('0xff to dec').formatted, '255');
	assert.equal(evaluateMath('3(4+5)').formatted, '27');
	assert.ok(Math.abs(evaluateMath('2pi').value - Math.PI * 2) < 1e-9);
	assert.equal(evaluateMath('2026'), null);
	assert.equal(evaluateMath('2026', true).formatted, '2026');
	assert.equal(evaluateMath('1 / 0'), null);
	assert.equal(evaluateMath('alert(1)'), null);
});

test('evaluateUnitConversion handles length, temp, data, mass, time, and speed', () => {
	const km = evaluateUnitConversion('10 km to mi');

	assert.ok(km && Math.abs(km.value - 6.21371192) < 1e-4);
	assert.equal(km.category, 'Length');

	const temp = evaluateUnitConversion('72f c');

	assert.ok(temp && Math.abs(temp.value - 22.2222) < 0.01);
	assert.equal(temp.toLabel, '°C');

	const data = evaluateUnitConversion('1 gib to mib');

	assert.equal(data.formatted, '1024 MiB');
	assert.equal(evaluateUnitConversion('2 hr to min').formatted, '120 min');
	assert.equal(evaluateUnitConversion('100 kph to mph').category, 'Speed');
	assert.equal(evaluateUnitConversion('5 kg to km'), null);
});

test('evaluateColor parses HEX, RGB, and HSL', () => {
	const fromShort = evaluateColor('#f0a');

	assert.equal(fromShort.hex, '#FF00AA');
	assert.equal(fromShort.rgb, 'rgb(255, 0, 170)');

	const fromRgb = evaluateColor('rgb(52, 211, 153)');

	assert.equal(fromRgb.hex, '#34D399');
	assert.ok(fromRgb.hsl.startsWith('hsl('));

	const fromHsl = evaluateColor('hsl(0, 100%, 50%)');

	assert.equal(fromHsl.hex, '#FF0000');
	assert.equal(evaluateColor('rgb(300, 0, 0)'), null);
});

test('evaluateDateTime handles keywords and epoch timestamps', () => {
	const fixed = new Date('2026-12-30T00:00:00.000Z');

	assert.equal(evaluateDateTime('iso', fixed).copyValue, '2026-12-30T00:00:00.000Z');
	assert.equal(evaluateDateTime('unix', fixed).copyValue, String(Math.floor(fixed.getTime() / 1000)));
	assert.equal(evaluateDateTime('date', fixed).copyValue, '2026-12-30');
	assert.ok(evaluateDateTime('unix 1700000000').copyValue.startsWith('2023-11-14T'));
	assert.equal(evaluateDateTime('random'), null);
});

test('searchEmojis, detectDirectUrl, and buildWebSearch work accurately', () => {
	const fire = searchEmojis('fire');

	assert.ok(fire.some(e => e.char === '🔥'));
	assert.ok(searchEmojis('arrow').length >= 3);

	assert.equal(detectDirectUrl('https://github.com/SamVivan1'), 'https://github.com/SamVivan1');
	assert.equal(detectDirectUrl('localhost:3000'), 'http://localhost:3000');
	assert.equal(detectDirectUrl('example.com/docs'), 'https://example.com/docs');
	assert.equal(detectDirectUrl('hello world'), null);

	const gh = buildWebSearch('meniscus', 'google', 'gh');

	assert.equal(gh.url, 'https://github.com/search?q=meniscus');
	assert.equal(buildWebSearch('glass', 'duckduckgo').url, 'https://duckduckgo.com/?q=glass');
});

test('ClipboardStore deduplicates, preserves pins, evicts unpinned, and searches', () => {
	const store = new ClipboardStore(10);

	for (let i = 0; i < 12; i++) {
		store.add(`entry-${i}`, 1000 + i);
	}

	assert.equal(store.items.length, 10);
	assert.equal(store.items[0].text, 'entry-11');

	const target = store.items.find(item => item.text === 'entry-2');

	store.togglePin(target.id);
	assert.equal(store.add('entry-2', 2000).pinned, true);
	assert.equal(store.items[0].text, 'entry-2');

	for (let i = 0; i < 10; i++) {
		store.add(`new-${i}`, 3000 + i);
	}

	assert.ok(store.items.some(item => item.text === 'entry-2'));
	assert.equal(store.search('entry-2').length, 1);

	store.clearUnpinned();
	assert.equal(store.items.length, 1);
	assert.deepEqual(previewStats('hello\nworld'), { chars: 11, lines: 2, summary: 'hello world' });
});

test('parseClipboardUriList and ClipboardStore support files and images with onRemove', () => {
	const gnomeCopied = parseClipboardUriList(
		'cut\nfile:///home/user/Documents/My%20Report.pdf\nfile:///home/user/Pictures/cat.png\n'
	);

	assert.equal(gnomeCopied.operation, 'cut');
	assert.deepEqual(gnomeCopied.names, ['My Report.pdf', 'cat.png']);
	assert.deepEqual(gnomeCopied.paths, ['/home/user/Documents/My Report.pdf', '/home/user/Pictures/cat.png']);

	const uriList = parseClipboardUriList('# comment\nfile:///tmp/notes.txt\nfile:///tmp/notes.txt\n');

	assert.equal(uriList.operation, 'copy');
	assert.deepEqual(uriList.names, ['notes.txt']);
	assert.equal(imageExtForMime('image/jpeg'), 'jpg');
	assert.equal(isImagePath('/tmp/photo.WEBP'), true);
	assert.equal(isImagePath('/tmp/archive.zip'), false);

	const removed = [];
	const store = new ClipboardStore(10, { onRemove: entry => removed.push(entry.id) });

	store.add('plain note', 100);
	const fileEntry = store.addEntry({
		kind: 'files',
		uris: gnomeCopied.uris,
		paths: gnomeCopied.paths,
		names: gnomeCopied.names,
		operation: gnomeCopied.operation,
	}, 200);
	const imgEntry = store.addEntry({
		kind: 'image',
		key: 'image:abc123',
		mime: 'image/png',
		filePath: '/tmp/cache/abc123.png',
		byteLength: 2048,
		name: 'Image PNG · 01:30:00',
	}, 300);

	assert.equal(store.search('Report')[0].id, fileEntry.id);
	assert.equal(store.search('cat.png')[0].id, fileEntry.id);
	assert.equal(store.search('png')[0].id, imgEntry.id);
	assert.equal(store.search('image')[0].id, imgEntry.id);

	// Deduplicating same image key refreshes timestamp instead of adding duplicate.
	assert.equal(store.addEntry({
		kind: 'image',
		key: 'image:abc123',
		mime: 'image/png',
		filePath: '/tmp/cache/abc123.png',
		byteLength: 2048,
	}, 400).id, imgEntry.id);
	assert.equal(store.items.length, 3);

	store.remove(imgEntry.id);
	assert.deepEqual(removed, [imgEntry.id]);

	store.togglePin(fileEntry.id);
	store.clearAll();
	assert.equal(store.items.length, 0);
	assert.equal(removed.length, 3);
});

test('parseSnippets, expandSnippet, FrecencyStore, and rankAndGroup behave cleanly', () => {
	const parsed = parseSnippets(['hi::Hello {clipboard}', 'bad-entry', 'iso::{iso}']);

	assert.equal(parsed.length, 2);
	const fixed = new Date('2026-12-30T10:20:30.000Z');

	assert.equal(expandSnippet('Hi {clipboard} on {date}', { now: fixed, clipboard: 'Sam' }), 'Hi Sam on 2026-12-30');
	assert.equal(expandSnippet('{iso}', { now: fixed }), '2026-12-30T10:20:30.000Z');

	const frecency = new FrecencyStore();

	frecency.record('app:firefox', 1000);
	frecency.record('app:firefox', 2000);
	const bonus = frecency.bonus('app:firefox', 3000);

	assert.ok(bonus > 80);

	const restored = new FrecencyStore();

	restored.fromJSON(frecency.toJSON());
	assert.equal(restored.bonus('app:firefox', 3000), bonus);

	const grouped = rankAndGroup([
		{ id: '1', section: 'Applications', score: 900, title: 'Firefox' },
		{ id: '1', section: 'Applications', score: 800, title: 'Firefox dup' },
		{ id: '2', section: 'Commands', score: 500, title: 'Lock' },
		{ id: '3', section: 'Applications', score: 400, title: 'Files' },
	], 10, 'all');

	assert.equal(grouped.items.length, 3);
	assert.equal(grouped.groups[0].title, 'Top Hit');
	assert.equal(grouped.groups[0].items[0].id, '1');
});

test('accelerator normalization, canonicalization, and conflict detection work', () => {
	assert.equal(normalizeAccelerator('<Ctrl>Space'), '<control>space');
	assert.equal(normalizeAccelerator('<Primary>space'), '<control>space');
	assert.equal(normalizeAccelerator('<Shift><Super>Space'), '<super><shift>space');
	assert.equal(canonicalizeAccelerator('<Ctrl>space'), '<Control>space');
	assert.equal(canonicalizeAccelerator('<shift><alt>f2'), '<Alt><Shift>f2');
	assert.equal(canonicalizeAccelerator(''), '');

	const systemBindings = [
		{ label: 'Vicinae', bindings: ['<Alt>space'] },
		{ label: 'switch-input-source', bindings: ['<Super>space', 'XF86Keyboard'] },
	];

	assert.equal(findShortcutConflict('<alt>Space', systemBindings), 'Vicinae');
	assert.equal(findShortcutConflict('<Super>space', systemBindings), 'switch-input-source');
	assert.equal(findShortcutConflict('<Control>space', systemBindings), null);
});

test('prefix presets, custom prefix parsing, conflict detection, and Alias + Space behavior work', () => {
	const single = resolvePrefixes('single');

	assert.equal(single.clipboard, 'c');
	assert.equal(single.files, 'f');
	assert.equal(single.emoji, 'e');
	assert.equal(single.web, 'g');
	assert.deepEqual(parseQuery('e fire', single), { mode: 'emoji', text: 'fire', bang: null });
	assert.deepEqual(parseQuery('e ', single), { mode: 'emoji', text: '', bang: null });
	assert.deepEqual(parseQuery('e', single), { mode: 'all', text: 'e', bang: null });
	assert.deepEqual(parseQuery('g meniscus', single), { mode: 'web', text: 'meniscus', bang: null });
	assert.deepEqual(parseQuery('c  report.pdf', single), { mode: 'clipboard', text: 'report.pdf', bang: null });

	const customEntries = serializePrefixEntries({
		...PREFIX_PRESETS.classic.prefixes,
		clipboard: 'x',
		files: 'x',
	});
	const custom = resolvePrefixes('custom', customEntries);

	assert.equal(custom.clipboard, 'x');
	assert.equal(custom.files, 'x');
	assert.equal(parsePrefixEntries(customEntries).clipboard, 'x');
	assert.deepEqual(parseQuery('x foto.png', custom), { mode: 'clipboard', text: 'foto.png', bang: null });

	const conflicts = findPrefixConflicts(custom);

	assert.equal(conflicts.length, 1);
	assert.equal(conflicts[0].prefix, 'x');
	assert.deepEqual(conflicts[0].modes, ['clipboard', 'files']);
});
