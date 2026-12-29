// Asks the system for its vitals. Every file is read by a thread: some chips and drivers take their time to answer.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';

import {
	SMI_FIELDS, batteryRows, graphicsRows, headline, isBattery, nameSensors, parseDiskstats, parseMeminfo, parseNetDev, parseSmi,
	parseStat, parseUevent, parseWireless, usage,
} from './readings.js';

const ADDRESS_SERVICE = 'https://api.ipify.org';
const ADDRESS_TIME = 3600;
// Starting nvidia-smi costs far more than reading a file.
const SMI_TIME = 5;
const DECODER = new TextDecoder();
let soupSession = null;

Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'query_filesystem_info_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');
Gio._promisify(Soup.Session.prototype, 'send_and_read_async');

const now = () => GLib.get_monotonic_time() / 1e6;
const average = numbers => numbers.reduce((sum, number) => sum + number, 0) / numbers.length;

// Survives a change of the settings, so that not every one of them asks again.
const address = { text: '', time: -Infinity };

/** In the order of the design. `main` is what its tile shows, `short` what fits on it. */
export const CATEGORIES = {
	processor: { title: 'Processor', main: ['usage'] },
	graphics: { title: 'Graphics', short: 'GPU', main: ['usage', 'clock'] },
	memory: { title: 'Memory', main: ['usage'] },
	temperature: { title: 'Temperature', short: 'Heat' },
	fan: { title: 'Fans' },
	network: { title: 'Network', main: ['download', 'upload'] },
	storage: { title: 'Storage', main: ['free', 'usage'] },
	battery: { title: 'Battery', main: ['level'] },
	voltage: { title: 'Voltage' },
	system: { title: 'System', main: ['load-1', 'uptime'] },
};

export class Sensors {
	/**
	 * @param {object} options
	 * @param {number} options.interval seconds between two calls of read()
	 * @param {string} options.storage path on the disk to look at
	 * @param {string} options.battery name of the battery, or empty for the first
	 * @param {boolean} options.publicAddress whether to ask the internet for it
	 */
	constructor(options) {
		this._options = options;
		this._cancellable = new Gio.Cancellable();
		this._last = new Map();
		this._smi = { rows: [], time: -Infinity };
		this._storageFile = Gio.File.new_for_path(this._options.storage || '/');
		this._readers = {
			processor: (want, ids) => this._readProcessor(want, ids),
			graphics: () => this._readGraphics(),
			memory: () => this._readMemory(),
			temperature: want => this._readChips('temperature', want),
			fan: want => this._readChips('fan', want),
			network: (want, ids) => this._readNetwork(want, ids),
			storage: want => this._readStorage(want),
			battery: () => this._readBattery(),
			voltage: want => this._readChips('voltage', want),
			system: want => this._readSystem(want),
		};
	}

	destroy() {
		this._cancellable.cancel();
	}

	/** Whether it knows by now what this computer has. */
	get ready() {
		return Boolean(this._chips);
	}

	get gone() {
		return this._cancellable.is_cancelled();
	}

	/** Ids of what the tile of a category shows. */
	main(category) {
		const { main } = CATEGORIES[category];

		return main ? main.map(id => `${category}/${id}`)
			: [headline(this._chips.filter(sensor => sensor.category === category))?.id].filter(Boolean);
	}

	/**
	 * @param {Map<string, Set<string> | null>} wanted ids per category, null for all of it. More may come back.
	 * @returns {Promise<Map<string, object>>} id -> { id, category, name, kind, value }; a value that takes two readings
	 *   is null after the first
	 */
	async read(wanted) {
		if (!this._chips) {
			await this._discover();
		}

		const read = await Promise.all([...wanted].filter(([category]) => this._readers[category]).map(async ([category, ids]) => {
			try {
				const rows = await this._readers[category](id => !ids || ids.has(`${category}/${id}`), ids);

				return rows.filter(({ value }) => value !== undefined && !Number.isNaN(value))
					.map(row => ({ ...row, category, id: `${category}/${row.id}` }));
			} catch (error) {
				console.debug(`glass-surfaces: ${category}: ${error.message}`);
				return [];
			}
		}));

		return new Map(read.flat().map(row => [row.id, row]));
	}

	/** Looks for hardware. What gets plugged in later shows after the next change of a setting or lock. */
	async _discover() {
		const [chips, cards, supplies, policies, links] = await Promise.all([
			this._findChips(), this._findCards(), this._children('/sys/class/power_supply'),
			this._children('/sys/devices/system/cpu/cpufreq'), this._children('/sys/class/net'),
		]);

		this._cards = cards;
		this._supplies = supplies;
		this._policies = policies.filter(name => name.startsWith('policy'));
		this._nvidiaSmi = GLib.find_program_in_path('nvidia-smi');
		// A bridge or a tunnel counts what already went through a card.
		this._links = new Set((await Promise.all(links.map(async name =>
			(await this._children(`/sys/class/net/${name}/device`)).length ? name : ''))).filter(Boolean));
		this._chips = nameSensors(chips);

		if (!this._chips.some(({ category }) => category === 'temperature')) {
			this._chips.push(...await this._findZones());
		}
	}

	async _findChips() {
		const dirs = (await this._children('/sys/class/hwmon')).map(name => `/sys/class/hwmon/${name}`);

		return Promise.all(dirs.map(async dir => {
			const [chip, files] = await Promise.all([this._text(`${dir}/name`), this._children(dir)]);
			const labels = await Promise.all(files.filter(file => /^(temp|in|fan)\d+_label$/.test(file))
				.map(async file => [file.replace('_label', ''), await this._text(`${dir}/${file}`)]));

			return { dir, chip: chip || dir, files, labels: Object.fromEntries(labels) };
		}));
	}

	// Small boards have no hwmon.
	async _findZones() {
		const zones = (await this._children('/sys/class/thermal')).filter(name => name.startsWith('thermal_zone'));

		return Promise.all(zones.map(async zone => {
			const type = await this._text(`/sys/class/thermal/${zone}/type`) || zone;

			return {
				id: `temperature/${zone}/${type}`, category: 'temperature', scale: 1e3, path: `/sys/class/thermal/${zone}/temp`,
				name: /cpu|soc|pkg/i.test(type) ? `Processor ${type}` : type,
			};
		}));
	}

	async _findCards() {
		const names = (await this._children('/sys/class/drm')).filter(name => /^card\d+$/.test(name));
		const cards = await Promise.all(names.map(async name => {
			const dir = `/sys/class/drm/${name}`;
			const [vendor, bus, hwmon] = await Promise.all([
				this._text(`${dir}/device/vendor`), this._target(`${dir}/device`), this._children(`${dir}/device/hwmon`),
			]);

			return { dir, vendor, bus, hwmon: hwmon[0] ? `${dir}/device/hwmon/${hwmon[0]}` : '' };
		}));

		// Their numbers change with every start, their place on the bus does not.
		return cards.filter(({ vendor }) => vendor).sort((a, b) => a.bus.localeCompare(b.bus));
	}

	async _readProcessor(want, ids) {
		const needCores = !ids || [...ids].some(id => id.startsWith('processor/core-'));
		const statText = await this._text('/proc/stat');
		const firstEnd = statText.indexOf('\n');
		const source = needCores || firstEnd === -1 ? statText : statText.slice(0, firstEnd);
		const before = this._stat;
		const after = parseStat(source);
		const fresh = before && now() - before.time < this._patience;
		const use = name => usage(fresh ? before.cores.get(name) : undefined, after.get(name));

		this._stat = { cores: after, time: now() };

		const rows = [{ id: 'usage', name: 'Usage', kind: 'percent', value: use('cpu'), load: true }];

		if (want('frequency')) {
			const speeds = (await Promise.all(this._policies.map(policy =>
				this._number(`/sys/devices/system/cpu/cpufreq/${policy}/scaling_cur_freq`)))).filter(Number.isFinite);

			rows.push({ id: 'frequency', name: 'Frequency', kind: 'frequency', value: average(speeds) * 1e3 },
				{ id: 'frequency-top', name: 'Fastest core', kind: 'frequency', value: speeds.length ? Math.max(...speeds) * 1e3 : NaN });
		}

		if (needCores) {
			for (const name of after.keys()) {
				const number = Number(name.slice(3));

				if (name !== 'cpu') {
					rows.push({ id: `core-${number}`, name: `Core ${number + 1}`, kind: 'percent', value: use(name), load: true });
				}
			}
		}

		if (want('model')) {
			this._model ??= /^(?:model name|Model)\s*:\s*(.+)$/m.exec(await this._text('/proc/cpuinfo'))?.[1] ?? '';
			rows.push({ id: 'model', name: 'Model', kind: 'text', value: this._model || undefined });
		}

		return rows;
	}

	async _readMemory() {
		const memory = parseMeminfo(await this._text('/proc/meminfo'));
		const { MemTotal: total, MemAvailable: available, SwapTotal: swap, SwapFree: swapFree } = memory;
		const bytes = (id, name, value) => ({ id, name, kind: 'bytes', value });

		return [
			{ id: 'usage', name: 'Usage', kind: 'percent', value: 100 * (total - available) / total, load: true },
			bytes('used', 'Used', total - available), bytes('available', 'Available', available), bytes('total', 'Total', total),
			bytes('cached', 'Cached', memory.Cached), bytes('buffers', 'Buffers', memory.Buffers),
			...swap ? [bytes('swap', 'Swap used', swap - swapFree), bytes('swap-total', 'Swap', swap)] : [],
		];
	}

	async _readChips(category, want) {
		const chips = this._chips.filter(sensor => sensor.category === category && want(sensor.id.slice(category.length + 1)));

		return Promise.all(chips.map(async ({ id, name, path, scale }) => {
			const asleep = name.startsWith('Graphics') && await this._sleeps(`${GLib.path_get_dirname(path)}/device`);
			const value = asleep ? NaN : await this._number(path) / scale;

			// Nothing is wired to an input that says zero or absolute zero, but a fan may really stand still.
			return { id: id.slice(category.length + 1), name, kind: category, value: value > -100 && value || category === 'fan' ? value : NaN };
		}));
	}

	async _readGraphics() {
		const cards = await Promise.all(this._cards.map(async card => {
			// Asking a sleeping card would wake it, and drain the battery.
			if (await this._sleeps(`${card.dir}/device`)) {
				return [{ id: 'status', name: 'Status', kind: 'text', value: 'Asleep' }];
			}

			return { '0x1002': () => this._readAmd(card), '0x8086': () => this._readIntel(card) }[card.vendor]?.() ?? [];
		}));
		const theirs = this._cards.map(({ vendor }, index) => [vendor, index]).filter(([vendor]) => vendor === '0x10de').map(([, index]) => index);

		// One that sleeps has its row already.
		if (theirs.length && !theirs.some(index => cards[index].length)) {
			(await this._readNvidia()).forEach((rows, index) => (cards[theirs[index] ?? cards.length] = rows));
		}

		return cards.flatMap((rows, index) => rows.map(row => index
			? { ...row, id: `${row.id}#${index + 1}`, name: `${row.name}, card ${index + 1}` } : row));
	}

	async _readAmd({ dir, hwmon }) {
		const [use, used, total, clock, average, input, heat] = await Promise.all([
			`${dir}/device/gpu_busy_percent`, `${dir}/device/mem_info_vram_used`, `${dir}/device/mem_info_vram_total`,
			`${hwmon}/freq1_input`, `${hwmon}/power1_average`, `${hwmon}/power1_input`, `${hwmon}/temp1_input`,
		].map(path => this._number(path)));

		return graphicsRows({ use, used, total, clock, power: (Number.isFinite(average) ? average : input) / 1e6, heat: heat / 1e3 });
	}

	// These do not say how busy they are, but how long they rested.
	async _readIntel({ dir }) {
		const first = async paths => (await Promise.all(paths.map(path => this._number(path)))).find(Number.isFinite) ?? NaN;
		const [rested, clock] = await Promise.all([
			first([`${dir}/gt/gt0/rc6_residency_ms`, `${dir}/power/rc6_residency_ms`, `${dir}/device/tile0/gt0/gtidle/idle_residency_ms`]),
			first([`${dir}/gt_act_freq_mhz`, `${dir}/device/tile0/gt0/freq0/act_freq`]),
		]);
		const rest = this._rate(`${dir} rested`, rested);

		return graphicsRows({ use: rest === null ? null : Math.min(100, Math.max(0, 100 - rest / 10)), clock: clock * 1e6 });
	}

	async _readNvidia() {
		const program = this._nvidiaSmi;

		if (program && now() - this._smi.time >= SMI_TIME) {
			this._smi.time = now();

			const process = Gio.Subprocess.new(
				[program, `--query-gpu=${SMI_FIELDS}`, '--format=csv,noheader,nounits'],
				Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
			const [output] = await process.communicate_utf8_async(null, this._cancellable);

			this._smi.rows = process.get_successful() ? parseSmi(output) : [];
		}

		return this._smi.rows;
	}

	async _readNetwork(want, ids) {
		const needPerLink = !ids || [...ids].some(id => id.endsWith('-download') || id.endsWith('-upload'));
		const [links, wireless] = await Promise.all([
			this._text('/proc/net/dev').then(parseNetDev), want('signal') ? this._text('/proc/net/wireless').then(parseWireless) : [],
		]);
		const real = links.filter(({ name }) => this._links.has(name));
		const counted = real.length ? real : links;
		const sum = field => counted.reduce((total, link) => total + link[field], 0);
		const rate = (id, name, value) => ({ id, name, kind: 'rate', value: this._rate(`network ${id}`, value) });
		const rows = [
			rate('download', 'Download', sum('received')), rate('upload', 'Upload', sum('sent')),
			{ id: 'received', name: 'Received since the start', kind: 'bytes', value: sum('received') },
			{ id: 'sent', name: 'Sent since the start', kind: 'bytes', value: sum('sent') },
			...wireless.slice(0, 1).map(({ signal }) => ({ id: 'signal', name: 'Wi-Fi signal', kind: 'signal', value: signal })),
		];

		if (needPerLink) {
			for (const { name, received, sent } of links) {
				rows.push(rate(`${name}-download`, `${name} download`, received), rate(`${name}-upload`, `${name} upload`, sent));
			}
		}

		if (this._options.publicAddress && want('address')) {
			// The others do not wait for the internet.
			this._askAddress();
			rows.push({ id: 'address', name: 'Public address', kind: 'text', value: address.text || '…' });
		}

		return rows;
	}

	async _askAddress() {
		if (now() - address.time < ADDRESS_TIME) {
			return;
		}

		address.time = now();

		try {
			soupSession ??= new Soup.Session({ user_agent: 'glass-surfaces', timeout: 10 });

			const message = Soup.Message.new('GET', ADDRESS_SERVICE);
			const text = DECODER.decode((await soupSession.send_and_read_async(message, GLib.PRIORITY_DEFAULT, this._cancellable)).toArray());

			address.text = message.status_code === Soup.Status.OK && Gio.InetAddress.new_from_string(text) ? text : 'Unknown';
		} catch {
			address.text = 'Unknown';
			// Offline, most likely: again in a minute.
			address.time = now() - ADDRESS_TIME + 60;
		}
	}

	async _readStorage(want) {
		const info = await this._storageFile
			.query_filesystem_info_async('filesystem::*', GLib.PRIORITY_DEFAULT, this._cancellable);
		const size = info.get_attribute_uint64('filesystem::size');
		const free = info.get_attribute_uint64('filesystem::free');
		const bytes = (id, name, value) => ({ id, name, kind: 'bytes', value });
		const rows = [
			bytes('free', 'Free', free), bytes('used', 'Used', size - free), bytes('total', 'Size', size),
			{ id: 'usage', name: 'Usage', kind: 'percent', value: size ? 100 * (size - free) / size : NaN, load: true },
		];

		if (['read', 'write', 'read-total', 'written-total'].some(want)) {
			const { read, written } = parseDiskstats(await this._text('/proc/diskstats'));

			rows.push({ id: 'read', name: 'Reading', kind: 'rate', value: this._rate('read', read) },
				{ id: 'write', name: 'Writing', kind: 'rate', value: this._rate('written', written) },
				bytes('read-total', 'Read since the start', read), bytes('written-total', 'Written since the start', written));
		}

		return rows;
	}

	async _readBattery() {
		const found = (await Promise.all(this._supplies.map(async name =>
			[name, parseUevent(await this._text(`/sys/class/power_supply/${name}/uevent`))]))).filter(([, supply]) => isBattery(supply));
		const [, supply] = found.find(([name]) => name === this._options.battery) ?? found[0] ?? [];

		// No need to ask the others every time.
		this._supplies = found.map(([name]) => name);
		return supply ? batteryRows(supply) : [];
	}

	async _readSystem(want) {
		const [loads, uptime, files] = await Promise.all([this._text('/proc/loadavg'), this._text('/proc/uptime'),
			want('files') ? this._text('/proc/sys/fs/file-nr') : '']);
		const [one, five, fifteen, tasks] = loads.split(' ');

		this._kernel ??= want('kernel') ? (await this._text('/proc/sys/kernel/osrelease')) : undefined;

		return [
			...[[1, one], [5, five], [15, fifteen]].map(([minutes, value]) =>
				({ id: `load-${minutes}`, name: `Load, ${minutes} min`, kind: 'load', value: parseFloat(value) })),
			{ id: 'uptime', name: 'Up for', kind: 'time', value: parseFloat(uptime) },
			{ id: 'threads', name: 'Threads', kind: 'count', value: Number(tasks?.split('/')[1]) },
			{ id: 'files', name: 'Open files', kind: 'count', value: files ? parseInt(files) : NaN },
			{ id: 'host', name: 'Name', kind: 'text', value: GLib.get_host_name() },
			{ id: 'kernel', name: 'Kernel', kind: 'text', value: this._kernel || undefined },
		];
	}

	// What was read longer ago says little about right now.
	get _patience() {
		return this._options.interval * 2 + 1;
	}

	/** How much `value` grew per second since the last time, or null. */
	_rate(key, value) {
		const before = this._last.get(key);
		const time = now();

		this._last.set(key, { value, time });

		if (this._last.size > 200) {
			const maxAge = this._patience * 2;

			for (const [k, entry] of this._last) {
				if (time - entry.time > maxAge) {
					this._last.delete(k);
				}
			}
		}

		return before && time > before.time && time - before.time < this._patience
			? Math.max(0, (value - before.value) / (time - before.time)) : null;
	}

	async _sleeps(device) {
		return await this._text(`${device}/power/runtime_status`) === 'suspended';
	}

	async _text(path) {
		try {
			const [contents] = await Gio.File.new_for_path(path).load_contents_async(this._cancellable);

			return DECODER.decode(contents).trim();
		} catch {
			// Not on this computer, or gone.
			return '';
		}
	}

	async _number(path) {
		return parseFloat(await this._text(path));
	}

	async _target(path) {
		try {
			return (await Gio.File.new_for_path(path).query_info_async('standard::symlink-target',
				Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, this._cancellable)).get_symlink_target() ?? path;
		} catch {
			return path;
		}
	}

	/** Names in a folder, as in the order of their numbers. */
	async _children(path) {
		try {
			const entries = await Gio.File.new_for_path(path).enumerate_children_async('standard::name',
				Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, this._cancellable);
			const names = [];

			for (;;) {
				const more = await entries.next_files_async(200, GLib.PRIORITY_DEFAULT, this._cancellable);

				if (!more.length) {
					return names.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
				}

				names.push(...more.map(info => info.get_name()));
			}
		} catch {
			return [];
		}
	}
}
