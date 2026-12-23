// Opens apps of every toolkit in one of the situations of tests/readable.sh, and reads how solid they are.
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import { uninstallExtension } from 'resource:///org/gnome/shell/ui/extensionDownloader.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { ExtensionState } from 'resource:///org/gnome/shell/misc/extensionUtils.js';

const GLASS = 'glass-surfaces@samvivan';
const OTHER = 'other-test@samvivan';
const root = GLib.getenv('GLASS_TEST_ROOT');
const out = GLib.getenv('GLASS_TEST_OUT');
const phase = GLib.getenv('GLASS_TEST_PHASE');
const variant = GLib.getenv('VARIANT');
const stylesheet = `${GLib.get_user_config_dir()}/gtk-4.0/gtk.css`;
const interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });

const sleep = ms => new Promise(resolve => GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, resolve));

function check(condition, message) {
	if (!condition) {
		throw new Error(`${phase}: ${message}`);
	}
}

async function until(condition, message) {
	for (let i = 0; i < 150; i++) {
		if (condition()) {
			return;
		}
		await sleep(100);
	}
	check(false, message);
}

async function shoot(name) {
	const stream = Gio.File.new_for_path(`${out}/${phase}-${name}.png`).replace(null, false, Gio.FileCreateFlags.NONE, null);

	await new Shell.Screenshot().screenshot(false, stream);
	stream.close(null);
}

function run(...command) {
	const process = Gio.Subprocess.new(command, Gio.SubprocessFlags.NONE);

	return new Promise((resolve, reject) => process.wait_check_async(null, (_process, result) => {
		try {
			resolve(process.wait_check_finish(result));
		} catch (error) {
			reject(new Error(`${command.join(' ')}: ${error.message}`));
		}
	}));
}

const windows = () => global.get_window_actors().filter(({ meta_window: window }) => window.window_type === Meta.WindowType.NORMAL);

async function start(command) {
	const before = windows();
	const found = () => windows().find(actor => !before.includes(actor));

	// Without a settings portal here, libadwaita does not learn about the dark style by itself.
	GLib.spawn_command_line_async('env WAYLAND_DISPLAY=glass-test GDK_BACKEND=wayland '
		+ `ADW_DEBUG_COLOR_SCHEME=prefer-${variant.toLowerCase()} ${command}`);
	await until(found, `${command} did not open a window`);
	await sleep(2000);
	return found();
}

/** The part of the inside of a window that lets more through than the eye would notice. */
async function seeThrough(actor) {
	const texture = actor.get_texture().get_texture().get_plane(0);
	const frame = actor.meta_window.get_frame_rect();
	const buffer = actor.meta_window.get_buffer_rect();
	const stream = Gio.MemoryOutputStream.new_resizable();

	// Without the round corners, and the arrow of a popover.
	await Shell.Screenshot.composite_to_stream(texture, frame.x - buffer.x + 24, frame.y - buffer.y + 24,
		frame.width - 48, frame.height - 48, 1, null, 0, 0, 1, stream);
	stream.close(null);

	const image = GdkPixbuf.Pixbuf.new_from_stream(Gio.MemoryInputStream.new_from_bytes(stream.steal_as_bytes()), null);

	if (!image.has_alpha) {
		return 0;
	}

	const data = image.get_pixels();
	let clear = 0;

	for (let y = 0; y < image.height; y++) {
		for (let x = 0; x < image.width; x++) {
			clear += data[y * image.rowstride + x * 4 + 3] < 240 ? 1 : 0;
		}
	}

	return clear / image.width / image.height;
}

const keyboard = () => global.stage.context.get_backend().get_default_seat()
	.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);

async function tap(device, key) {
	for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED]) {
		device.notify_keyval(GLib.get_monotonic_time(), key, state);
	}
	await sleep(1000);
}

/** Opens new apps over a page of text, and checks all of them. */
async function checkApps(name, glass) {
	const judge = async (actor, app) => {
		const part = await seeThrough(actor);

		console.log(`TEST ${phase} ${name} ${app}: ${(part * 100).toFixed(1)}% see-through`);
		check(glass ? part > 0.3 : part < 0.001, `${name}: ${(part * 100).toFixed(1)}% of ${app} is see-through`);
	};
	const failures = [];
	const attempt = (...args) => judge(...args).catch(error => failures.push(error.message));

	const editor = await start('gnome-text-editor --standalone /usr/share/common-licenses/GPL-3');

	editor.meta_window.move_resize_frame(true, 100, 60, 1400, 900);
	await sleep(700);
	await attempt(editor, 'Text Editor');

	const device = keyboard();

	editor.meta_window.activate(global.get_current_time());
	await until(() => editor.meta_window.has_focus(), `${name}: Text Editor got no focus`);
	await sleep(300);
	await tap(device, Clutter.KEY_F10);

	const menu = () => global.get_window_actors().find(({ meta_window: window }) =>
		[Meta.WindowType.POPUP_MENU, Meta.WindowType.DROPDOWN_MENU].includes(window.window_type));

	await until(menu, `${name}: Text Editor opened no menu`);
	await sleep(500);
	await attempt(menu(), 'the menu of Text Editor');
	await tap(device, Clutter.KEY_Escape);

	const apps = [['adw-app.py', 'libadwaita', 160], ['gtk3-app.py', 'GTK 3', 740], ['gtk4-app.py', 'GTK 4', 1120]];

	for (const [file, app, x] of apps) {
		const actor = await start(`python3 ${root}/tests/${file}`);
		const { width, height } = actor.meta_window.get_frame_rect();

		actor.meta_window.move_resize_frame(true, x, 200, Math.min(width, 560), height);
		await sleep(700);
		await attempt(actor, app);
	}

	await shoot(name);

	for (const actor of windows()) {
		actor.meta_window.kill();
	}

	await until(() => !windows().length, `${name}: apps did not close`);
	check(!failures.length, `\n  ${failures.join('\n  ')}`);
}

const state = () => Main.extensionManager.lookup(GLASS)?.state;
const styles = () => {
	const file = Gio.File.new_for_path(stylesheet);
	const info = file.query_info('etag::value,unix::inode', Gio.FileQueryInfoFlags.NONE, null);

	return [info.get_etag(), info.get_attribute_uint64('unix::inode'), interfaceSettings.get_string('gtk-theme')].join(' ');
};

const phases = {
	/** Installed and turned on in a Shell that is already running. */
	async installed() {
		await run(`${root}/install.sh`, variant.toLowerCase());
		await run(`${root}/settings.py`, 'on', variant.toLowerCase());
		await sleep(1000);
		check(state() !== ExtensionState.ACTIVE, 'the extension should need a new login');
		await checkApps('before-login', false);
	},

	/** The next login: glass, also after locking, until it is turned off or fails. */
	async active() {
		check(state() === ExtensionState.ACTIVE, 'the extension does not run');
		await checkApps('glass', true);

		const before = styles();
		const seen = new Set();
		const monitor = Gio.File.new_for_path(stylesheet).get_parent().monitor_directory(Gio.FileMonitorFlags.NONE, null);

		monitor.connect('changed', (_monitor, file) => seen.add(file.get_basename()));
		interfaceSettings.connect('changed::gtk-theme', () => seen.add(interfaceSettings.get_string('gtk-theme')));

		// What the lock screen does.
		Main.sessionMode.pushMode('unlock-dialog');
		await until(() => Main.extensionManager.lookup(OTHER).state === ExtensionState.INACTIVE, 'the lock screen left the other extension on');
		await sleep(1000);

		const glass = Main.extensionManager.lookup(GLASS).stateObj;

		check(state() === ExtensionState.ACTIVE && glass._locked, 'the lock screen turned the extension off');
		check(!glass._panes.size && !glass._windows && !glass._docks.length, 'the lock screen has glass that looks through to windows');
		check(styles() === before, 'locking changed the theme');
		Main.sessionMode.popMode('unlock-dialog');
		await until(() => glass._windows && state() === ExtensionState.ACTIVE, 'unlocking left the glass off');
		await until(() => Main.extensionManager.lookup(OTHER).state === ExtensionState.ACTIVE, 'unlocking left the other extension off');

		// The Shell restarts every extension that was turned on after this one.
		Main.extensionManager.disableExtension(OTHER);
		await until(() => Main.extensionManager.lookup(OTHER).state === ExtensionState.INACTIVE, 'the other extension stayed on');
		await sleep(1500);
		check(state() === ExtensionState.ACTIVE, 'the extension did not come back');
		check(styles() === before && !seen.size, `locking or another extension changed ${[...seen].join(', ') || 'the theme'}`);
		monitor.cancel();

		Main.extensionManager.disableExtension(GLASS);
		await until(() => state() === ExtensionState.INACTIVE, 'the extension stayed on');
		await sleep(500);
		await checkApps('turned-off', false);

		Main.extensionManager.enableExtension(GLASS);
		await until(() => state() === ExtensionState.ACTIVE, 'the extension stayed off');
		await sleep(500);
		check(styles().endsWith(before.split(' ').at(-1)), 'the theme did not come back');
		await checkApps('turned-on', true);

		// Turned off while locked.
		Main.sessionMode.pushMode('unlock-dialog');
		await sleep(700);
		Main.extensionManager.disableExtension(GLASS);
		await until(() => state() === ExtensionState.INACTIVE, 'the extension stayed on while locked');
		await sleep(500);
		await checkApps('turned-off-locked', false);
		Main.extensionManager.enableExtension(GLASS);
		await until(() => state() === ExtensionState.ACTIVE, 'the extension stayed off while locked');

		// An error while unlocking. Last, because nothing recovers from it before the next login.
		const last = Main.extensionManager.lookup(GLASS).stateObj;

		last._sync = () => {
			throw new Error('on purpose, from the test');
		};
		Main.sessionMode.popMode('unlock-dialog');
		await sleep(1000);
		delete last._sync;
		await checkApps('failed', false);
	},

	/** A login into a Shell that refuses the extension, after one that ended without a word. */
	async newer() {
		check(state() === ExtensionState.OUT_OF_DATE, `the extension is in state ${state()}`);
		await checkApps('gnome-52', false);
	},

	/** Removed while it runs, the way the Extensions app does it. */
	async removed() {
		check(state() === ExtensionState.ACTIVE, 'the extension does not run');
		check(styles().endsWith('-Clear'), 'there was no glass to take back');
		check(uninstallExtension(GLASS), 'the Shell did not remove the extension');
		await until(() => !Main.extensionManager.lookup(GLASS), 'the extension is still there');
		await sleep(500);
		await checkApps('removed', false);
	},
};

export default class ReadableTest extends Extension {
	enable() {
		// Unlocking comes back here.
		if (this._started) {
			return;
		}

		this._started = true;

		GLib.timeout_add_seconds_once(GLib.PRIORITY_DEFAULT, 4, async () => {
			let result = 'PASS';

			try {
				Main.overview.hide();
				await sleep(1500);
				await phases[phase]();
			} catch (error) {
				result = `FAIL: ${error.message}`;
			}

			GLib.file_set_contents(`${out}/${phase}.txt`, `${result}\n`);
			// Like a crash or a power cut, so nothing gets the chance to clean up.
			GLib.spawn_command_line_async(`kill -9 ${new Gio.Credentials().get_unix_pid()}`);
		});
	}

	disable() {}
}
