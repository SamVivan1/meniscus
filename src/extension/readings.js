// What the numbers of the system mean and how they are written, free of any Shell import so that Node can test it.

/** What to call a chip of hwmon, by the name of its driver. */
const CHIPS = [
	[/^(k10temp|k8temp|coretemp|zenpower|cpu_?thermal|soc_thermal|via_cputemp)/, 'Processor'],
	[/^(amdgpu|radeon|nouveau|i915|xe)$/, 'Graphics'],
	[/^nvme/, 'SSD'],
	[/^drivetemp/, 'Disk'],
	[/^(iwlwifi|mt7|ath|rtw|brcm)/, 'Wi-Fi'],
	[/^(spd5118|jc42|ee1004)/, 'Memory'],
	[/^BAT|battery/i, 'Battery'],
	[/^acpitz/, 'Mainboard'],
	[/^ucsi_source/, 'USB-C'],
];

const HWMON = { temp: ['temperature', 1e3], in: ['voltage', 1e3], fan: ['fan', 1] };
const DISKS = /^(sd[a-z]+|hd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;

const words = line => line.trim().split(/\s+/);

/** @returns {Map<string, {busy: number, total: number}>} of 'cpu' for all, and 'cpu0' and on */
export function parseStat(text) {
	return new Map(text.split('\n').filter(line => line.startsWith('cpu')).map(line => {
		const [name, ...times] = words(line);
		// Time of guests is in the first two already.
		const [user, nice, system, idle, wait = 0, irq = 0, softirq = 0, steal = 0] = times.map(Number);
		const busy = user + nice + system + irq + softirq + steal;

		return [name, { busy, total: busy + idle + wait }];
	}));
}

/** In percent, or null when there is nothing to compare with. */
export function usage(before, after) {
	const total = after && before ? after.total - before.total : 0;

	return total > 0 ? Math.min(100, Math.max(0, 100 * (after.busy - before.busy) / total)) : null;
}

/** Bytes per name. */
export function parseMeminfo(text) {
	return Object.fromEntries([...text.matchAll(/^([^:\n]+):\s+(\d+)( kB)?/gm)]
		.map(([, name, number, kilo]) => [name, number * (kilo ? 1024 : 1)]));
}

/** @returns {{name: string, received: number, sent: number}[]} */
export function parseNetDev(text) {
	return text.split('\n').filter(line => line.includes(':')).map(line => {
		const colon = line.lastIndexOf(':');
		const numbers = words(line.slice(colon + 1)).map(Number);

		return { name: line.slice(0, colon).trim(), received: numbers[0], sent: numbers[8] };
	}).filter(({ name, sent }) => name !== 'lo' && Number.isFinite(sent));
}

/** Bytes that whole disks read and wrote; partitions and what is built on top would count twice. */
export function parseDiskstats(text) {
	return text.split('\n').map(words).filter(([, , name]) => DISKS.test(name ?? ''))
		.reduce(({ read, written }, fields) => ({ read: read + fields[5] * 512, written: written + fields[9] * 512 }),
			{ read: 0, written: 0 });
}

/** @returns {{name: string, signal: number}[]} in dBm */
export function parseWireless(text) {
	return [...text.matchAll(/^\s*([^:|\s]+):\s+\S+\s+\S+\s+(-\d+)/gm)].map(([, name, signal]) => ({ name, signal: Number(signal) }));
}

export function parseUevent(text) {
	return Object.fromEntries([...text.matchAll(/^POWER_SUPPLY_([^=\n]+)=(.*)$/gm)].map(([, name, value]) => [name, value]));
}

/** Whether it powers the computer; a mouse has a battery too. */
export function isBattery(supply) {
	return supply.TYPE === 'Battery' && supply.SCOPE !== 'Device' && supply.PRESENT !== '0';
}

export function batteryRows(supply) {
	const number = name => supply[name] === undefined ? NaN : Math.abs(Number(supply[name])) / 1e6;
	const volts = number('VOLTAGE_NOW');
	// Some count energy, others charge.
	const store = part => Number.isFinite(number(`ENERGY_${part}`)) ? number(`ENERGY_${part}`)
		: number(`CHARGE_${part}`) * (number('VOLTAGE_MIN_DESIGN') || volts);
	const power = Number.isFinite(number('POWER_NOW')) ? number('POWER_NOW') : number('CURRENT_NOW') * volts;
	const [now, full, design] = ['NOW', 'FULL', 'FULL_DESIGN'].map(store);
	const charging = supply.STATUS === 'Charging';
	const left = power > 0.1 ? 3600 * (charging ? full - now : now) / power : NaN;

	return [
		{ id: 'level', name: 'Level', kind: 'percent', value: supply.CAPACITY === undefined ? NaN : Number(supply.CAPACITY), low: true },
		{ id: 'status', name: 'Status', kind: 'text', value: supply.STATUS },
		{ id: 'power', name: charging ? 'Charging with' : 'Power draw', kind: 'power', value: power },
		{ id: 'left', name: charging ? 'Until full' : 'Time left', kind: 'time',
			value: ['Charging', 'Discharging'].includes(supply.STATUS) ? left : NaN },
		{ id: 'health', name: 'Health', kind: 'percent', value: 100 * full / design },
		{ id: 'cycles', name: 'Cycles', kind: 'count', value: Number(supply.CYCLE_COUNT) || NaN },
		{ id: 'voltage', name: 'Voltage', kind: 'voltage', value: volts },
		{ id: 'energy', name: 'Energy', kind: 'energy', value: now },
		{ id: 'capacity', name: 'Energy when full', kind: 'energy', value: full },
	].filter(({ kind, value }) => kind === 'text' ? value : Number.isFinite(value));
}

/**
 * Names everything that chips measure. Numbers of chips change with every start, so ids are made of names.
 *
 * @param {{dir: string, chip: string, files: string[], labels: Object<string, string>}[]} chips
 * @returns {{id: string, category: string, name: string, path: string, scale: number}[]}
 */
export function nameSensors(chips) {
	const seen = new Map();
	const count = id => {
		seen.set(id, (seen.get(id) ?? 0) + 1);
		return seen.get(id) > 1 ? `${id}#${seen.get(id)}` : id;
	};

	return chips.flatMap(({ dir, chip, files, labels }) => {
		const title = CHIPS.find(([driver]) => driver.test(chip))?.[1] ?? chip;
		const inputs = files.map(file => /^(temp|in|fan)(\d+)_input$/.exec(file)).filter(Boolean)
			.sort((a, b) => a[1].localeCompare(b[1]) || a[2] - b[2]);

		return inputs.map(([file, type, number]) => {
			const [category, scale] = HWMON[type];
			const label = labels[`${type}${number}`];
			const alone = inputs.filter(input => input[1] === type).length === 1;
			const detail = label && label !== 'Composite' ? label : alone || label ? '' : number;

			return {
				id: count(`${category}/${chip}/${label || type + number}`.replaceAll('#', '')), category, scale,
				name: `${title} ${detail}`.trim(), path: `${dir}/${file}`,
			};
		});
	});
}

/** The one that stands for all: the processor when there is one. */
export function headline(sensors) {
	return sensors.find(({ name }) => /^Processor( (Tctl|Tdie|Package.*))?$/.test(name))
		?? sensors.find(({ name }) => name.startsWith('Processor')) ?? sensors[0];
}

export const SMI_FIELDS = ['utilization.gpu', 'memory.used', 'memory.total', 'temperature.gpu', 'power.draw', 'clocks.gr', 'fan.speed'];

/** Lines of `nvidia-smi --format=csv,noheader,nounits` for SMI_FIELDS; what a card does not have is [N/A]. */
export function parseSmi(text) {
	return text.trim().split('\n').filter(Boolean).map(line => {
		const [use, used, total, heat, power, clock, fan] = line.split(',').map(field => parseFloat(field));

		return graphicsRows({ use, used: used * 2 ** 20, total: total * 2 ** 20, heat, power, clock: clock * 1e6, fan });
	});
}

export function graphicsRows({ use, used, total, heat, power, clock, fan }) {
	return [
		{ id: 'usage', name: 'Usage', kind: 'percent', value: use, load: true },
		{ id: 'memory', name: 'Memory used', kind: 'bytes', value: used },
		{ id: 'memory-total', name: 'Memory', kind: 'bytes', value: total },
		{ id: 'clock', name: 'Clock', kind: 'frequency', value: clock },
		{ id: 'power', name: 'Power', kind: 'power', value: power },
		{ id: 'temperature', name: 'Temperature', kind: 'temperature', value: heat },
		{ id: 'fan', name: 'Fan', kind: 'percent', value: fan },
	].filter(({ value }) => value === null || Number.isFinite(value));
}

function scaled(value, base, prefixes, unit) {
	let step = 0;

	while (value >= base * 0.9995 && step < prefixes.length - 1) {
		value /= base;
		step++;
	}

	return { value, unit: prefixes[step] + unit };
}

const PREFIXES = ['', 'k', 'M', 'G', 'T', 'P'];

/**
 * @param {{kind: string, value: number | string}} row
 * @param {{binary: boolean, bits: boolean, fahrenheit: boolean, precise: boolean}} units
 * @returns {{number: string, unit: string}}
 */
export function format({ kind, value }, units = {}) {
	if (value === null) {
		return { number: '–', unit: '' };
	}

	const digits = (count, number = value) => number.toFixed(count);

	switch (kind) {
	case 'percent':
		return { number: digits(units.precise ? 1 : 0), unit: '%' };
	case 'temperature':
		return { number: digits(units.precise ? 1 : 0, units.fahrenheit ? value * 1.8 + 32 : value), unit: units.fahrenheit ? '°F' : '°C' };
	case 'voltage':
		return { number: digits((units.precise ? 3 : 2) - (value < 10 ? 0 : 1)), unit: 'V' };
	case 'fan':
		return { number: digits(0), unit: 'rpm' };
	case 'power':
		return { number: digits(units.precise ? 2 : 1), unit: 'W' };
	case 'energy':
		return { number: digits(1), unit: 'Wh' };
	case 'signal':
		return { number: digits(0), unit: 'dBm' };
	case 'load':
		return { number: digits(2), unit: '' };
	case 'count':
		return { number: digits(0), unit: '' };
	case 'frequency': {
		const { value: number, unit } = scaled(value, 1000, PREFIXES, 'Hz');

		return { number: number.toFixed(unit === 'GHz' ? units.precise ? 2 : 1 : 0), unit };
	}
	case 'bytes':
	case 'rate': {
		const bits = kind === 'rate' && units.bits;
		const prefixes = units.binary ? ['', 'Ki', 'Mi', 'Gi', 'Ti', 'Pi'] : PREFIXES;
		const { value: number, unit } = scaled(bits ? value * 8 : value, units.binary ? 1024 : 1000, prefixes, bits ? 'b' : 'B');

		return {
			number: number.toFixed(/^B|^b/.test(unit) ? 0 : number < 99.95 ? units.precise ? 2 : 1 : 0),
			unit: kind === 'rate' ? `${unit}/s` : unit,
		};
	}
	case 'time': {
		const minutes = Math.floor(value / 60);
		const [days, hours, rest] = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60];

		return { number: days ? `${days} d ${hours} h` : hours ? `${hours} h ${rest} min` : `${rest} min`, unit: '' };
	}
	default:
		return { number: String(value), unit: '' };
	}
}

export function full(row, units) {
	const { number, unit } = format(row, units);

	return unit === '%' || !unit ? number + unit : `${number} ${unit}`;
}

/** As few characters as still say something. */
export function short(row, units) {
	const { number, unit } = format(row, { ...units, precise: false });

	if (row.value === null) {
		return number;
	}

	if (row.kind === 'temperature') {
		return `${number}°`;
	}

	if (row.kind === 'fan' && row.value >= 1000) {
		return `${(row.value / 1000).toFixed(1)}k`;
	}

	if (['bytes', 'rate', 'frequency'].includes(row.kind)) {
		return `${Number(number) < 9.95 ? number : Math.round(Number(number))}${/^[kKMGTP]/.exec(unit)?.[0] ?? ''}`;
	}

	return ['power', 'voltage'].includes(row.kind) ? `${Number(number).toFixed(row.value < 10 ? 1 : 0)}${unit}`
		: row.kind === 'time' ? number.split(' ').slice(0, 2).join('') : number + (unit === '%' ? '%' : '');
}

const WIDEST = {
	percent: ['100%', '100%'], temperature: ['100 °C', '100°'], voltage: ['12.00 V', '12.0V'], fan: ['4000 rpm', '4.0k'],
	power: ['100.0 W', '100W'], energy: ['100.0 Wh', '100'], signal: ['-100 dBm', '-100'], load: ['10.00', '10.00'],
	count: ['10000', '10000'], frequency: ['4000 MHz', '4.0G'], bytes: ['99.9 MB', '9.9M'], rate: ['99.9 MB/s', '9.9M'],
	time: ['10 h 50 min', '10h'],
};

/** Something as wide as this kind of number normally gets, so that the top bar holds still. */
export function widest({ kind }, units, brief) {
	const text = WIDEST[kind]?.[brief ? 1 : 0] ?? '';

	if (brief) {
		return text;
	}

	return (units.precise && ['percent', 'temperature'].includes(kind) ? text.replace('100', '100.0') : text)
		.replace(' MB', units.binary ? ' MiB' : ' MB').replace('B/s', units.bits ? 'b/s' : 'B/s');
}

/** From 0 to 1, for a ring or a bar; null for what has no end. */
export function part({ kind, value }) {
	return kind === 'percent' || kind === 'temperature' ? Math.min(1, Math.max(0, value / 100)) : null;
}

/** @returns {'' | 'warm' | 'hot'} */
export function level(row, { heat, use }) {
	if (row.value === null) {
		return '';
	}

	if (row.low) {
		return row.value <= 10 ? 'hot' : row.value <= 20 ? 'warm' : '';
	}

	const limit = row.kind === 'temperature' ? heat : row.load ? use : Infinity;

	return row.value >= limit + (row.load ? (100 - limit) / 2 : 10) ? 'hot' : row.value >= limit ? 'warm' : '';
}

/** The pinned one closest to its end. */
export function highest(rows) {
	return rows.reduce((best, row) => part(row) !== null && !row.low && (!best || part(row) > part(best)) ? row : best, null) ?? rows[0];
}

/**
 * Puts tiles in rows of `columns`; the last one of a row takes what is left.
 *
 * @param {number[]} spans how many columns each one wants
 * @returns {{row: number, column: number, span: number}[]}
 */
export function arrange(spans, columns) {
	const places = [];
	let [row, column] = [0, 0];

	for (const span of spans) {
		if (column + span > columns) {
			places.at(-1).span += columns - column;
			[row, column] = [row + 1, 0];
		}

		places.push({ row, column, span });
		column += span;
	}

	if (places.length) {
		places.at(-1).span += columns - column;
	}

	return places;
}
