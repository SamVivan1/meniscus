// Pure data & parsing helpers for Meniscus Spotlight (Liquid Glass launcher).
// Free of any gi:// imports so Node can unit-test it directly.

export const MAX_CLIPBOARD_CHARS = 32768;
export const MAX_FRECENCY_ENTRIES = 200;

export const MODE_LABELS = {
	home: 'Spotlight',
	all: 'All',
	calc: 'Calculator',
	commands: 'Commands',
	files: 'Files',
	path: 'Browse',
	clipboard: 'Clipboard',
	windows: 'Windows',
	emoji: 'Emoji',
	shell: 'Shell',
	snippets: 'Snippets',
	web: 'Web',
};

export const SECTION_ORDER = [
	'Top Hit',
	'Calculator',
	'Converter',
	'Color',
	'Date & Time',
	'Applications',
	'Open Windows',
	'Commands',
	'Files & Folders',
	'Clipboard',
	'Snippets',
	'Emoji',
	'Shell',
	'Web',
];

export const WEB_ENGINES = {
	google: { name: 'Google', url: q => `https://www.google.com/search?q=${encodeURIComponent(q)}`, icon: 'web-browser-symbolic' },
	duckduckgo: { name: 'DuckDuckGo', url: q => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`, icon: 'web-browser-symbolic' },
	bing: { name: 'Bing', url: q => `https://www.bing.com/search?q=${encodeURIComponent(q)}`, icon: 'web-browser-symbolic' },
	brave: { name: 'Brave Search', url: q => `https://search.brave.com/search?q=${encodeURIComponent(q)}`, icon: 'web-browser-symbolic' },
	kagi: { name: 'Kagi', url: q => `https://kagi.com/search?q=${encodeURIComponent(q)}`, icon: 'web-browser-symbolic' },
};

export const WEB_BANGS = {
	g: { name: 'Google', url: q => `https://www.google.com/search?q=${encodeURIComponent(q)}` },
	ddg: { name: 'DuckDuckGo', url: q => `https://duckduckgo.com/?q=${encodeURIComponent(q)}` },
	gh: { name: 'GitHub', url: q => `https://github.com/search?q=${encodeURIComponent(q)}` },
	yt: { name: 'YouTube', url: q => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}` },
	w: { name: 'Wikipedia', url: q => `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(q)}` },
	mdn: { name: 'MDN', url: q => `https://developer.mozilla.org/en-US/search?q=${encodeURIComponent(q)}` },
	npm: { name: 'npm', url: q => `https://www.npmjs.com/search?q=${encodeURIComponent(q)}` },
	so: { name: 'Stack Overflow', url: q => `https://stackoverflow.com/search?q=${encodeURIComponent(q)}` },
	tr: { name: 'Google Translate', url: q => `https://translate.google.com/?sl=auto&tl=en&text=${encodeURIComponent(q)}` },
	maps: { name: 'Google Maps', url: q => `https://www.google.com/maps/search/${encodeURIComponent(q)}` },
};

const WORD_BREAK = /[\s\-_./:()[\]{}]/;

/**
 * Case-insensitive fuzzy matcher rewarding exact match, prefix, word boundaries,
 * consecutive characters, and early match positions.
 */
export function fuzzyMatch(query, target) {
	if (typeof query !== 'string' || typeof target !== 'string') {
		return null;
	}

	const q = query.trim().toLowerCase();

	if (!q) {
		return { score: 0, matches: [] };
	}

	const t = target.toLowerCase();

	if (!t) {
		return null;
	}

	if (t === q) {
		return { score: 1000, matches: Array.from({ length: t.length }, (_, i) => i) };
	}

	if (t.startsWith(q)) {
		return {
			score: 760 - Math.min(80, t.length - q.length),
			matches: Array.from({ length: q.length }, (_, i) => i),
		};
	}

	const exactIndex = t.indexOf(q);

	if (exactIndex >= 0) {
		const atBoundary = exactIndex === 0 || WORD_BREAK.test(t[exactIndex - 1]);
		const base = atBoundary ? 620 : 480;

		return {
			score: base - Math.min(80, exactIndex * 2) - Math.min(60, t.length - q.length),
			matches: Array.from({ length: q.length }, (_, i) => exactIndex + i),
		};
	}

	// Subsequence match with greedy boundary preference.
	const matches = [];
	let qi = 0;
	let ti = 0;
	let score = 160;
	let prev = -2;

	while (qi < q.length && ti < t.length) {
		const ch = q[qi];

		if (t[ti] === ch) {
			const isBoundary = ti === 0 || WORD_BREAK.test(t[ti - 1]);
			const isConsecutive = ti === prev + 1;

			if (isConsecutive) {
				score += 22;
			} else if (isBoundary) {
				score += 18;
			} else if (prev >= 0) {
				score -= Math.min(12, ti - prev - 1);
			}

			score -= Math.min(10, Math.floor(ti / 6));
			matches.push(ti);
			prev = ti;
			qi++;
		}

		ti++;
	}

	if (qi !== q.length) {
		return null;
	}

	score -= Math.min(40, Math.max(0, t.length - q.length));
	return { score: Math.max(1, score), matches };
}

/** Scores an entry across primary title and secondary keyword/subtitle fields. */
export function scoreEntry(query, fields = {}) {
	const q = typeof query === 'string' ? query.trim() : '';

	if (!q) {
		return 0;
	}

	let best = 0;
	const primary = fields.title ? fuzzyMatch(q, String(fields.title)) : null;

	if (primary) {
		best = Math.max(best, primary.score);
	}

	const secondaries = [];

	if (fields.subtitle) {
		secondaries.push(String(fields.subtitle));
	}

	if (fields.id) {
		secondaries.push(String(fields.id));
	}

	if (Array.isArray(fields.keywords)) {
		for (const kw of fields.keywords) {
			if (kw) {
				secondaries.push(String(kw));
			}
		}
	}

	for (const text of secondaries) {
		const hit = fuzzyMatch(q, text);

		if (hit) {
			best = Math.max(best, Math.round(hit.score * 0.65));
		}
	}

	return best;
}

/** Parses user input into mode, stripped text, and optional web bang. */
export function parseQuery(raw) {
	const input = typeof raw === 'string' ? raw : '';
	const trimmed = input.trim();

	if (!trimmed) {
		return { mode: 'home', text: '', bang: null };
	}

	if (trimmed.startsWith('=')) {
		return { mode: 'calc', text: trimmed.slice(1).trim(), bang: null };
	}

	if (trimmed.startsWith('>')) {
		return { mode: 'commands', text: trimmed.slice(1).trim(), bang: null };
	}

	if (trimmed.startsWith('$')) {
		return { mode: 'shell', text: trimmed.slice(1).trim(), bang: null };
	}

	if (/^!run(?:\s+|$)/i.test(trimmed)) {
		return { mode: 'shell', text: trimmed.replace(/^!run\s*/i, ''), bang: null };
	}

	if (trimmed.startsWith('/') || trimmed.startsWith('~')) {
		return { mode: 'path', text: trimmed, bang: null };
	}

	if (trimmed.startsWith('?')) {
		return { mode: 'web', text: trimmed.slice(1).trim(), bang: null };
	}

	if (trimmed.startsWith(':')) {
		return { mode: 'emoji', text: trimmed.slice(1).trim(), bang: null };
	}

	if (trimmed.startsWith(';')) {
		return { mode: 'snippets', text: trimmed.slice(1).trim(), bang: null };
	}

	if (/^emoji(?:\s+|$)/i.test(trimmed)) {
		return { mode: 'emoji', text: trimmed.replace(/^emoji\s*/i, ''), bang: null };
	}

	if (/^cb(?:\s+|$)/i.test(trimmed)) {
		return { mode: 'clipboard', text: trimmed.replace(/^cb\s*/i, ''), bang: null };
	}

	if (/^w(?:\s+|$)/i.test(trimmed)) {
		return { mode: 'windows', text: trimmed.replace(/^w\s*/i, ''), bang: null };
	}

	if (/^f\s+/i.test(trimmed)) {
		return { mode: 'files', text: trimmed.replace(/^f\s+/i, ''), bang: null };
	}

	if (/^s\s+/i.test(trimmed)) {
		return { mode: 'snippets', text: trimmed.replace(/^s\s+/i, ''), bang: null };
	}

	const bangMatch = trimmed.match(/^!([a-z]{1,8})(?:\s+(.*))?$/i);

	if (bangMatch) {
		const bang = bangMatch[1].toLowerCase();

		if (Object.hasOwn(WEB_BANGS, bang)) {
			return { mode: 'web', text: (bangMatch[2] ?? '').trim(), bang };
		}
	}

	return { mode: 'all', text: trimmed, bang: null };
}

// ---------------------------------------------------------------------------
// Safe recursive-descent math & programmer calculator (zero eval/Function).
// ---------------------------------------------------------------------------

const MATH_CONSTANTS = {
	pi: Math.PI,
	e: Math.E,
	tau: Math.PI * 2,
	phi: (1 + Math.sqrt(5)) / 2,
};

const MATH_FUNCTIONS = {
	sqrt: { args: 1, fn: x => Math.sqrt(x) },
	cbrt: { args: 1, fn: x => Math.cbrt(x) },
	abs: { args: 1, fn: x => Math.abs(x) },
	round: { args: 1, fn: x => Math.round(x) },
	floor: { args: 1, fn: x => Math.floor(x) },
	ceil: { args: 1, fn: x => Math.ceil(x) },
	sin: { args: 1, fn: x => Math.sin(x) },
	cos: { args: 1, fn: x => Math.cos(x) },
	tan: { args: 1, fn: x => Math.tan(x) },
	asin: { args: 1, fn: x => Math.asin(x) },
	acos: { args: 1, fn: x => Math.acos(x) },
	atan: { args: 1, fn: x => Math.atan(x) },
	log: { args: 1, fn: x => Math.log10(x) },
	log10: { args: 1, fn: x => Math.log10(x) },
	log2: { args: 1, fn: x => Math.log2(x) },
	ln: { args: 1, fn: x => Math.log(x) },
	exp: { args: 1, fn: x => Math.exp(x) },
	min: { args: -1, fn: (...xs) => Math.min(...xs) },
	max: { args: -1, fn: (...xs) => Math.max(...xs) },
	pow: { args: 2, fn: (a, b) => Math.pow(a, b) },
};

function factorial(n) {
	if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n) || n > 170) {
		return NaN;
	}

	let result = 1;

	for (let i = 2; i <= n; i++) {
		result *= i;
	}

	return result;
}

function formatNumber(value) {
	if (!Number.isFinite(value)) {
		return null;
	}

	if (Math.abs(value) < 1e-12) {
		value = 0;
	}

	if (Number.isInteger(value) && Math.abs(value) < 1e15) {
		return String(value);
	}

	if (Math.abs(value) >= 1e12 || (Math.abs(value) > 0 && Math.abs(value) < 1e-6)) {
		return value.toExponential(6).replace(/\.?0+e/, 'e');
	}

	return String(Number(value.toPrecision(12)));
}

function intDetails(value) {
	if (!Number.isInteger(value) || value < 0 || value > 0x7fffffff) {
		return null;
	}

	return {
		dec: String(value),
		hex: `0x${value.toString(16).toUpperCase()}`,
		bin: `0b${value.toString(2)}`,
		oct: `0o${value.toString(8)}`,
	};
}

function tokenizeMath(input) {
	const tokens = [];
	let i = 0;
	let hasBaseLiteral = false;
	let hasOperatorOrFn = false;

	while (i < input.length) {
		const ch = input[i];

		if (/\s/.test(ch)) {
			i++;
			continue;
		}

		// Base literals: 0x.., 0b.., 0o..
		if (ch === '0' && i + 1 < input.length && /[xXbBoO]/.test(input[i + 1])) {
			const prefix = input[i + 1].toLowerCase();
			let j = i + 2;
			const pattern = prefix === 'x' ? /[0-9a-fA-F]/ : prefix === 'b' ? /[01]/ : /[0-7]/;

			while (j < input.length && pattern.test(input[j])) {
				j++;
			}

			if (j === i + 2) {
				return null;
			}

			const radix = prefix === 'x' ? 16 : prefix === 'b' ? 2 : 8;
			const val = parseInt(input.slice(i + 2, j), radix);

			hasBaseLiteral = true;
			tokens.push({ type: 'num', value: val });
			i = j;
			continue;
		}

		// Decimal numbers
		if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < input.length && /[0-9]/.test(input[i + 1]))) {
			let j = i;

			while (j < input.length && /[0-9.]/.test(input[j])) {
				j++;
			}

			if (j < input.length && (input[j] === 'e' || input[j] === 'E')) {
				const expStart = j;

				j++;

				if (j < input.length && (input[j] === '+' || input[j] === '-')) {
					j++;
				}

				let digits = 0;

				while (j < input.length && /[0-9]/.test(input[j])) {
					j++;
					digits++;
				}

				if (digits === 0) {
					j = expStart;
				}
			}

			const raw = input.slice(i, j);
			const val = Number(raw);

			if (!Number.isFinite(val)) {
				return null;
			}

			tokens.push({ type: 'num', value: val });
			i = j;
			continue;
		}

		// Identifiers (functions & constants)
		if (/[a-zA-Z_]/.test(ch)) {
			let j = i;

			while (j < input.length && /[a-zA-Z0-9_]/.test(input[j])) {
				j++;
			}

			const name = input.slice(i, j).toLowerCase();

			if (!Object.hasOwn(MATH_CONSTANTS, name) && !Object.hasOwn(MATH_FUNCTIONS, name)) {
				return null;
			}

			hasOperatorOrFn = true;
			tokens.push({ type: 'id', value: name });
			i = j;
			continue;
		}

		// Exponentiation '**'
		if (ch === '*' && input[i + 1] === '*') {
			hasOperatorOrFn = true;
			tokens.push({ type: 'op', value: '^' });
			i += 2;
			continue;
		}

		if ('+-*/%^!'.includes(ch)) {
			hasOperatorOrFn = true;
			tokens.push({ type: 'op', value: ch });
			i++;
			continue;
		}

		if (ch === '(' || ch === ')' || ch === ',') {
			if (ch === '(') {
				hasOperatorOrFn = true;
			}

			tokens.push({ type: ch, value: ch });
			i++;
			continue;
		}

		return null;
	}

	if (tokens.length === 0) {
		return null;
	}

	// Insert implicit multiplication tokens (e.g. 2pi, 3(4+5), )2, )().
	const expanded = [];

	for (let k = 0; k < tokens.length; k++) {
		const prev = expanded.at(-1);
		const cur = tokens[k];

		if (prev) {
			const prevEndsValue = prev.type === 'num' || prev.type === ')'
				|| (prev.type === 'op' && prev.value === '!')
				|| (prev.type === 'id' && Object.hasOwn(MATH_CONSTANTS, prev.value));
			const curStartsValue = cur.type === 'num' || cur.type === '(' || cur.type === 'id';

			if (prevEndsValue && curStartsValue) {
				hasOperatorOrFn = true;
				expanded.push({ type: 'op', value: '*' });
			}
		}

		expanded.push(cur);
	}

	return { tokens: expanded, hasBaseLiteral, hasOperatorOrFn };
}

function parseMathTokens(tokens) {
	let pos = 0;

	const peek = () => tokens[pos] ?? null;
	const take = () => tokens[pos++] ?? null;

	const parseExpr = () => {
		let left = parseTerm();

		while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
			const op = take().value;
			const right = parseTerm();

			left = op === '+' ? left + right : left - right;
		}

		return left;
	};

	const parseTerm = () => {
		let left = parseUnary();

		while (peek()?.type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
			const op = take().value;
			const right = parseUnary();

			if (op === '*') {
				left *= right;
			} else if (op === '/') {
				if (right === 0) {
					return NaN;
				}

				left /= right;
			} else {
				if (right === 0) {
					return NaN;
				}

				left %= right;
			}
		}

		return left;
	};

	const parseUnary = () => {
		if (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
			const op = take().value;
			const value = parseUnary();

			return op === '-' ? -value : value;
		}

		return parsePower();
	};

	const parsePower = () => {
		const base = parsePostfix();

		if (peek()?.type === 'op' && peek().value === '^') {
			take();
			const exp = parseUnary();

			return Math.pow(base, exp);
		}

		return base;
	};

	const parsePostfix = () => {
		let value = parsePrimary();

		while (peek()?.type === 'op' && peek().value === '!') {
			take();
			value = factorial(value);
		}

		return value;
	};

	const parsePrimary = () => {
		const tok = peek();

		if (!tok) {
			throw new Error('Unexpected end');
		}

		if (tok.type === 'num') {
			take();
			return tok.value;
		}

		if (tok.type === '(') {
			take();
			const value = parseExpr();

			if (take()?.type !== ')') {
				throw new Error('Unclosed parenthesis');
			}

			return value;
		}

		if (tok.type === 'id') {
			take();

			if (Object.hasOwn(MATH_CONSTANTS, tok.value)) {
				return MATH_CONSTANTS[tok.value];
			}

			const spec = MATH_FUNCTIONS[tok.value];

			if (!spec || take()?.type !== '(') {
				throw new Error('Expected function call');
			}

			const args = [];

			if (peek()?.type !== ')') {
				args.push(parseExpr());

				while (peek()?.type === ',') {
					take();
					args.push(parseExpr());
				}
			}

			if (take()?.type !== ')') {
				throw new Error('Unclosed function call');
			}

			if (spec.args >= 0 && args.length !== spec.args) {
				throw new Error('Wrong argument count');
			}

			if (spec.args < 0 && args.length === 0) {
				throw new Error('Missing arguments');
			}

			return spec.fn(...args);
		}

		throw new Error('Unexpected token');
	};

	const value = parseExpr();

	if (pos !== tokens.length) {
		throw new Error('Trailing tokens');
	}

	return value;
}

/**
 * Safely evaluates math expressions, percentage phrases, and programmer base conversions.
 * Returns null for plain single numbers unless explicitMode is true.
 */
export function evaluateMath(raw, explicitMode = false) {
	if (typeof raw !== 'string') {
		return null;
	}

	const input = raw.trim().replaceAll(',', '');

	if (!input) {
		return null;
	}

	// Explicit base conversion: "255 to hex", "0xff to dec", "42 in bin", "493 to oct"
	const baseConv = input.match(/^(.+?)\s+(?:to|in|as)\s+(hex|bin|oct|dec)$/i);

	if (baseConv) {
		const sub = evaluateMath(baseConv[1], true);

		if (!sub || !Number.isInteger(sub.value)) {
			return null;
		}

		const target = baseConv[2].toLowerCase();
		const n = sub.value;
		const neg = n < 0 ? '-' : '';
		const abs = Math.abs(n);
		let formatted = String(n);

		if (target === 'hex') {
			formatted = `${neg}0x${abs.toString(16).toUpperCase()}`;
		} else if (target === 'bin') {
			formatted = `${neg}0b${abs.toString(2)}`;
		} else if (target === 'oct') {
			formatted = `${neg}0o${abs.toString(8)}`;
		}

		return {
			value: n,
			formatted,
			expression: `${baseConv[1].trim()} → ${target}`,
			details: intDetails(n),
		};
	}

	// Percentage phrase: "20% of 450"
	const pctOf = input.match(/^(-?\d+(?:\.\d+)?)\s*%\s+of\s+(.+)$/i);

	if (pctOf) {
		const pct = Number(pctOf[1]);
		const rhs = evaluateMath(pctOf[2], true);

		if (!Number.isFinite(pct) || !rhs) {
			return null;
		}

		const value = (pct / 100) * rhs.value;
		const formatted = formatNumber(value);

		return formatted ? {
			value,
			formatted,
			expression: `${pct}% of ${rhs.formatted}`,
			details: intDetails(value),
		} : null;
	}

	// Percentage add/sub: "200 + 15%", "200 - 10%"
	const pctAddSub = input.match(/^(.+?)\s*([+-])\s*(\d+(?:\.\d+)?)\s*%$/);

	if (pctAddSub) {
		const lhs = evaluateMath(pctAddSub[1], true);
		const pct = Number(pctAddSub[3]);

		if (!lhs || !Number.isFinite(pct)) {
			return null;
		}

		const sign = pctAddSub[2] === '+' ? 1 : -1;
		const value = lhs.value * (1 + (sign * pct) / 100);
		const formatted = formatNumber(value);

		return formatted ? {
			value,
			formatted,
			expression: `${lhs.formatted} ${pctAddSub[2]} ${pct}%`,
			details: intDetails(value),
		} : null;
	}

	// Normalize common unicode math symbols.
	const normalized = input
		.replaceAll('×', '*')
		.replaceAll('÷', '/')
		.replaceAll('−', '-')
		.replaceAll('π', 'pi');

	const tokenized = tokenizeMath(normalized);

	if (!tokenized) {
		return null;
	}

	if (!explicitMode && !tokenized.hasBaseLiteral && !tokenized.hasOperatorOrFn) {
		return null;
	}

	let value;

	try {
		value = parseMathTokens(tokenized.tokens);
	} catch {
		return null;
	}

	const formatted = formatNumber(value);

	if (formatted === null) {
		return null;
	}

	return {
		value,
		formatted,
		expression: input,
		details: intDetails(value),
	};
}

// ---------------------------------------------------------------------------
// Unit Converter
// ---------------------------------------------------------------------------

const UNIT_DEFS = {
	// Length (base: meters)
	mm: { cat: 'Length', label: 'mm', factor: 0.001 },
	cm: { cat: 'Length', label: 'cm', factor: 0.01 },
	m: { cat: 'Length', label: 'm', factor: 1 },
	meter: { cat: 'Length', label: 'm', factor: 1 },
	meters: { cat: 'Length', label: 'm', factor: 1 },
	km: { cat: 'Length', label: 'km', factor: 1000 },
	in: { cat: 'Length', label: 'in', factor: 0.0254 },
	inch: { cat: 'Length', label: 'in', factor: 0.0254 },
	inches: { cat: 'Length', label: 'in', factor: 0.0254 },
	ft: { cat: 'Length', label: 'ft', factor: 0.3048 },
	foot: { cat: 'Length', label: 'ft', factor: 0.3048 },
	feet: { cat: 'Length', label: 'ft', factor: 0.3048 },
	yd: { cat: 'Length', label: 'yd', factor: 0.9144 },
	mi: { cat: 'Length', label: 'mi', factor: 1609.344 },
	mile: { cat: 'Length', label: 'mi', factor: 1609.344 },
	miles: { cat: 'Length', label: 'mi', factor: 1609.344 },

	// Mass (base: grams)
	mg: { cat: 'Mass', label: 'mg', factor: 0.001 },
	g: { cat: 'Mass', label: 'g', factor: 1 },
	kg: { cat: 'Mass', label: 'kg', factor: 1000 },
	oz: { cat: 'Mass', label: 'oz', factor: 28.349523125 },
	lb: { cat: 'Mass', label: 'lb', factor: 453.59237 },
	lbs: { cat: 'Mass', label: 'lb', factor: 453.59237 },

	// Temperature (special)
	c: { cat: 'Temperature', label: '°C', temp: 'c' },
	'°c': { cat: 'Temperature', label: '°C', temp: 'c' },
	celsius: { cat: 'Temperature', label: '°C', temp: 'c' },
	f: { cat: 'Temperature', label: '°F', temp: 'f' },
	'°f': { cat: 'Temperature', label: '°F', temp: 'f' },
	fahrenheit: { cat: 'Temperature', label: '°F', temp: 'f' },
	k: { cat: 'Temperature', label: 'K', temp: 'k' },
	kelvin: { cat: 'Temperature', label: 'K', temp: 'k' },

	// Data (base: bytes)
	b: { cat: 'Data', label: 'B', factor: 1 },
	byte: { cat: 'Data', label: 'B', factor: 1 },
	bytes: { cat: 'Data', label: 'B', factor: 1 },
	kb: { cat: 'Data', label: 'KB', factor: 1000 },
	mb: { cat: 'Data', label: 'MB', factor: 1e6 },
	gb: { cat: 'Data', label: 'GB', factor: 1e9 },
	tb: { cat: 'Data', label: 'TB', factor: 1e12 },
	kib: { cat: 'Data', label: 'KiB', factor: 1024 },
	mib: { cat: 'Data', label: 'MiB', factor: 1024 ** 2 },
	gib: { cat: 'Data', label: 'GiB', factor: 1024 ** 3 },
	tib: { cat: 'Data', label: 'TiB', factor: 1024 ** 4 },

	// Time (base: seconds)
	ms: { cat: 'Time', label: 'ms', factor: 0.001 },
	s: { cat: 'Time', label: 's', factor: 1 },
	sec: { cat: 'Time', label: 's', factor: 1 },
	min: { cat: 'Time', label: 'min', factor: 60 },
	h: { cat: 'Time', label: 'hr', factor: 3600 },
	hr: { cat: 'Time', label: 'hr', factor: 3600 },
	hours: { cat: 'Time', label: 'hr', factor: 3600 },
	d: { cat: 'Time', label: 'day', factor: 86400 },
	day: { cat: 'Time', label: 'day', factor: 86400 },
	days: { cat: 'Time', label: 'day', factor: 86400 },
	wk: { cat: 'Time', label: 'wk', factor: 604800 },
	week: { cat: 'Time', label: 'wk', factor: 604800 },

	// Speed (base: m/s)
	'm/s': { cat: 'Speed', label: 'm/s', factor: 1 },
	'km/h': { cat: 'Speed', label: 'km/h', factor: 1 / 3.6 },
	kph: { cat: 'Speed', label: 'km/h', factor: 1 / 3.6 },
	mph: { cat: 'Speed', label: 'mph', factor: 0.44704 },
	kn: { cat: 'Speed', label: 'kn', factor: 0.514444 },
	knots: { cat: 'Speed', label: 'kn', factor: 0.514444 },

	// Area (base: m²)
	m2: { cat: 'Area', label: 'm²', factor: 1 },
	sqm: { cat: 'Area', label: 'm²', factor: 1 },
	km2: { cat: 'Area', label: 'km²', factor: 1e6 },
	ft2: { cat: 'Area', label: 'ft²', factor: 0.09290304 },
	sqft: { cat: 'Area', label: 'ft²', factor: 0.09290304 },
	acre: { cat: 'Area', label: 'acre', factor: 4046.8564224 },
	ha: { cat: 'Area', label: 'ha', factor: 10000 },

	// Volume (base: ml)
	ml: { cat: 'Volume', label: 'ml', factor: 1 },
	l: { cat: 'Volume', label: 'L', factor: 1000 },
	liter: { cat: 'Volume', label: 'L', factor: 1000 },
	gal: { cat: 'Volume', label: 'gal', factor: 3785.411784 },
	cup: { cat: 'Volume', label: 'cup', factor: 236.5882365 },
	floz: { cat: 'Volume', label: 'fl oz', factor: 29.5735295625 },
};

function convertTemp(value, from, to) {
	let celsius = value;

	if (from === 'f') {
		celsius = (value - 32) * (5 / 9);
	} else if (from === 'k') {
		celsius = value - 273.15;
	}

	if (to === 'f') {
		return celsius * (9 / 5) + 32;
	}

	if (to === 'k') {
		return celsius + 273.15;
	}

	return celsius;
}

/** Converts units from queries like "100 km to mi", "72f in c", or "512 MiB to GB". */
export function evaluateUnitConversion(raw) {
	if (typeof raw !== 'string') {
		return null;
	}

	const trimmed = raw.trim();
	const match = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*(°?[a-zA-Z][a-zA-Z0-9/]*)\s+(?:(?:to|in|as)\s+)?(°?[a-zA-Z][a-zA-Z0-9/]*)$/i);

	if (!match) {
		return null;
	}

	const amount = Number(match[1]);
	const fromDef = UNIT_DEFS[match[2].toLowerCase()];
	const toDef = UNIT_DEFS[match[3].toLowerCase()];

	if (!Number.isFinite(amount) || !fromDef || !toDef || fromDef.cat !== toDef.cat) {
		return null;
	}

	const value = fromDef.cat === 'Temperature'
		? convertTemp(amount, fromDef.temp, toDef.temp)
		: (amount * fromDef.factor) / toDef.factor;
	const numStr = formatNumber(Number(value.toPrecision(8)));

	if (numStr === null) {
		return null;
	}

	return {
		value,
		formatted: `${numStr} ${toDef.label}`,
		expression: `${amount} ${fromDef.label} → ${toDef.label}`,
		fromLabel: fromDef.label,
		toLabel: toDef.label,
		category: fromDef.cat,
	};
}

// ---------------------------------------------------------------------------
// Color Parser & Converter
// ---------------------------------------------------------------------------

function clampByte(n) {
	return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbToHex(r, g, b) {
	return `#${[r, g, b].map(v => clampByte(v).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

function rgbToHsl(r, g, b) {
	const rn = r / 255;
	const gn = g / 255;
	const bn = b / 255;
	const max = Math.max(rn, gn, bn);
	const min = Math.min(rn, gn, bn);
	const l = (max + min) / 2;
	let h = 0;
	let s = 0;

	if (max !== min) {
		const d = max - min;

		s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

		if (max === rn) {
			h = (gn - bn) / d + (gn < bn ? 6 : 0);
		} else if (max === gn) {
			h = (bn - rn) / d + 2;
		} else {
			h = (rn - gn) / d + 4;
		}

		h /= 6;
	}

	return {
		h: Math.round(h * 360),
		s: Math.round(s * 100),
		l: Math.round(l * 100),
	};
}

function hslToRgb(h, s, l) {
	const hn = ((h % 360) + 360) % 360 / 360;
	const sn = Math.max(0, Math.min(100, s)) / 100;
	const ln = Math.max(0, Math.min(100, l)) / 100;

	if (sn === 0) {
		const gray = clampByte(ln * 255);

		return { r: gray, g: gray, b: gray };
	}

	const hue2rgb = (p, q, t) => {
		let tn = t;

		if (tn < 0) {
			tn += 1;
		}

		if (tn > 1) {
			tn -= 1;
		}

		if (tn < 1 / 6) {
			return p + (q - p) * 6 * tn;
		}

		if (tn < 1 / 2) {
			return q;
		}

		if (tn < 2 / 3) {
			return p + (q - p) * (2 / 3 - tn) * 6;
		}

		return p;
	};

	const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
	const p = 2 * ln - q;

	return {
		r: clampByte(hue2rgb(p, q, hn + 1 / 3) * 255),
		g: clampByte(hue2rgb(p, q, hn) * 255),
		b: clampByte(hue2rgb(p, q, hn - 1 / 3) * 255),
	};
}

/** Parses HEX (#RGB / #RRGGBB), rgb(r,g,b), or hsl(h,s%,l%) color literals. */
export function evaluateColor(raw) {
	if (typeof raw !== 'string') {
		return null;
	}

	const trimmed = raw.trim();
	let rgb = null;

	const hexShort = trimmed.match(/^#([0-9a-fA-F]{3})$/);

	if (hexShort) {
		const [r, g, b] = hexShort[1].split('').map(c => parseInt(c + c, 16));

		rgb = { r, g, b };
	}

	const hexFull = trimmed.match(/^#([0-9a-fA-F]{6})$/);

	if (hexFull) {
		const h = hexFull[1];

		rgb = {
			r: parseInt(h.slice(0, 2), 16),
			g: parseInt(h.slice(2, 4), 16),
			b: parseInt(h.slice(4, 6), 16),
		};
	}

	const rgbMatch = trimmed.match(/^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i);

	if (rgbMatch) {
		const r = Number(rgbMatch[1]);
		const g = Number(rgbMatch[2]);
		const b = Number(rgbMatch[3]);

		if (r <= 255 && g <= 255 && b <= 255) {
			rgb = { r, g, b };
		}
	}

	const hslMatch = trimmed.match(/^hsl\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(\d{1,3})%?\s*,\s*(\d{1,3})%?\s*\)$/i);

	if (hslMatch) {
		const h = Number(hslMatch[1]);
		const s = Number(hslMatch[2]);
		const l = Number(hslMatch[3]);

		if (s <= 100 && l <= 100) {
			rgb = hslToRgb(h, s, l);
		}
	}

	if (!rgb) {
		return null;
	}

	const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
	const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
	const rgbStr = `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;
	const hslStr = `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)`;

	return {
		...rgb,
		hex,
		rgb: rgbStr,
		hsl: hslStr,
		cssColor: hex,
	};
}

// ---------------------------------------------------------------------------
// Date / Time Helper
// ---------------------------------------------------------------------------

/** Evaluates date/time/unix keywords and timestamp conversions. */
export function evaluateDateTime(raw, nowDate = new Date()) {
	if (typeof raw !== 'string') {
		return null;
	}

	const trimmed = raw.trim().toLowerCase();

	if (!trimmed) {
		return null;
	}

	const epochMatch = trimmed.match(/^(?:unix|epoch)\s+(\d{9,13})$/);

	if (epochMatch) {
		const num = Number(epochMatch[1]);
		const ms = epochMatch[1].length >= 12 ? num : num * 1000;
		const dt = new Date(ms);

		if (Number.isNaN(dt.getTime())) {
			return null;
		}

		const iso = dt.toISOString();

		return {
			title: dt.toLocaleString(),
			subtitle: `UTC: ${iso}`,
			copyValue: iso,
			details: {
				ISO: iso,
				Local: dt.toLocaleString(),
				Unix: String(Math.floor(ms / 1000)),
			},
		};
	}

	const iso = nowDate.toISOString();
	const unix = String(Math.floor(nowDate.getTime() / 1000));
	const localTime = nowDate.toLocaleTimeString();
	const localDate = nowDate.toLocaleDateString(undefined, {
		weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
	});

	if (trimmed === 'time' || trimmed === 'now') {
		return {
			title: localTime,
			subtitle: localDate,
			copyValue: localTime,
			details: { Local: `${localDate} ${localTime}`, ISO: iso, Unix: unix },
		};
	}

	if (trimmed === 'date' || trimmed === 'today') {
		return {
			title: localDate,
			subtitle: `ISO: ${iso.slice(0, 10)}`,
			copyValue: iso.slice(0, 10),
			details: { Date: localDate, ISO: iso.slice(0, 10), Unix: unix },
		};
	}

	if (trimmed === 'iso' || trimmed === 'utc') {
		return {
			title: iso,
			subtitle: `Local: ${localTime}`,
			copyValue: iso,
			details: { ISO: iso, Local: nowDate.toLocaleString(), Unix: unix },
		};
	}

	if (trimmed === 'unix' || trimmed === 'epoch') {
		return {
			title: unix,
			subtitle: `ISO: ${iso}`,
			copyValue: unix,
			details: { Unix: unix, Milliseconds: String(nowDate.getTime()), ISO: iso },
		};
	}

	return null;
}

// ---------------------------------------------------------------------------
// Emoji & Developer Symbols Catalog
// ---------------------------------------------------------------------------

export const EMOJI_CATALOG = [
	// Smileys & reactions
	['😀', 'grinning face', 'smile happy'],
	['😂', 'face with tears of joy', 'laugh lol funny'],
	['😍', 'smiling face with heart-eyes', 'love heart crush'],
	['🥰', 'smiling face with hearts', 'love warm adore'],
	['😎', 'smiling face with sunglasses', 'cool chill'],
	['🤔', 'thinking face', 'hmm wonder question'],
	['😅', 'grinning face with sweat', 'phew nervous awkward'],
	['😭', 'loudly crying face', 'sad cry tears'],
	['🥳', 'partying face', 'party celebrate birthday'],
	['😴', 'sleeping face', 'sleep tired zzz'],
	['🤯', 'exploding head', 'mind blown shocked'],
	['🙏', 'folded hands', 'thanks please pray'],
	['👍', 'thumbs up', 'yes ok approve like'],
	['👎', 'thumbs down', 'no dislike reject'],
	['👏', 'clapping hands', 'applause bravo congrats'],
	['🙌', 'raising hands', 'yay hooray celebrate'],
	['🤝', 'handshake', 'deal agree partner'],
	['💪', 'flexed biceps', 'strong power muscle'],
	['👀', 'eyes', 'look watch review'],
	['❤️', 'red heart', 'love like'],
	['💙', 'blue heart', 'love blue'],
	['💜', 'purple heart', 'love purple'],
	['🖤', 'black heart', 'love dark'],
	['💔', 'broken heart', 'sad'],
	// Work, dev & status
	['🔥', 'fire', 'hot lit trending'],
	['🚀', 'rocket', 'launch ship deploy fast'],
	['✅', 'check mark button', 'done ok pass yes'],
	['❌', 'cross mark', 'no fail error wrong'],
	['⚠️', 'warning', 'alert caution danger'],
	['ℹ️', 'information', 'info help'],
	['❓', 'question mark', 'help ask'],
	['💡', 'light bulb', 'idea tip bright'],
	['✨', 'sparkles', 'magic shiny new ai'],
	['⚡', 'high voltage', 'fast lightning energy'],
	['🎉', 'party popper', 'congrats celebrate yay'],
	['🛠️', 'hammer and wrench', 'tools fix build config'],
	['⚙️', 'gear', 'settings preferences'],
	['🐛', 'bug', 'issue error debug'],
	['🔧', 'wrench', 'fix tweak repair'],
	['🔨', 'hammer', 'build make'],
	['📦', 'package', 'box release npm bundle'],
	['🔒', 'locked', 'secure privacy lock'],
	['🔓', 'unlocked', 'open unsecure'],
	['🔑', 'key', 'password auth secret token'],
	['🛡️', 'shield', 'security protect safe'],
	['📁', 'file folder', 'directory path'],
	['📂', 'open file folder', 'browse directory'],
	['📄', 'page facing up', 'file document'],
	['📝', 'memo', 'note write edit'],
	['📌', 'pushpin', 'pin bookmark important'],
	['📎', 'paperclip', 'attach link file'],
	['🔗', 'link', 'url chain'],
	['📅', 'calendar', 'date event schedule'],
	['⏰', 'alarm clock', 'time timer reminder'],
	['⏳', 'hourglass', 'wait loading pending'],
	['🔍', 'magnifying glass', 'search find zoom'],
	['📊', 'bar chart', 'analytics stats graph'],
	['📈', 'chart increasing', 'growth up trend'],
	['📉', 'chart decreasing', 'down drop loss'],
	['💻', 'laptop', 'computer code dev'],
	['🖥️', 'desktop computer', 'pc monitor screen'],
	['📱', 'mobile phone', 'smartphone android ios'],
	['⌨️', 'keyboard', 'type shortcut'],
	['🖱️', 'computer mouse', 'click pointer'],
	['🌐', 'globe with meridians', 'web internet world'],
	['☁️', 'cloud', 'server weather'],
	['💾', 'floppy disk', 'save backup'],
	['🗑️', 'wastebasket', 'trash delete remove'],
	['📬', 'open mailbox', 'mail inbox email'],
	['💬', 'speech balloon', 'chat message comment'],
	['🔔', 'bell', 'notification alert'],
	['🔕', 'bell with slash', 'mute dnd silent'],
	['🎧', 'headphone', 'music audio sound'],
	['🎵', 'musical note', 'song music audio'],
	['🎬', 'clapper board', 'video film movie'],
	['📷', 'camera', 'photo screenshot'],
	['🎨', 'artist palette', 'design color art'],
	['🧪', 'test tube', 'test experiment lab'],
	['🏷️', 'label', 'tag release version'],
	// Nature & lifestyle
	['☀️', 'sun', 'light bright day'],
	['🌙', 'crescent moon', 'night dark sleep'],
	['⭐', 'star', 'favorite rating'],
	['🌈', 'rainbow', 'color pride'],
	['☕', 'hot beverage', 'coffee tea break'],
	['🍕', 'pizza', 'food lunch'],
	['🍔', 'hamburger', 'food burger'],
	['🍣', 'sushi', 'food japanese'],
	['🍺', 'beer mug', 'drink'],
	['🏠', 'house', 'home'],
	['✈️', 'airplane', 'travel flight'],
	['🚗', 'automobile', 'car drive'],
	['⏱️', 'stopwatch', 'timer race'],
	['💯', 'hundred points', '100 perfect score'],
	// Typography & developer symbols
	['✓', 'check mark', 'tick done yes'],
	['✗', 'ballot x', 'cross no fail'],
	['→', 'right arrow', 'next to'],
	['←', 'left arrow', 'back from'],
	['↑', 'up arrow', 'north increase'],
	['↓', 'down arrow', 'south decrease'],
	['↔', 'left right arrow', 'both swap'],
	['↵', 'return symbol', 'enter newline'],
	['⌘', 'command key', 'cmd mac meta super'],
	['⌥', 'option key', 'alt'],
	['⇧', 'shift key', 'shift'],
	['⌃', 'control key', 'ctrl'],
	['°', 'degree sign', 'temp angle celsius'],
	['±', 'plus-minus sign', 'approx tolerance'],
	['×', 'multiplication sign', 'times cross'],
	['÷', 'division sign', 'divide'],
	['∞', 'infinity', 'forever loop'],
	['≈', 'almost equal to', 'approx roughly'],
	['≠', 'not equal to', 'neq diff'],
	['≤', 'less than or equal', 'lte'],
	['≥', 'greater than or equal', 'gte'],
	['•', 'bullet', 'dot list'],
	['…', 'ellipsis', 'dots more'],
	['—', 'em dash', 'dash separator'],
	['–', 'en dash', 'range dash'],
	['©', 'copyright sign', 'legal'],
	['™', 'trade mark', 'legal brand'],
	['®', 'registered sign', 'legal'],
	['€', 'euro sign', 'currency money'],
	['£', 'pound sign', 'currency money'],
	['¥', 'yen sign', 'currency money'],
	['§', 'section sign', 'doc'],
	['λ', 'lambda', 'greek function'],
	['μ', 'mu', 'micro greek'],
	['Δ', 'delta', 'diff change greek'],
	['Ω', 'omega', 'ohm greek'],
];

/** Searches the curated emoji and symbol catalog using fuzzy matching. */
export function searchEmojis(query, limit = 12) {
	const q = typeof query === 'string' ? query.trim() : '';

	if (!q) {
		return EMOJI_CATALOG.slice(0, limit).map(([char, name, keywords]) => ({
			char, name, keywords, score: 10,
		}));
	}

	const results = [];

	for (const [char, name, keywords] of EMOJI_CATALOG) {
		const score = char === q
			? 1000
			: scoreEntry(q, { title: name, keywords: keywords.split(' ') });

		if (score > 0) {
			results.push({ char, name, keywords, score });
		}
	}

	results.sort((a, b) => b.score - a.score);
	return results.slice(0, limit);
}

// ---------------------------------------------------------------------------
// Web Search & Direct URL detection
// ---------------------------------------------------------------------------

/** Returns a normalized URL string when the query looks like a URL, host, or localhost address. */
export function detectDirectUrl(raw) {
	if (typeof raw !== 'string') {
		return null;
	}

	const trimmed = raw.trim();

	if (!trimmed || /\s/.test(trimmed)) {
		return null;
	}

	if (/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(trimmed)) {
		return trimmed;
	}

	if (/^localhost(?::\d{1,5})?(?:\/.*)?$/i.test(trimmed)) {
		return `http://${trimmed}`;
	}

	if (/^(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?(?:\/.*)?$/.test(trimmed)) {
		return `http://${trimmed}`;
	}

	if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?::\d{1,5})?(?:\/[^\s]*)?$/i.test(trimmed)) {
		return `https://${trimmed}`;
	}

	return null;
}

/** Builds a web search item descriptor using either an explicit !bang or default engine. */
export function buildWebSearch(query, defaultEngine = 'google', bang = null) {
	const q = typeof query === 'string' ? query.trim() : '';

	if (bang && Object.hasOwn(WEB_BANGS, bang)) {
		const spec = WEB_BANGS[bang];

		return {
			engine: bang,
			name: spec.name,
			query: q,
			url: spec.url(q),
		};
	}

	const engineKey = Object.hasOwn(WEB_ENGINES, defaultEngine) ? defaultEngine : 'google';
	const spec = WEB_ENGINES[engineKey];

	return {
		engine: engineKey,
		name: spec.name,
		query: q,
		url: spec.url(q),
	};
}

// ---------------------------------------------------------------------------
// Clipboard Ring Buffer
// ---------------------------------------------------------------------------

/** Bounded clipboard history ring buffer with dedupe, pinning, and fuzzy search. */
export class ClipboardStore {
	constructor(maxItems = 50) {
		this._maxItems = Math.max(10, Math.min(200, Math.round(maxItems) || 50));
		this._nextId = 1;
		this._items = [];
	}

	get maxItems() {
		return this._maxItems;
	}

	setMaxItems(maxItems) {
		this._maxItems = Math.max(10, Math.min(200, Math.round(maxItems) || 50));
		this._evict();
	}

	get items() {
		return this._items;
	}

	add(text, timestampMs = Date.now()) {
		if (typeof text !== 'string' || !text.trim()) {
			return null;
		}

		const clipped = text.length > MAX_CLIPBOARD_CHARS ? text.slice(0, MAX_CLIPBOARD_CHARS) : text;
		const existingIndex = this._items.findIndex(item => item.text === clipped);
		let entry;

		if (existingIndex >= 0) {
			[entry] = this._items.splice(existingIndex, 1);
			entry.timestamp = timestampMs;
		} else {
			entry = {
				id: `cb-${this._nextId++}`,
				text: clipped,
				timestamp: timestampMs,
				pinned: false,
			};
		}

		this._items.unshift(entry);
		this._evict();
		return entry;
	}

	togglePin(id) {
		const entry = this._items.find(item => item.id === id);

		if (!entry) {
			return null;
		}

		entry.pinned = !entry.pinned;
		return entry;
	}

	remove(id) {
		const idx = this._items.findIndex(item => item.id === id);

		if (idx < 0) {
			return false;
		}

		this._items.splice(idx, 1);
		return true;
	}

	clearUnpinned() {
		this._items = this._items.filter(item => item.pinned);
	}

	search(query = '') {
		const q = typeof query === 'string' ? query.trim() : '';
		const ordered = [
			...this._items.filter(item => item.pinned),
			...this._items.filter(item => !item.pinned),
		];

		if (!q) {
			return ordered.map(item => ({ ...item, score: item.pinned ? 120 : 100 }));
		}

		const hits = [];

		for (const item of ordered) {
			const hit = fuzzyMatch(q, item.text);

			if (hit) {
				hits.push({ ...item, score: hit.score + (item.pinned ? 30 : 0) });
			}
		}

		hits.sort((a, b) => b.score - a.score);
		return hits;
	}

	_evict() {
		while (this._items.length > this._maxItems) {
			let idx = -1;

			for (let i = this._items.length - 1; i >= 0; i--) {
				if (!this._items[i].pinned) {
					idx = i;
					break;
				}
			}

			if (idx < 0) {
				this._items.pop();
			} else {
				this._items.splice(idx, 1);
			}
		}
	}
}

/** Returns summary stats for a clipboard text entry. */
export function previewStats(text) {
	const str = typeof text === 'string' ? text : '';
	const lines = str ? str.split(/\r?\n/).length : 0;
	const singleLine = str.replace(/\s+/g, ' ').trim();

	return {
		chars: str.length,
		lines,
		summary: singleLine.length > 100 ? `${singleLine.slice(0, 99)}…` : singleLine,
	};
}

// ---------------------------------------------------------------------------
// Snippets
// ---------------------------------------------------------------------------

/** Parses "name::content" snippet strings from GSettings. */
export function parseSnippets(entries = []) {
	if (!Array.isArray(entries)) {
		return [];
	}

	const list = [];

	for (const raw of entries) {
		if (typeof raw !== 'string') {
			continue;
		}

		const sep = raw.indexOf('::');

		if (sep <= 0) {
			continue;
		}

		const name = raw.slice(0, sep).trim();
		const content = raw.slice(sep + 2);

		if (name && content.length > 0) {
			list.push({ name, content });
		}
	}

	return list;
}

/** Expands dynamic snippet tokens ({date}, {time}, {iso}, {clipboard}). */
export function expandSnippet(template, context = {}) {
	if (typeof template !== 'string') {
		return '';
	}

	const now = context.now instanceof Date ? context.now : new Date();
	const iso = now.toISOString();
	const date = iso.slice(0, 10);
	const time = now.toTimeString().slice(0, 8);
	const clipboard = typeof context.clipboard === 'string' ? context.clipboard : '';

	return template
		.replaceAll('{date}', date)
		.replaceAll('{time}', time)
		.replaceAll('{iso}', iso)
		.replaceAll('{clipboard}', clipboard);
}

// ---------------------------------------------------------------------------
// Frecency Store
// ---------------------------------------------------------------------------

/** Bounded frecency tracker boosting frequently and recently launched items. */
export class FrecencyStore {
	constructor(maxEntries = MAX_FRECENCY_ENTRIES) {
		this._maxEntries = maxEntries;
		this._map = new Map();
	}

	record(id, nowMs = Date.now()) {
		if (typeof id !== 'string' || !id) {
			return;
		}

		const prev = this._map.get(id) ?? { count: 0, lastUsed: 0 };

		this._map.delete(id);
		this._map.set(id, { count: Math.min(9999, prev.count + 1), lastUsed: nowMs });

		while (this._map.size > this._maxEntries) {
			const oldestKey = this._map.keys().next().value;

			this._map.delete(oldestKey);
		}
	}

	bonus(id, nowMs = Date.now()) {
		const entry = this._map.get(id);

		if (!entry) {
			return 0;
		}

		const ageHours = Math.max(0, (nowMs - entry.lastUsed) / 3600000);
		let recency = 12;

		if (ageHours < 1) {
			recency = 80;
		} else if (ageHours < 24) {
			recency = 55;
		} else if (ageHours < 24 * 7) {
			recency = 32;
		}

		const freq = Math.min(60, Math.round(Math.log2(entry.count + 1) * 18));

		return Math.min(140, recency + freq);
	}

	toJSON() {
		const obj = {};

		for (const [id, entry] of this._map) {
			obj[id] = entry;
		}

		return JSON.stringify(obj);
	}

	fromJSON(raw) {
		if (typeof raw !== 'string' || !raw.trim()) {
			return;
		}

		try {
			const parsed = JSON.parse(raw);

			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
				return;
			}

			this._map.clear();

			for (const [id, entry] of Object.entries(parsed).slice(-this._maxEntries)) {
				if (entry && typeof entry.count === 'number' && typeof entry.lastUsed === 'number') {
					this._map.set(id, { count: entry.count, lastUsed: entry.lastUsed });
				}
			}
		} catch {
			// Ignore malformed cache file.
		}
	}
}

// ---------------------------------------------------------------------------
// Ranking & Grouping
// ---------------------------------------------------------------------------

/**
 * Deduplicates items by id, sorts by score descending, promotes a Top Hit in 'all' mode,
 * caps to maxResults, and returns flat sections for rendering.
 */
export function rankAndGroup(items, maxResults = 10, mode = 'all') {
	const limit = Math.max(1, Math.min(40, Math.round(maxResults) || 10));
	const seen = new Set();
	const deduped = [];

	for (const item of items) {
		if (!item || !item.id || seen.has(item.id)) {
			continue;
		}

		seen.add(item.id);
		deduped.push(item);
	}

	deduped.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
	const capped = deduped.slice(0, limit);

	if (capped.length === 0) {
		return { items: [], groups: [] };
	}

	const groupMap = new Map();

	const pushTo = (section, item) => {
		if (!groupMap.has(section)) {
			groupMap.set(section, []);
		}

		groupMap.get(section).push(item);
	};

	const promoted = mode === 'all' && capped.length > 1 && (capped[0].score ?? 0) >= 600
		? capped[0]
		: null;

	if (promoted) {
		pushTo('Top Hit', promoted);
	}

	for (const item of capped) {
		if (item === promoted) {
			continue;
		}

		pushTo(item.section || 'Results', item);
	}

	const orderedSections = [...groupMap.keys()].sort((a, b) => {
		const ia = SECTION_ORDER.indexOf(a);
		const ib = SECTION_ORDER.indexOf(b);

		if (ia >= 0 && ib >= 0) {
			return ia - ib;
		}

		if (ia >= 0) {
			return -1;
		}

		if (ib >= 0) {
			return 1;
		}

		return a.localeCompare(b);
	});

	const groups = orderedSections.map(title => ({ title, items: groupMap.get(title) }));
	const flatItems = groups.flatMap(g => g.items);

	return { items: flatItems, groups };
}

// ---------------------------------------------------------------------------
// Keybinding normalization & conflict detection
// ---------------------------------------------------------------------------

const MOD_ALIASES = {
	ctrl: 'control',
	primary: 'control',
	control: 'control',
	alt: 'alt',
	mod1: 'alt',
	super: 'super',
	mod4: 'super',
	meta: 'super',
	shift: 'shift',
};

const MOD_CANONICAL = {
	control: '<Control>',
	alt: '<Alt>',
	super: '<Super>',
	shift: '<Shift>',
};

/**
 * Normalizes a GTK/Mutter accelerator string into canonical lowercase form for comparison,
 * e.g. "<Ctrl>Space" and "<Primary>space" both normalize to "<control>space".
 */
export function normalizeAccelerator(accel) {
	if (typeof accel !== 'string') {
		return '';
	}

	const trimmed = accel.trim();

	if (!trimmed) {
		return '';
	}

	const mods = new Set();
	let rest = trimmed;
	const modRegex = /^<([^>]+)>/;
	let match;

	while ((match = rest.match(modRegex)) !== null) {
		const rawMod = match[1].toLowerCase();

		mods.add(MOD_ALIASES[rawMod] ?? rawMod);
		rest = rest.slice(match[0].length);
	}

	const key = rest.trim().toLowerCase();

	if (!key) {
		return '';
	}

	const orderedMods = ['control', 'alt', 'super', 'shift']
		.filter(m => mods.has(m))
		.concat([...mods].filter(m => !['control', 'alt', 'super', 'shift'].includes(m)).sort());

	return `${orderedMods.map(m => `<${m}>`).join('')}${key}`;
}

/** Converts aliases like "<Ctrl>space" into canonical Mutter syntax "<Control>space". */
export function canonicalizeAccelerator(accel) {
	const norm = normalizeAccelerator(accel);

	if (!norm) {
		return '';
	}

	const mods = [];
	let rest = norm;
	const modRegex = /^<([^>]+)>/;
	let match;

	while ((match = rest.match(modRegex)) !== null) {
		const m = match[1];

		mods.push(MOD_CANONICAL[m] ?? `<${m.charAt(0).toUpperCase()}${m.slice(1)}>`);
		rest = rest.slice(match[0].length);
	}

	return `${mods.join('')}${rest}`;
}

/**
 * Finds the first binding entry conflicting with `accel`.
 * Each entry is `{ label: string, bindings: string[] }`.
 */
export function findShortcutConflict(accel, entries = []) {
	const target = normalizeAccelerator(accel);

	if (!target) {
		return null;
	}

	for (const entry of entries) {
		if (!entry || !Array.isArray(entry.bindings)) {
			continue;
		}

		for (const raw of entry.bindings) {
			if (normalizeAccelerator(raw) === target) {
				return entry.label || 'another shortcut';
			}
		}
	}

	return null;
}
