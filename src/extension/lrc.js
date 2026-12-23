// Lyrics as text, free of any Shell import so that Node can test it.

// Nobody sings more than this, and every line is a widget.
const MAX_LINES = 400;

const STAMP = /\[(\d+):(\d+(?:[.:]\d+)?)\]/g;

/**
 * Reads the LRC format, or plain text.
 *
 * @param {string} text
 * @returns {{time: number | null, text: string}[]} in seconds, or null for all when the text has no times
 */
export function parseLyrics(text) {
	const rows = text.split(/\r?\n/);
	const offset = Number(/^\[offset:\s*([+-]?\d+)\]/m.exec(text)?.[1] ?? 0) / 1000;
	const timed = rows.flatMap(row => {
		// Some files time every word as well.
		const words = row.replace(STAMP, '').replace(/<\d+:\d+(?:[.:]\d+)?>/g, '').replace(/\s+/g, ' ').trim();

		return [...row.matchAll(STAMP)].map(([, minutes, seconds]) => ({
			time: Math.max(0, minutes * 60 + Number(seconds.replace(':', '.')) - offset), text: words,
		}));
	});

	if (timed.length) {
		return timed.sort((a, b) => a.time - b.time).slice(0, MAX_LINES);
	}

	return rows.map(row => ({ time: null, text: row.trim() }))
		.filter((row, index, all) => row.text || all[index - 1]?.text)
		.slice(0, MAX_LINES);
}

/** Which line is being sung at `seconds`; -1 before the first one, and for lyrics without times. */
export function lineAt(lines, seconds) {
	return lines.findLastIndex(({ time }) => time !== null && time <= seconds);
}

/** 74 -> 1:14 */
export function clock(seconds) {
	const whole = Math.max(0, Math.floor(seconds));
	const [hours, minutes, rest] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60];
	const pad = number => String(number).padStart(2, '0');

	return hours ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${minutes}:${pad(rest)}`;
}
