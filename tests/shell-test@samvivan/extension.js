// Drives a throwaway headless Shell: opens each glass surface, checks its pane and takes a screenshot.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as AltTab from 'resource:///org/gnome/shell/ui/altTab.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import { AppFolderDialog } from 'resource:///org/gnome/shell/ui/appDisplay.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import { QuickMenuToggle, QuickSlider, SystemIndicator } from 'resource:///org/gnome/shell/ui/quickSettings.js';

const GLASS = 'glass-surfaces@samvivan';
const out = GLib.getenv('GLASS_TEST_OUT');

const sleep = ms => new Promise(resolve =>
	GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, resolve));

async function shoot(name) {
	console.log(`TEST ${name}`);
	const stream = Gio.File.new_for_path(`${out}/${name}.png`)
		.replace(null, false, Gio.FileCreateFlags.NONE, null);

	await new Shell.Screenshot().screenshot(false, stream);
	stream.close(null);
}

function check(condition, message) {
	if (!condition) {
		throw new Error(message);
	}
}

function checkPane(target, name) {
	const pane = Main.extensionManager.lookup(GLASS).stateObj._panes.get(target);

	check(pane?.mapped, `${name}: no visible pane`);
	check(pane.has_allocation(), `${name}: pane was never laid out`);
	check(target.has_style_class_name('glass-surface'), `${name}: solid background still on`);

	const [px, py] = pane.get_transformed_position();
	const [tx, ty] = target.get_transformed_position();

	check(Math.abs(px - tx) < 1 && Math.abs(py - ty) < 1, `${name}: pane at ${px},${py}, target at ${tx},${ty}`);
	check(pane.width === target.width && pane.height === target.height, `${name}: pane has another size`);
}

/** Values over time, one per frame or so. */
async function watch(read, ms) {
	const values = [];

	for (const end = GLib.get_monotonic_time() + ms * 1000; GLib.get_monotonic_time() < end;) {
		values.push(read());
		await sleep(12);
	}

	return values;
}

function find(actor, matches) {
	return matches(actor) ? actor : actor.get_children().reduce((found, child) => found ?? find(child, matches), null);
}

/** Controls that need hardware, which the test Shell cannot reach. They switch nothing. */
function addControls(quickSettings) {
	const indicator = new SystemIndicator();
	const toggle = (title, checked) => new QuickMenuToggle({
		title, subtitle: 'Test', iconName: 'network-wireless-symbolic', toggleMode: true, checked,
	});
	const on = toggle('On', true);
	const slider = new QuickSlider({ iconName: 'audio-volume-high-symbolic', iconReactive: true, menuEnabled: true });

	on.menu.setHeader('network-wireless-symbolic', 'Networks', 'Test');
	['One', 'Two'].forEach(name => on.menu.addAction(name, () => {}));
	slider.slider.value = 0.6;
	indicator.quickSettingsItems.push(on, toggle('Off', false), slider);
	quickSettings.addExternalIndicator(indicator, 2);

	return { on, slider };
}

const sleepUntilStill = dock => async () => {
	for (let i = 0; i < 40 && (i < 3 || dock._timeline.is_playing()); i++) {
		await sleep(100);
	}
};

async function checkDockItems(dock, tiles, still) {
	const calculator = tiles().find(({ item }) => item.child.app?.get_id().includes('Calculator'))?.item;

	if (calculator) {
		const source = new MessageTray.Source({ title: 'Calculator' });

		source.app = calculator.child.app;
		Main.messageTray.add(source);

		for (const title of ['One', 'Two']) {
			source.addNotification(new MessageTray.Notification({ source, title, urgency: MessageTray.Urgency.LOW }));
		}

		check(tiles().some(({ item }) => item === calculator), 'badge: the icon left the row');
		check(calculator._badge.visible && calculator._badge.text === '2', `badge: shows ${calculator._badge.text}`);
		await sleep(300);
		await shoot('dock-badge');
		source.destroy();
		check(!calculator._badge.visible, 'badge: still there without notifications');
	}

	// A drive that comes and goes.
	const real = dock._volumes;
	const calls = [];
	const mount = {
		is_shadowed: () => false, get_name: () => 'Test drive', get_icon: () => Gio.ThemedIcon.new('drive-removable-media'),
		get_root: () => Gio.File.new_for_path('/tmp'), can_eject: () => true, can_unmount: () => true,
		eject_with_operation: async () => calls.push('eject'), connect: () => 0, disconnect: () => {},
	};
	const count = tiles().length;

	dock._volumes = { get_mounts: () => [...real.get_mounts(), mount] };
	dock._syncDrives();
	await still();
	check(tiles().length === count + 1, 'drive: not in the dock');

	const drive = dock._places.find(({ uri }) => uri === 'file:///tmp');

	drive.popupMenu();
	await sleep(600);
	check(dock._menuOpen, 'drive: menu did not open');
	check(drive.child.scale_x > 1.2, 'drive: not highlighted while its menu is open');
	await shoot('dock-drive');
	drive._menu.close();
	dock._volumes = real;
	dock._syncDrives();
	await still();
	check(tiles().length === count, 'drive: still in the dock');

	// Downloads list the latest file first.
	const downloads = dock._places[0];

	await downloads.activate();
	await sleep(600);
	checkPane(downloads._menu.box, 'downloads');
	check(downloads._menu._getMenuItems()[0].label.text.startsWith('a report'), 'downloads: wrong order');
	await shoot('dock-downloads');
	downloads._menu.close();
	await still();
}

// With a real pointer: click, drag and drop, fullscreen.
async function checkDockInput(dock, tiles, window, move, press) {
	const still = sleepUntilStill(dock);
	const spot = item => [item.get_transformed_position()[0] + item.width / 2, item.get_transformed_position()[1] + 30];
	const calculator = () => tiles().find(({ item }) => item.child.app?.get_id().includes('Calculator')).item;

	// The window is poured into its icon, and comes back whole.
	const actor = window.get_compositor_private();
	const icon = calculator().get_transformed_position()[0];

	window.minimize();
	await sleep(100);
	check(actor.get_effects().length === 1, 'lamp: does not run');
	await sleep(80);
	await shoot('lamp-minimize');
	const [found, target] = window.get_icon_geometry();
	check(found && Math.abs(target.x - icon) < 2, `lamp: goes to ${target.x} instead of ${icon}`);
	await sleep(700);
	check(!actor.visible && !actor.get_effects().length && actor.opacity === 255, 'lamp: window still there');
	move(...spot(calculator()));
	await still();
	press(true);
	await sleep(60);
	press(false);
	await sleep(130);
	await shoot('lamp-restore');
	await sleep(1300);
	check(!window.minimized, 'click: the app did not come back');
	check(actor.visible && !actor.get_effects().length && actor.opacity === 255 && actor.scale_x === 1, 'lamp: window did not come back whole');

	// Changed its mind halfway.
	window.minimize();
	await sleep(120);
	window.activate(global.get_current_time());
	await sleep(1500);
	check(actor.visible && !actor.get_effects().length && actor.scale_x === 1, 'lamp: stuck after turning back halfway');

	const favorites = () => global.settings.get_strv('favorite-apps');
	const before = favorites();
	const [first, , , fourth] = tiles().map(({ item }) => item);
	const id = first.child.app.get_id();

	move(...spot(first));
	await still();
	press(true);
	const [fromX, y] = spot(first);
	const [toX] = spot(fourth);

	for (let part = 0; part <= 20; part++) {
		move(fromX + (toX - fromX) * part / 20, y);
		await sleep(30);
	}

	await shoot('dock-drag');
	press(false);
	await sleep(1500);
	check(favorites().indexOf(id) === 3, `drag: favorites are ${favorites()}`);
	check(tiles()[0].item.child.app.get_id() === favorites()[0], 'drag: the dock shows another order');
	global.settings.set_strv('favorite-apps', before);
	move(800, 200);
	await still();

	window.make_fullscreen();
	await sleep(1200);
	check(!dock.mapped, 'fullscreen: the dock is still there');
	window.unmake_fullscreen();
	await sleep(1800);
	check(dock.mapped, 'fullscreen: the dock did not return');
}

async function checkDock() {
	const { _docks: [dock] } = Main.extensionManager.lookup(GLASS).stateObj;
	const pointer = global.stage.context.get_backend().get_default_seat()
		.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
	const { primaryMonitor: monitor } = Main.layoutManager;
	const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
	const tiles = () => dock._row().filter(({ item }) => item.child);
	const scales = () => tiles().map(({ item }) => item.child.scale_x);
	const centerX = monitor.x + monitor.width / 2;
	const bottom = monitor.y + monitor.height;
	const window = global.get_window_actors().map(actor => actor.meta_window)
		.find(candidate => candidate.window_type === Meta.WindowType.NORMAL);

	// On a small screen the app starts out over the dock.
	window?.move_frame(true, Math.round(centerX - window.get_frame_rect().width / 2), monitor.y + 40);
	await sleep(1500);

	check(dock.visible && dock.translation_y === 0, 'dock: not shown on an empty desktop');
	check(!dock._timeline.is_playing(), 'dock: still animating at rest');
	checkPane(dock._background, 'dock');
	check(tiles().length > 3 && scales().every(scale => scale === 1), `dock: icons at ${scales()}`);
	await shoot('dock');

	await checkDockItems(dock, tiles, sleepUntilStill(dock));

	const target = tiles()[1];
	const x = dock.get_transformed_position()[0] + target.center;

	move(x, bottom - 45);
	await sleep(120);
	await shoot('dock-moving');
	await sleep(1500);
	check(dock.hover, 'dock: pointer not noticed');
	check(target.item.child.scale_x > 1.3, `dock: icon below the pointer at ${target.item.child.scale_x}`);
	check(Math.abs(target.item.translation_x) < 2, `dock: icon slid ${target.item.translation_x} away from the pointer`);
	check(target.item.label.visible, 'dock: no label');
	check(!dock._timeline.is_playing(), 'dock: still animating below a resting pointer');
	await shoot('dock-hover');

	tiles()[1].item.child.popupMenu?.();
	await sleep(700);
	move(centerX, 200);
	await sleep(700);
	check(dock.visible && dock._menuOpen, 'dock: left while its menu was open');
	await shoot('dock-menu');
	tiles()[1].item.child._menu?.close();
	await sleep(1500);
	check(scales().every(scale => scale === 1), `dock: icons stayed at ${scales()}`);

	// A window over the dock sends it away, the screen edge brings it back.
	if (window) {
		await checkDockInput(dock, tiles, window, move, pressed => pointer.notify_button(
			GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
			pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED));

		const frame = window.get_frame_rect();

		window.move_frame(true, Math.round(centerX - frame.width / 2), bottom - frame.height);
		await sleep(1800);
		check(!dock.visible, 'dock: still there below a window');
		move(centerX, bottom - 1);
		await sleep(330);
		await shoot('dock-rising');
		await sleep(1500);
		check(dock.visible && dock.translation_y === 0, 'dock: the screen edge did not bring it back');
		await shoot('dock-over-window');
		move(centerX, 200);
		await sleep(1800);
		check(!dock.visible, 'dock: did not leave again');
		window.move_frame(true, frame.x, frame.y);
		await sleep(1500);
		check(dock.visible, 'dock: did not return to the free desktop');
	}

	Main.overview.show();
	await sleep(1500);
	check(!dock.visible, 'dock: still there in the overview');
	Main.overview.hide();
	await sleep(1800);
	check(dock.visible, 'dock: gone after the overview');
}

// Opens real apps and looks at the glass behind their windows.
// GPU time of the Shell itself, in percent of one second.
const gpu = () => {
	const clients = new Map();

	for (const info of Gio.File.new_for_path('/proc/self/fdinfo').enumerate_children('standard::name', 0, null)) {
		const name = info.get_name();
		let text = '';

		try {
			text = new TextDecoder().decode(GLib.file_get_contents(`/proc/self/fdinfo/${name}`)[1]);
		} catch {}

		const time = text.match(/drm-engine-gfx:\s+(\d+)/)?.[1];

		if (time) {
			clients.set(text.match(/drm-client-id:\s+(\d+)/)[1], Number(time));
		}
	}

	return [...clients.values()].reduce((sum, time) => sum + time, 0);
};
const measure = async work => {
	const time = GLib.get_monotonic_time();
	const before = gpu();

	await work();
	return ((gpu() - before) / 10 / (GLib.get_monotonic_time() - time)).toFixed(1);
};

async function checkWindows() {
	const glass = () => Main.extensionManager.lookup(GLASS).stateObj._windows;
	const windows = () => global.get_window_actors().filter(({ meta_window: window }) =>
		[Meta.WindowType.NORMAL, Meta.WindowType.DIALOG].includes(window.window_type));
	// Until the app has drawn, the Shell has put its window somewhere and the window has stopped swinging.
	// Before that a move is lost, and the glass is measured halfway.
	const rest = async actor => {
		const { meta_window: window } = actor;
		let last = '';

		for (let i = 0, still = 0; i < 200; i++) {
			const { x, y, width, height } = window.get_frame_rect();
			const now = [x, y, width, height].join();

			still = now === last && actor.mapped && width && actor.scale_x === 1 && actor.scale_y === 1 ? still + 1 : 0;
			last = now;

			if (still === 6) {
				return;
			}

			await sleep(50);
		}

		throw new Error(`${window.title} does not come to rest: ${last}, scale ${actor.scale_x},${actor.scale_y}`);
	};
	const start = async command => {
		const before = windows();
		const begin = GLib.get_monotonic_time();

		GLib.spawn_command_line_async(`env WAYLAND_DISPLAY=glass-test GDK_BACKEND=wayland ${command}`);

		// On a busy computer without a graphics card, Files alone takes over 10 seconds.
		for (let i = 0; i < 300; i++) {
			await sleep(100);

			const actor = windows().find(candidate => !before.includes(candidate));

			if (actor) {
				console.log(`TEST ${command} opened after ${Math.round((GLib.get_monotonic_time() - begin) / 1000)} ms`);
				await rest(actor);
				await sleep(1200);
				return actor;
			}
		}

		throw new Error(`${command} did not open a window`);
	};
	/** An app may refuse to become that small, but it has to go there. */
	const place = async (actor, x, y, width, height) => {
		const { meta_window: window } = actor;
		const there = () => window.get_frame_rect().x === x && window.get_frame_rect().y === y;

		window.move_resize_frame(true, x, y, width, height);
		await sleep(400);

		// The window only moves once the app has drawn the new size.
		for (let i = 0; i < 100 && !there(); i++) {
			await sleep(100);
		}

		check(there(), `${window.title} did not go to ${x},${y}`);
		await rest(actor);
		return window.get_frame_rect();
	};
	const checkGlass = (actor, name) => {
		const pane = glass()._panes.get(actor);
		const frame = actor.meta_window.get_frame_rect();

		check(pane?.visible, `${name}: no glass`);

		const [x, y] = pane.get_transformed_position();

		check(Math.abs(x - frame.x) < 1 && Math.abs(y - frame.y) < 1, `${name}: glass at ${x},${y}, window at ${frame.x},${frame.y}`);
		check(pane.width === frame.width && pane.height === frame.height, `${name}: glass has another size`);
		return pane;
	};

	Main.overview.hide();
	const files = await start('nautilus --new-window /usr/share');
	const filesFrame = await place(files, 60, 60, 900, 600);
	checkGlass(files, 'files');
	await shoot('window-files');

	const editor = await start('gnome-text-editor /usr/share/common-licenses/MIT /etc/os-release');
	await place(editor, 700, 300, 800, 560);
	const pane = checkGlass(editor, 'editor');
	check(pane._clones.size === 1, `editor: sees ${pane._clones.size} windows behind it`);
	await shoot('window-editor');

	const keyboard = global.stage.context.get_backend().get_default_seat()
		.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
	const hold = state => keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Super_L, state);

	// Dragged with Super.
	const pointer = global.stage.context.get_backend().get_default_seat()
		.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
	const point = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
	const press = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
	const startFrame = editor.meta_window.get_frame_rect();
	const [grabX, grabY] = [startFrame.x + startFrame.width / 2, startFrame.y + 24];

	point(grabX, grabY);
	await sleep(300);
	hold(Clutter.KeyState.PRESSED);
	await sleep(50);
	press(Clutter.ButtonState.PRESSED);
	await sleep(150);

	const widths = [];

	for (let part = 0; part <= 30; part++) {
		point(grabX - part * 12, grabY);
		await sleep(16);
		widths.push(editor.scale_x);

		if (part === 20) {
			await shoot('motion-drag');
		}
	}

	press(Clutter.ButtonState.RELEASED);
	hold(Clutter.KeyState.RELEASED);
	check(editor.meta_window.get_frame_rect().x < startFrame.x - 200, 'motion: the window was not dragged');
	check(Math.max(...widths) > 1.005 && Math.max(...widths) < 1.06, `motion: dragged window stretched to ${Math.max(...widths)}`);
	await sleep(1200);
	check(editor.scale_x === 1 && editor.scale_y === 1, `motion: window stayed at ${editor.scale_x},${editor.scale_y}`);
	await place(editor, 700, 300, 800, 560);

	// Its menu is a window of its own.
	editor.meta_window.activate(global.get_current_time());
	await sleep(300);

	for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED]) {
		keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_F10, state);
	}

	await sleep(1000);

	const popup = global.get_window_actors().find(({ meta_window: window }) => window.window_type === Meta.WindowType.POPUP_MENU
		|| window.window_type === Meta.WindowType.DROPDOWN_MENU);

	await shoot('window-popover');
	check(popup, 'editor: no menu window');
	const { _insets: insets } = glass()._panes.get(popup) ?? {};

	// The arrow takes 12 pixels, give or take the outline.
	check(insets && Math.abs(insets.top - 12) < 2 && Math.max(insets.left, insets.right, insets.bottom) < 2, `popover: glass inset by ${JSON.stringify(insets)}`);

	for (const state of [Clutter.KeyState.PRESSED, Clutter.KeyState.RELEASED]) {
		keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, state);
	}

	await sleep(500);
	await place(editor, filesFrame.x + filesFrame.width + 20, 300, 600, 560);
	check(pane._clones.size === 0, 'editor: still sees a window it no longer overlaps');

	const settings = await start('gnome-control-center background');
	await place(settings, 240, 180, 980, 640);
	await shoot('window-settings');
	checkGlass(settings, 'settings app');

	const old = await start(`python3 ${GLib.getenv('GLASS_TEST_ROOT')}/tests/gtk3-app.py`);
	await place(old, 1080, 120, 420, 460);
	checkGlass(old, 'GTK 3');
	await shoot('window-gtk3');

	const adwaita = await start(`python3 ${GLib.getenv('GLASS_TEST_ROOT')}/tests/adw-app.py`);

	await place(adwaita, 520, 160, 560, 620);
	checkGlass(adwaita, 'Adwaita');
	await shoot('window-cards');
	await sleep(3500);
	await shoot('window-dialog');
	adwaita.meta_window.delete(global.get_current_time());
	await sleep(800);

	// An open dialog may keep its window.
	if (windows().includes(adwaita)) {
		adwaita.meta_window.kill();
		await sleep(500);
	}

	settings.meta_window.maximize();
	await sleep(1000);
	check(!glass()._panes.get(files).visible, 'glass left behind a window that covers it');
	check(checkGlass(settings, 'maximized')._radius === 0, 'maximized: round corners');
	await shoot('window-maximized');
	settings.meta_window.unmaximize();
	await sleep(800);
	Main.overview.show();
	await sleep(1500);
	await shoot('window-overview');
	Main.overview.hide();
	await sleep(1000);

	const a11y = new Gio.Settings({ schema_id: 'org.gnome.desktop.a11y.interface' });

	a11y.set_boolean('high-contrast', true);
	await sleep(1500);
	check(!checkGlass(old, 'high contrast')._lens.visible, 'high contrast: still glass');
	await shoot('window-high-contrast');
	a11y.set_boolean('high-contrast', false);
	await sleep(1500);
	check(checkGlass(old, 'after high contrast')._lens.visible, 'glass did not come back after high contrast');

	const drag = async () => {
		for (let i = 0; i < 240; i++) {
			settings.meta_window.move_frame(true, 240 + i % 120, 180 + i % 60);
			await sleep(16);
		}
	};
	const idle = () => sleep(3000);

	console.log(`GPU with glass: idle ${await measure(idle)}%, dragging ${await measure(drag)}%`);

	const preferences = Main.extensionManager.lookup(GLASS).stateObj._settings;

	preferences.set_string('save-power', 'always');
	await sleep(1500);
	check(checkGlass(files, 'saving power')._clones.size === 0, 'saving power: windows behind the glass');
	await shoot('window-frugal');
	console.log(`GPU saving power: idle ${await measure(idle)}%, dragging ${await measure(drag)}%`);
	preferences.reset('save-power');
	await sleep(1500);
	checkGlass(files, 'no longer saving power');
	Main.extensionManager.lookup(GLASS).stateObj._windows.destroy();
	await sleep(500);
	console.log(`GPU without glass: idle ${await measure(idle)}%, dragging ${await measure(drag)}%`);
	Main.extensionManager.lookup(GLASS).stateObj._windows = null;
	Main.extensionManager.lookup(GLASS).stateObj._sync();
	await sleep(1500);

	for (const actor of windows()) {
		actor.meta_window.delete(global.get_current_time());
	}

	await sleep(1200);
	check(windows().every(actor => !glass()._panes.get(actor)), 'glass left behind closed windows');
}

// The blur on every background, without anything else in the way.
/** How long `act` takes to show, and until everything stands still again, in ms. */
async function response(act, name) {
	const { _jellies: jellies, _borrowed: borrowed } = Main.extensionManager.lookup(GLASS).stateObj._motions[0];
	const moving = () => [...jellies.values(), ...borrowed]
		.some(jelly => jelly._springs.some(spring => spring.velocity || spring.value !== spring.target));
	const start = GLib.get_monotonic_time();
	const since = () => (GLib.get_monotonic_time() - start) / 1000;
	let first = 0;
	let last = 0;

	act();

	while (since() < 1500) {
		if (moving()) {
			first ||= since();
			last = since();
		}

		await sleep(4);
	}

	console.log(`RESPONSE ${name}: starts after ${first.toFixed()} ms, rests after ${last.toFixed()} ms`);
	check(first && first < 100 && last < 900, `motion: ${name} starts after ${first} ms and rests after ${last} ms`);
}

const drifts = actor => [Math.abs(actor.translation_x) + Math.abs(actor.translation_y), ...actor.get_children().map(drifts)]
	.reduce((most, drift) => Math.max(most, drift), 0);

/** Watches the contents of `surface` pour out for `duration`. */
async function poured(surface, name, duration) {
	const seen = await watch(() => drifts(surface), duration);

	check(Math.max(...seen) > 4, `motion: ${name} does not pour out, ${Math.max(...seen)}`);
}

async function checkBlur() {
	const glass = Main.extensionManager.lookup(GLASS).stateObj;
	const { overviewGroup, panelBox } = Main.layoutManager;
	const { controls } = Main.overview._overview;

	check(panelBox.get_first_child() === glass._panelBlur, 'panel: no blur');
	check(glass._panelBlur.height === Main.panel.height && glass._panelBlur.width === Main.panel.width,
		`panel: blur is ${glass._panelBlur.width}x${glass._panelBlur.height}`);
	await shoot('blur-panel');

	Main.overview.show();
	await sleep(1200);
	check(overviewGroup.get_first_child() === glass._wallpaper, 'overview: no blur');
	check(glass._wallpaper.get_n_children() === Main.layoutManager.monitors.length, 'overview: a monitor without blur');
	check(glass._panelBlur.opacity === 0, 'overview: panel is blurred twice');
	await shoot('blur-overview');

	Main.overview.dash.showAppsButton.checked = true;
	await sleep(1200);
	await shoot('blur-app-grid');

	const [folder] = controls.appDisplay._folderIcons;

	// Everything else draws back and out of focus.
	const blur = () => Main.overview._overview.get_effects().find(effect => effect instanceof Shell.BlurEffect);
	const sharp = () => controls.scale_x === 1 && !blur().enabled;

	check(sharp(), 'folder: blur without a folder');
	folder.open();
	await sleep(1000);
	check(Math.abs(controls.scale_x - 0.9) < 0.01 && blur().enabled && blur().radius > 20,
		`folder: no depth, ${controls.scale_x} and ${blur().radius}`);
	await shoot('blur-folder');
	checkPane(folder._dialog._viewBox, 'folder');
	check(folder._dialog.background_color.alpha === 0, 'folder: the rest of the screen went dark');
	folder._dialog.popdown();
	await sleep(1000);
	check(sharp(), 'folder: the rest did not come back');
	folder.open();
	await sleep(400);
	Main.overview.hide();
	await sleep(1200);
	check(sharp(), 'folder: still blurred after the overview closed');
	Main.overview.show();
	await sleep(1000);
	check(sharp(), 'folder: blurred in the next overview');

	Main.overview.searchEntry.set_text('set');
	await sleep(1800);
	await shoot('blur-search');
	Main.overview.searchEntry.set_text('');
	Main.overview.hide();
	await sleep(1000);
	check(glass._panelBlur.opacity === 255, 'panel: blur did not come back');

	// Between two workspaces.
	const animation = Main.wm._workspaceAnimation;

	animation._prepareWorkspaceSwitch();
	animation._switchData.monitors.forEach(group => (group.progress = 0.5));
	await sleep(400);
	check(glass._switchWallpaper?.mapped, 'workspace switch: no blur');
	await shoot('blur-workspaces');
	animation._finishWorkspaceSwitch(animation._switchData);
	check(!glass._switchWallpaper, 'workspace switch: blur left behind');

	const popup = new AltTab.AppSwitcherPopup();

	if (popup.show(false, 'switch-applications', 0)) {
		await sleep(700);
		checkPane(popup._switcherList, 'switcher');
		await shoot('blur-switcher');
	}

	popup.destroy();
	await sleep(300);

	const dialog = new ModalDialog.ModalDialog();

	dialog.contentLayout.add_child(new Dialog.MessageDialogContent({ title: 'Restart', description: 'Text on glass has to stay readable.' }));
	dialog.setButtons([{ label: 'Cancel', action: () => {} }, { label: 'Restart', action: () => {} }]);
	dialog.open();
	await poured(dialog.dialogLayout, 'dialog', 900);
	checkPane(dialog.dialogLayout._dialog, 'dialog');
	await shoot('blur-dialog');
	dialog.close();
	await sleep(500);

	const screenshot = poured(Main.screenshotUI._panel, 'screenshot', 1500);

	await Main.screenshotUI.open();
	await screenshot;
	checkPane(Main.screenshotUI._panel, 'screenshot');
	await shoot('blur-screenshot');
	Main.screenshotUI.close(true);
	await sleep(400);

	const settings = glass._settings;
	const idle = () => sleep(3000);
	const toggle = async () => {
		for (let i = 0; i < 4; i++) {
			Main.overview.toggle();
			await sleep(700);
		}
	};

	console.log(`GPU with blur: idle ${await measure(idle)}%, overview ${await measure(toggle)}%`);
	settings.set_boolean('blur-overview', false);
	settings.set_boolean('blur-panel', false);
	await sleep(300);
	check(!glass._wallpaper && !glass._panelBlur, 'settings: blur still on');
	console.log(`GPU without blur: idle ${await measure(idle)}%, overview ${await measure(toggle)}%`);
	Main.overview.show();
	await sleep(1200);
	checkPane(Main.overview.dash._background, 'dash without blur');
	Main.overview.hide();
	await sleep(800);
	settings.reset('blur-overview');
	settings.reset('blur-panel');
	await sleep(300);
	console.log('TEST blur done');
}

/** Notifications are panes of glass that come one by one, and nothing shines through a stack of them. */
async function checkCalendar(dateMenu) {
	const { menu, _messageList: { _messageView: view } } = dateMenu;
	const sources = ['Mail', 'Chat', 'Updates'].map((title, index) => {
		const source = new MessageTray.Source({ title, iconName: 'mail-unread-symbolic' });

		Main.messageTray.add(source);

		for (let i = 0; i < 4 - index; i++) {
			source.addNotification(new MessageTray.Notification({
				source, title: `${title} ${i + 1}`, body: 'Text on glass has to stay readable.', urgency: MessageTray.Urgency.LOW,
			}));
		}

		return source;
	});

	await sleep(500);
	menu.open();

	const items = view.messages.map(message => message.get_parent());
	const seen = await watch(() => items.map(item => item.opacity), 1200);
	const shows = items.map((_item, index) => seen.findIndex(now => now[index] > 128));

	check(shows.every((at, index) => !index || at > shows[index - 1]), `motion: notifications show at ${shows}`);
	check(items.every(item => item.opacity === 255 && !item.translation_y), 'motion: notifications did not come home');
	checkPane(menu.box, 'calendar');
	await shoot('calendar');

	const group = view._notificationSourceToGroup.get(sources[0]);
	const messages = () => group.get_children().map(item => item.child).filter(child => child?.has_style_class_name?.('message'));
	const clear = message => {
		const node = message.get_theme_node();

		return node.get_background_color().alpha < 120 && node.get_background_gradient()[1].alpha < 120;
	};

	check(messages().length === 4 && messages().every(clear), `calendar: solid notifications, ${messages().map(message =>
		[message.get_theme_node().get_background_color(), ...message.get_theme_node().get_background_gradient()].map(part => part.alpha ?? part))}`);
	check(messages().map(message => message.get_parent().has_clip).join() === 'false,true,true,true', 'calendar: a stack shines through');
	view._setExpandedGroup(group);
	await poured(group, 'stack', 200);
	await shoot('calendar-unfolding');
	await sleep(1000);
	check(messages().every(message => clear(message) && !message.get_parent().has_clip && message.get_parent().opacity === 255),
		'calendar: unfolded notifications are hidden or solid');
	await shoot('calendar-unfolded');
	view.collapse();
	await sleep(600);
	check(messages().at(-1).get_parent().has_clip, 'calendar: a folded stack shines through');

	// Closed halfway, nothing may stay hidden.
	menu.close();
	await sleep(400);
	menu.open();
	await sleep(60);
	menu.close();
	await sleep(500);
	check(items.every(item => item.opacity === 255 && !item.translation_y), 'motion: notifications stay hidden after closing early');
	sources.forEach(source => source.destroy());
	await sleep(400);
}

/** The dock on the other edges, and on every monitor. */
async function checkSides() {
	const glass = Main.extensionManager.lookup(GLASS).stateObj;
	const { _settings: settings } = glass;
	const { primaryMonitor: monitor, monitors } = Main.layoutManager;
	const pointer = global.stage.context.get_backend().get_default_seat()
		.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
	const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
	const press = pressed => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY,
		pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
	const favorites = () => global.settings.get_strv('favorite-apps');

	Main.overview.hide();

	for (const position of ['left', 'right']) {
		settings.set_string('dock-position', position);
		move(monitor.x + 800, monitor.y + 200);
		await sleep(2000);

		const [dock] = glass._docks;
		const left = position === 'left';
		const edge = left ? monitor.x : monitor.x + monitor.width - 1;
		const inward = left ? 1 : -1;
		const tiles = () => dock._row().filter(({ item }) => item.child);
		const spot = ({ center }) => [edge + inward * 45, dock.get_transformed_position()[1] + center];
		const [x] = dock._background.get_transformed_position();
		const { width, height } = dock._background;

		check(dock.visible && dock.translation_x === 0, `${position}: not shown`);
		check(height > width * 3, `${position}: ${width}x${height} does not stand up`);
		check(Math.abs(left ? x - monitor.x : monitor.x + monitor.width - x - width) < 20, `${position}: glass at ${x}`);
		checkPane(dock._background, position);
		await shoot(`dock-${position}`);

		const target = tiles()[1];

		move(...spot(target));
		await sleep(1500);
		check(dock.hover && target.item.child.scale_x > 1.3, `${position}: icon at ${target.item.child.scale_x}`);
		check(Math.abs(target.item.translation_y) < 2, `${position}: icon slid ${target.item.translation_y} away`);

		const { label } = target.item;

		check(label.visible && (left ? label.x > x + width : label.x + label.width < x), `${position}: label at ${label.x}`);
		await shoot(`dock-${position}-hover`);
		target.item.child.popupMenu();
		await sleep(700);
		await shoot(`dock-${position}-menu`);

		const menu = target.item.child._menu;
		const [menuX] = menu.box.get_transformed_position();

		check(left ? menuX > x + width : menuX + menu.box.width < x, `${position}: menu at ${menuX}`);
		menu.close();
		await sleep(500);

		// Drag the first icon past the middle of the fourth.
		const before = favorites();
		const id = tiles()[0].item.child.app.get_id();
		const [from, , , to] = tiles().map(spot);

		move(...from);
		await sleep(800);
		press(true);

		for (let part = 0; part <= 20; part++) {
			move(from[0], from[1] + (to[1] + 20 - from[1]) * part / 20);
			await sleep(30);
		}

		await shoot(`dock-${position}-drag`);
		press(false);
		await sleep(1500);
		check(favorites().indexOf(id) === 3, `${position}: favorites are ${favorites()}`);
		global.settings.set_strv('favorite-apps', before);
		move(monitor.x + 800, monitor.y + 200);
		await sleep(1200);

		const window = global.get_window_actors().map(actor => actor.meta_window)
			.find(candidate => candidate.window_type === Meta.WindowType.NORMAL);

		if (!window) {
			continue;
		}

		// Into the icon at the side, away from a window, and back at the edge of the screen.
		const actor = window.get_compositor_private();
		const frame = window.get_frame_rect();

		window.move_frame(true, monitor.x + 600, monitor.y + 200);
		await sleep(1200);
		window.minimize();
		await sleep(100);
		check(actor.get_effects().length === 1, `${position}: lamp does not run`);
		await sleep(80);
		await shoot(`lamp-${position}`);
		await sleep(700);
		window.activate(global.get_current_time());
		await sleep(1200);
		window.move_frame(true, left ? monitor.x : monitor.x + monitor.width - frame.width, monitor.y + 300);
		await sleep(1800);
		check(!dock.visible, `${position}: still there below a window`);
		move(edge, monitor.y + monitor.height / 2);
		await sleep(1800);
		check(dock.visible && dock.translation_x === 0, `${position}: the screen edge did not bring it back`);
		move(monitor.x + 800, monitor.y + 100);
		await sleep(1500);
		window.move_frame(true, monitor.x + 600, monitor.y + 200);
		await sleep(1000);
	}

	settings.set_boolean('dock-everywhere', true);
	settings.set_string('dock-position', 'bottom');
	await sleep(2000);
	check(glass._docks.length === monitors.length, `everywhere: ${glass._docks.length} docks`);

	glass._docks.forEach((dock, index) => {
		const { x, width } = monitors[index];
		const middle = dock._background.get_transformed_position()[0] + dock._background.width / 2;

		check(dock.visible && Math.abs(middle - x - width / 2) < 2, `everywhere: dock ${index} at ${middle}`);
		checkPane(dock._background, `dock ${index}`);
	});
	await shoot('docks');
	settings.reset('dock-everywhere');
	settings.reset('dock-position');
	await sleep(500);
	check(glass._docks.length === 1, 'everywhere: docks left behind');
}

async function run() {
	const running = () => Shell.AppSystem.get_default().get_running().length;

	for (let i = 0; GLib.getenv('GLASS_TEST_APP') && !running(); i++) {
		check(i < 150, 'the app did not start');
		await sleep(100);
	}

	const { quickSettings, dateMenu } = Main.panel.statusArea;

	Main.overview.hide();
	await sleep(1500);

	check(Main.extensionManager.lookup(GLASS)?.stateObj?._panes, `${GLASS} did not start`);
	await sleep(1500);

	if (GLib.getenv('GLASS_TEST_SIDES')) {
		await checkSides();
		return;
	}

	if (GLib.getenv('GLASS_TEST_WINDOWS')) {
		await checkWindows();
		return;
	}

	if (GLib.getenv('GLASS_TEST_BLUR')) {
		await checkBlur();
		return;
	}

	await checkDock();

	const settled = (actor, name) => check(actor.scale_x === 1 && actor.scale_y === 1, `${name}: still at ${actor.scale_x},${actor.scale_y}`);
	const { box: quickBox } = quickSettings.menu;
	const { on: menuToggle, slider: sliderItem } = addControls(quickSettings);

	quickSettings.menu.open();
	const heights = await watch(() => quickBox.scale_y, 1100);
	check(Math.min(...heights) < 0.99 && Math.max(...heights) > 1.002, `motion: menu went from ${Math.min(...heights)} to ${Math.max(...heights)}`);
	settled(quickBox, 'motion: menu');
	checkPane(quickBox, 'quick settings');
	await shoot('quick-settings');
	menuToggle.menu.open();
	const { box: subBox } = menuToggle.menu;
	const drops = await watch(() => subBox.translation_y, 1300);
	check(Math.min(...drops) < -8 && Math.max(...drops) > 1, `motion: submenu went from ${Math.min(...drops)} to ${Math.max(...drops)}`);
	settled(subBox, 'motion: submenu');
	check(Math.abs(subBox.get_transformed_position()[0] - quickSettings.menu._grid.get_transformed_position()[0]) < 1, 'submenu: not in line with the panel');
	await shoot('quick-settings-menu');
	menuToggle.menu.close();
	await sleep(1300);

	// A button gives below the pointer, even inside a menu that grabs the input.
	const toggle = find(quickBox, actor => actor instanceof St.Button && actor.reactive && actor.mapped);
	const pointer = global.stage.context.get_backend().get_default_seat()
		.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
	const [toggleX, toggleY] = toggle.get_transformed_position();
	const press = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);

	pointer.notify_absolute_motion(GLib.get_monotonic_time(), toggleX + 20, toggleY + 20);
	await sleep(200);
	press(Clutter.ButtonState.PRESSED);
	await sleep(500);
	check(toggle.scale_x < 0.99, `motion: pressed button at ${toggle.scale_x}`);
	await shoot('motion-pressed');
	// Let go beside it, so that nothing gets switched.
	pointer.notify_absolute_motion(GLib.get_monotonic_time(), 200, 500);
	await sleep(100);
	press(Clutter.ButtonState.RELEASED);
	check(Math.max(...await watch(() => toggle.scale_x, 900)) > 1.001, 'motion: button did not swing back');
	settled(toggle, 'motion: button');

	// A toggle with a menu moves as a whole, follows the pointer and shoves its neighbour.
	const neighbour = menuToggle.get_next_sibling();
	const [menuX, menuY] = menuToggle.get_transformed_position();

	pointer.notify_absolute_motion(GLib.get_monotonic_time(), menuX + 60, menuY + 20);
	await sleep(200);
	press(Clutter.ButtonState.PRESSED);
	const shoves = await watch(() => neighbour.translation_y, 500);
	check(menuToggle.scale_x < 1 && menuToggle.scale_y < 0.99, `motion: pressed toggle at ${menuToggle.scale_x},${menuToggle.scale_y}`);
	check(menuToggle.translation_x < -0.5, `motion: toggle does not lean, ${menuToggle.translation_x}`);
	check(Math.max(...shoves) > 0.5, `motion: neighbour moved ${Math.max(...shoves)}`);
	await shoot('motion-toggle');
	pointer.notify_absolute_motion(GLib.get_monotonic_time(), 200, 500);
	await sleep(100);
	press(Clutter.ButtonState.RELEASED);
	await sleep(1300);
	settled(menuToggle, 'motion: toggle');
	check(menuToggle.translation_x === 0 && neighbour.translation_y === 0, 'motion: toggles did not come home');

	quickSettings.menu.close();
	await sleep(500);
	await response(() => quickSettings.menu.open(), 'quick settings');
	pointer.notify_absolute_motion(GLib.get_monotonic_time(), menuX + 60, menuY + 20);
	await sleep(200);
	await response(() => press(Clutter.ButtonState.PRESSED), 'press');
	pointer.notify_absolute_motion(GLib.get_monotonic_time(), 200, 500);
	await sleep(100);
	await response(() => press(Clutter.ButtonState.RELEASED), 'release');
	await response(() => menuToggle.menu.open(), 'submenu');
	menuToggle.menu.close();
	await sleep(900);

	// The slider stretches while it is dragged and past its end, and still ends up where the pointer is.
	const { slider } = sliderItem;
	const [sliderX, sliderY] = slider.get_transformed_position();
	const at = part => pointer.notify_absolute_motion(GLib.get_monotonic_time(), sliderX + slider.width * part, sliderY + slider.height / 2);
	const stretches = [];

	at(0.6);
	await sleep(200);
	press(Clutter.ButtonState.PRESSED);

	for (let part = 60; part >= 20; part -= 2) {
		at(part / 100);
		await sleep(16);
		stretches.push(sliderItem.scale_x);
	}

	check(Math.max(...stretches) > 1.003, `motion: slider stretched to ${Math.max(...stretches)}`);
	await sleep(900);
	at(0.2);
	await sleep(100);
	check(Math.abs(slider.value - 0.2) < 0.04, `slider: at ${slider.value} instead of 0.2`);
	at(1.3);
	await sleep(600);
	check(slider.value === 1 && sliderItem.translation_x > 1, `motion: slider past its end at ${sliderItem.translation_x}`);
	await shoot('motion-slider');
	press(Clutter.ButtonState.RELEASED);
	await sleep(1300);
	settled(sliderItem, 'motion: slider');
	slider.value = 0.6;
	await sleep(1300);

	// Reduced motion keeps everything still.
	const interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });

	quickSettings.menu.close();
	await sleep(400);
	interfaceSettings.set_boolean('enable-animations', false);
	await sleep(200);
	quickSettings.menu.open();
	check((await watch(() => quickBox.scale_y, 300)).every(scale => scale === 1), 'motion: not still without animations');
	interfaceSettings.reset('enable-animations');
	await sleep(200);
	quickSettings.menu.close();
	await sleep(400);

	await checkCalendar(dateMenu);

	const backgroundMenu = Main.layoutManager._bgManagers[0].backgroundActor._backgroundMenu;

	Main.layoutManager.setDummyCursorGeometry(500, 400, 0, 0);
	backgroundMenu.open();
	await poured(backgroundMenu.box, 'menu', 1100);
	checkPane(backgroundMenu.box, 'menu');
	await shoot('menu');
	backgroundMenu.close();
	await sleep(400);

	const source = MessageTray.getSystemSource();
	const notification = new MessageTray.Notification({
		source, title: 'Glass test', body: 'A notification banner over the windows', urgency: MessageTray.Urgency.CRITICAL,
	});

	source.addNotification(notification);
	await poured(Main.messageTray._bannerBin, 'notification', 1200);
	checkPane(Main.messageTray._banner, 'notification');
	await shoot('notification');
	notification.destroy();
	await sleep(600);

	Main.osdWindowManager.showAll(Gio.ThemedIcon.new('audio-volume-high-symbolic'), 'Speakers', 0.6, 1);
	await poured(Main.osdWindowManager._osdWindows[0]._hbox, 'osd', 500);
	Main.osdWindowManager.showAll(Gio.ThemedIcon.new('audio-volume-high-symbolic'), 'Speakers', 0.7, 1);
	check(Math.max(...await watch(() => Main.osdWindowManager._osdWindows[0]._hbox.scale_x, 400)) > 1.003, 'motion: osd does not bounce');
	checkPane(Main.osdWindowManager._osdWindows[0]._hbox, 'osd');
	await shoot('osd');
	await sleep(1800);
	Main.osdWindowManager.showAll(Gio.ThemedIcon.new('audio-volume-high-symbolic'), 'Speakers', 0.8, 1);
	await sleep(500);
	checkPane(Main.osdWindowManager._osdWindows[0]._hbox, 'reopened osd');
	await sleep(1800);

	Main.overview.show();
	await sleep(1500);
	checkPane(Main.overview.dash._background, 'dash');
	await shoot('overview');
	quickSettings.menu.open();
	await sleep(700);
	checkPane(quickSettings.menu.box, 'reopened quick settings');
	await shoot('overview-quick-settings');
	quickSettings.menu.close();
	Main.overview.hide();
	await sleep(1000);

	// The app grid pours out as well, and everything is at rest afterwards.
	const { appDisplay } = Main.overview._overview.controls;

	Main.overview.showApps();
	await poured(appDisplay._grid, 'app grid', 1800);
	await shoot('app-grid');
	Main.overview.hide();
	await sleep(1200);

	const { _jellies: jellies } = Main.extensionManager.lookup(GLASS).stateObj._motions[0];

	check(jellies.size > 10, `motion: only ${jellies.size} controls moved`);
	jellies.forEach((jelly, actor) => check(!jelly.moving && !actor.translation_x && !actor.translation_y && actor.scale_x === 1,
		`motion: ${actor} is not at rest`));

	// High Contrast drops the glass, turning it off brings the glass back.
	const a11y = new Gio.Settings({ schema_id: 'org.gnome.desktop.a11y.interface' });
	const panes = Main.extensionManager.lookup(GLASS).stateObj._panes;

	a11y.set_boolean('high-contrast', true);
	await sleep(500);
	check(St.Settings.get().high_contrast, 'high contrast did not turn on');
	check(panes.size === 0, 'high contrast: panes left');
	check(!Main.extensionManager.lookup(GLASS).stateObj._wallpaper, 'high contrast: still blurred');
	quickSettings.menu.open();
	await sleep(700);
	check(!quickSettings.menu.box.has_style_class_name('glass-surface'), 'high contrast: still glass');
	await shoot('high-contrast');
	quickSettings.menu.close();
	a11y.set_boolean('high-contrast', false);
	await sleep(500);
	check(panes.size > 0, 'glass did not come back after high contrast');

	Main.overview.show();
	await sleep(1200);
	checkPane(Main.overview.dash._background, 'dash after high contrast');
	Main.overview.hide();
	await sleep(1500);
	check(Main.extensionManager.lookup(GLASS).stateObj._docks[0].visible, 'dock: gone after high contrast');

	// Settings apply at once.
	const settings = Main.extensionManager.lookup(GLASS).stateObj._settings;

	settings.set_boolean('show-trash', false);
	settings.set_int('icon-size', 64);
	settings.set_int('magnification', 80);
	await sleep(2000);

	const { _docks: [bigDock] } = Main.extensionManager.lookup(GLASS).stateObj;

	check(bigDock.iconSize === 64, `settings: icons at ${bigDock.iconSize}`);
	check(!bigDock._places.some(({ uri }) => uri === 'trash:///'), 'settings: Trash still there');

	// Dark Style takes the Shell and older apps along, and a theme from elsewhere stays.
	const style = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
	const scheme = style.get_string('color-scheme');
	const theme = style.get_string('gtk-theme');
	const [own, other] = scheme === 'prefer-dark' ? ['SamvivanGlass-Dark', 'SamvivanGlass-Light'] : ['SamvivanGlass-Light', 'SamvivanGlass-Dark'];
	const themes = () => Main.extensionManager.lookup('user-theme@gnome-shell-extensions.gcampax.github.com').stateObj.getSettings();

	check(theme === `${own}-Clear`, `style: apps start on ${theme}`);
	style.set_string('color-scheme', other.endsWith('Dark') ? 'prefer-dark' : 'default');
	await sleep(1500);
	check(style.get_string('gtk-theme') === `${other}-Clear`, `style: apps stay on ${style.get_string('gtk-theme')}`);
	check(themes().get_string('name') === other, `style: the Shell stays on ${themes().get_string('name')}`);
	style.set_string('gtk-theme', 'Adwaita');
	style.set_string('color-scheme', scheme);
	await sleep(1500);
	check(style.get_string('gtk-theme') === 'Adwaita', 'style: took over another theme');
	check(themes().get_string('name') === own, 'style: the Shell did not come back');
	style.set_string('gtk-theme', theme);

	// Every motion can go.
	for (const key of ['waterfall', 'magic-lamp', 'folder-depth']) {
		settings.set_boolean(key, false);
	}

	settings.set_int('motion-strength', 0);
	quickSettings.menu.open();
	await sleep(60);
	check(quickBox.scale_y === 1, 'settings: still swings');
	check(quickSettings.menu._grid.get_children().every(item => item.translation_y === 0), 'settings: still a waterfall');
	check(Main.extensionManager.lookup(GLASS).stateObj._motions.length === 2, 'settings: motions left');
	await sleep(600);
	quickSettings.menu.close();

	for (const key of ['waterfall', 'magic-lamp', 'folder-depth', 'motion-strength']) {
		settings.reset(key);
	}

	await sleep(500);
	Main.extensionManager.openExtensionPrefs(GLASS, '', {});
	await sleep(3000);
	check(global.display.focus_window?.title === 'Glass Surfaces', `settings: ${global.display.focus_window?.title} has the focus`);
	await shoot('settings');
	global.display.focus_window.delete(global.get_current_time());
	await sleep(500);
	settings.set_boolean('show-dock', false);
	check(!Main.extensionManager.lookup(GLASS).stateObj._docks.length, 'settings: the dock is still there');
	settings.set_boolean('show-dock', true);
	await sleep(1500);

	const { _root: dockRoot } = Main.extensionManager.lookup(GLASS).stateObj._docks[0];

	// Disabling leaves nothing behind, not even in the middle of a swing.
	quickSettings.menu.open();
	await sleep(60);
	check(quickBox.scale_y !== 1, 'motion: nothing to interrupt');
	Main.extensionManager.disableExtension(GLASS);
	await sleep(150);
	settled(quickBox, 'disabled');
	check(quickSettings.menu._grid.get_children().every(item => item.translation_y === 0), 'disabled: controls left halfway');
	quickSettings.menu.close();
	await sleep(500);
	check(!Main.layoutManager.uiGroup.get_children().includes(dockRoot), 'disabled: dock left behind');
	// The settings changed often enough above for hooks to pile up.
	check(AppFolderDialog.prototype.popup.toString().includes('_grabHelper'), 'disabled: folders still hooked');
	quickSettings.menu.open();
	await sleep(700);
	check(!quickSettings.menu.box.has_style_class_name('glass-surface'), 'disabled: still glass');
	check(!quickSettings.menu.box.get_children().some(child => child.has_style_class_name?.('glass-pane')), 'disabled: pane left behind');
	await shoot('theme-only');
	quickSettings.menu.close();
}

export default class ShellTest extends Extension {
	enable() {
		const start = async () => {
			let result = 'PASS';

			try {
				await run();
			} catch (error) {
				result = `FAIL: ${error.message}\n${error.stack}`;
			}

			GLib.file_set_contents(`${out}/result.txt`, `${result}\n`);
			global.context.terminate();
		};

		GLib.timeout_add_seconds_once(GLib.PRIORITY_DEFAULT, 3, start);
	}

	disable() {}
}
