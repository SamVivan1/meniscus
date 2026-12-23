import assert from 'node:assert/strict';
import test from 'node:test';

import {
	arrange, batteryRows, format, full, graphicsRows, headline, highest, isBattery, level, nameSensors, parseDiskstats, parseMeminfo,
	parseNetDev, parseSmi, parseStat, parseUevent, parseWireless, part, short, usage, widest,
} from '../src/extension/readings.js';

test('the processor is busy for what is neither idle nor waiting', () => {
	const before = parseStat('cpu  100 0 100 800 0 0 0 0 0 0\ncpu0 50 0 50 400 0 0 0 0 0 0\nintr 5');
	const after = parseStat('cpu  150 0 150 850 50 0 0 0 0 0\ncpu0 150 0 50 400 0 0 0 0 0 0\nintr 6');

	assert.deepEqual([...after.keys()], ['cpu', 'cpu0']);
	assert.equal(usage(before.get('cpu'), after.get('cpu')), 50);
	assert.equal(usage(before.get('cpu0'), after.get('cpu0')), 100);
	assert.equal(usage(undefined, after.get('cpu')), null);
	assert.equal(usage(after.get('cpu'), after.get('cpu')), null);
});

test('memory comes in bytes', () => {
	assert.deepEqual(parseMeminfo('MemTotal:       15088616 kB\nMemAvailable:    6890436 kB\nHugePages_Total:       3\n'),
		{ MemTotal: 15088616 * 1024, MemAvailable: 6890436 * 1024, HugePages_Total: 3 });
});

test('network counters, also when a number touches the name', () => {
	const text = `Inter-|   Receive                 |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo:  223129    2077    0    0    0     0          0         0   223129    2077    0    0    0     0       0          0
  wlo1:38273624   70699    0    0    0     0          0         0 24522696   45991    0    4    0     0       0          0`;

	assert.deepEqual(parseNetDev(text), [{ name: 'wlo1', received: 38273624, sent: 24522696 }]);
	assert.deepEqual(parseWireless('Inter-| sta-|   Quality |\n face | tus | link level noise |\n  wlo1: 0000   58.  -52.  -256 0 0 0 0 0 0'),
		[{ name: 'wlo1', signal: -52 }]);
});

test('only whole disks count', () => {
	const text = ['7 0 loop0 1 0 8 0 1 0 8 0', '259 0 nvme0n1 10 0 100 5 10 0 200 5 0 1 1', '259 1 nvme0n1p1 9 0 90 5 9 0 190 5 0 1 1',
		'8 0 sda 1 0 2 5 1 0 4 5 0 1 1', '8 1 sda1 1 0 2 5 1 0 4 5 0 1 1', '252 0 dm-0 1 0 2 5 1 0 4 5 0 1 1', ''].join('\n');

	assert.deepEqual(parseDiskstats(text), { read: 102 * 512, written: 204 * 512 });
});

const rowsOf = text => Object.fromEntries(batteryRows(parseUevent(text)).map(({ id, value }) => [id, value]));

test('a battery that counts energy, and one that counts charge', () => {
	const energy = `POWER_SUPPLY_TYPE=Battery\nPOWER_SUPPLY_STATUS=Discharging\nPOWER_SUPPLY_CYCLE_COUNT=0\nPOWER_SUPPLY_VOLTAGE_NOW=12259000
POWER_SUPPLY_POWER_NOW=8000000\nPOWER_SUPPLY_ENERGY_FULL_DESIGN=40000000\nPOWER_SUPPLY_ENERGY_FULL=36000000
POWER_SUPPLY_ENERGY_NOW=32000000\nPOWER_SUPPLY_CAPACITY=88`;
	const charge = `POWER_SUPPLY_STATUS=Charging\nPOWER_SUPPLY_VOLTAGE_NOW=12000000\nPOWER_SUPPLY_VOLTAGE_MIN_DESIGN=10000000
POWER_SUPPLY_CURRENT_NOW=-2000000\nPOWER_SUPPLY_CHARGE_FULL=5000000\nPOWER_SUPPLY_CHARGE_NOW=2600000`;

	assert.deepEqual(rowsOf(energy),
		{ level: 88, status: 'Discharging', power: 8, left: 14400, health: 90, voltage: 12.259, energy: 32, capacity: 36 });
	assert.deepEqual(rowsOf(charge), { status: 'Charging', power: 24, left: 3600, voltage: 12, energy: 26, capacity: 50 });
	assert.deepEqual(rowsOf('POWER_SUPPLY_STATUS=Full\nPOWER_SUPPLY_CAPACITY=100'), { status: 'Full', level: 100 });
});

test('the battery of a mouse is not the one of the computer', () => {
	assert.ok(isBattery(parseUevent('POWER_SUPPLY_TYPE=Battery\nPOWER_SUPPLY_PRESENT=1')));
	assert.ok(!isBattery(parseUevent('POWER_SUPPLY_TYPE=Battery\nPOWER_SUPPLY_SCOPE=Device')));
	assert.ok(!isBattery(parseUevent('POWER_SUPPLY_TYPE=Mains')));
});

test('sensors have names, and ids that survive a restart', () => {
	const nvme = { chip: 'nvme', files: ['temp1_input', 'temp2_input', 'temp1_label'], labels: { temp1: 'Composite', temp2: 'Sensor 1' } };
	const sensors = nameSensors([
		{ dir: '/h/3', ...nvme }, { dir: '/h/5', chip: 'k10temp', files: ['temp1_input'], labels: { temp1: 'Tctl' } },
		{ dir: '/h/6', ...nvme }, { dir: '/h/7', chip: 'nct6775', files: ['fan10_input', 'fan2_input', 'in0_input', 'pwm1'], labels: {} },
	]);

	assert.deepEqual(sensors.map(({ id }) => id), [
		'temperature/nvme/Composite', 'temperature/nvme/Sensor 1', 'temperature/k10temp/Tctl',
		'temperature/nvme/Composite#2', 'temperature/nvme/Sensor 1#2', 'fan/nct6775/fan2', 'fan/nct6775/fan10', 'voltage/nct6775/in0',
	]);
	assert.deepEqual(sensors.map(({ name }) => name), [
		'SSD', 'SSD Sensor 1', 'Processor Tctl', 'SSD', 'SSD Sensor 1', 'nct6775 2', 'nct6775 10', 'nct6775',
	]);
	assert.equal(sensors[7].path, '/h/7/in0_input');
	assert.equal(headline(sensors).name, 'Processor Tctl');
	assert.equal(headline([]), undefined);
});

test('nvidia-smi, also with what a card does not have', () => {
	const [first, second] = parseSmi('35, 1024, 8192, 61, 45.20, 1500, 30\n0, 10, 2048, 40, [N/A], [N/A], [N/A]\n');

	assert.deepEqual(first.map(({ value }) => value), [35, 2 ** 30, 2 ** 33, 1.5e9, 45.2, 61, 30]);
	assert.deepEqual(second.map(({ id }) => id), ['usage', 'memory', 'memory-total', 'temperature']);
	assert.deepEqual(parseSmi(''), []);
	assert.deepEqual(graphicsRows({}), []);
});

test('numbers read well in every unit', () => {
	const row = (kind, value) => ({ kind, value });

	assert.equal(full(row('percent', 42.4)), '42%');
	assert.equal(full(row('percent', 42.44), { precise: true }), '42.4%');
	assert.equal(full(row('temperature', 50)), '50 °C');
	assert.equal(full(row('temperature', 50), { fahrenheit: true }), '122 °F');
	assert.equal(full(row('bytes', 1536)), '1.5 kB');
	assert.equal(full(row('bytes', 1536), { binary: true }), '1.5 KiB');
	assert.equal(full(row('bytes', 214e9)), '214 GB');
	assert.equal(full(row('bytes', 999.96e6)), '1.0 GB');
	assert.equal(full(row('rate', 0)), '0 B/s');
	assert.equal(full(row('rate', 1.25e6), { bits: true }), '10.0 Mb/s');
	assert.equal(full(row('frequency', 3.94e9)), '3.9 GHz');
	assert.equal(full(row('frequency', 812e6)), '812 MHz');
	assert.equal(full(row('time', 19230)), '5 h 20 min');
	assert.equal(full(row('time', 200000)), '2 d 7 h');
	assert.equal(full(row('load', 0.8)), '0.80');
	assert.equal(full(row('voltage', 1.083)), '1.08 V');
	assert.equal(full(row('voltage', 12.259)), '12.3 V');
	assert.equal(format(row('text', 'Full')).number, 'Full');
	assert.deepEqual([row('percent', 7), row('temperature', 47.6), row('rate', 1.26e6), row('rate', 126e6), row('rate', 5), row('fan', 2430),
		row('fan', 0), row('power', 8.93), row('power', 45.2), row('frequency', 3.94e9), row('time', 19230)].map(value => short(value)),
	['7%', '48°', '1.3M', '126M', '5', '2.4k', '0', '8.9W', '45W', '3.9G', '5h']);
	assert.equal(widest(row('rate', 0), { binary: true, bits: true }, false), '99.9 Mib/s');
});

test('colors warn before it is too late', () => {
	const limits = { heat: 80, use: 80 };
	const levels = rows => rows.map(row => level(row, limits));

	assert.deepEqual(levels([79, 80, 90].map(value => ({ kind: 'temperature', value }))), ['', 'warm', 'hot']);
	assert.deepEqual(levels([79, 80, 90].map(value => ({ kind: 'percent', value, load: true }))), ['', 'warm', 'hot']);
	assert.deepEqual(levels([50, 20, 10].map(value => ({ kind: 'percent', value, low: true }))), ['', 'warm', 'hot']);
	assert.deepEqual(levels([{ kind: 'percent', value: 99 }, { kind: 'rate', value: 1e9 }]), ['', '']);
});

test('one ring stands for all of them', () => {
	const rows = [{ kind: 'rate', value: 1e9 }, { kind: 'percent', value: 40 }, { kind: 'temperature', value: 60 }, { kind: 'percent', value: 90, low: true }];

	assert.equal(highest(rows), rows[2]);
	assert.equal(highest(rows.slice(0, 1)), rows[0]);
	assert.equal(highest([]), undefined);
	assert.equal(part(rows[0]), null);
	assert.equal(part({ kind: 'temperature', value: 120 }), 1);
});

test('tiles leave no holes', () => {
	assert.deepEqual(arrange([2, 1, 1, 1, 2, 2, 1], 4).map(({ row, column, span }) => [row, column, span].join('')),
		['002', '021', '031', '101', '113', '202', '222']);
	assert.deepEqual(arrange([], 4), []);
});
