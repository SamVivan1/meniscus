// Drives a throwaway headless Shell: opens each glass surface, checks its pane and takes a screenshot.
import * as System from 'system';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as AltTab from 'resource:///org/gnome/shell/ui/altTab.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import { AppFolderDialog } from 'resource:///org/gnome/shell/ui/appDisplay.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import { UnlockDialog } from 'resource:///org/gnome/shell/ui/unlockDialog.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import { PopupMenu } from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { QuickMenuToggle, QuickSlider, SystemIndicator } from 'resource:///org/gnome/shell/ui/quickSettings.js';
import { SwitcherList } from 'resource:///org/gnome/shell/ui/switcherPopup.js';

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

const widthOf = box => () => box.width + 2 * (Main.extensionManager.lookup(GLASS).stateObj._panes.get(box)?._shape.glass_grow_x ?? 0);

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

	check(preferences.get_string('save-power') === 'never', `save power: on by default as ${preferences.get_string('save-power')}`);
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

	glass._settings.set_boolean('blur-panel', true);
	await sleep(700);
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
	await checkSwitcherGlide();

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
	const width = widthOf(menu.box);
	const dateContent = menu.box.get_children().find(child => child.constructor.name !== 'GlassSurfacesPane');

	menu.open();

	const items = view.messages.map(message => message.get_parent());
	const seen = await watch(() => [width(), items.map(item => item.opacity)], 1200);
	const widths = seen.map(([w]) => w);
	const shows = items.map((_item, index) => seen.findIndex(([, opacities]) => opacities[index] > 128));

	check(Math.min(...widths) < menu.box.width * 0.5 && Math.max(...widths) > menu.box.width,
		`motion: calendar melted from ${Math.min(...widths)} to ${Math.max(...widths)} of ${menu.box.width}`);
	check(width() === menu.box.width && menu._boxPointer.opacity === 255 && dateContent.opacity === 255 && !dateContent.has_clip,
		'motion: calendar did not rest');
	check(shows.every((at, index) => !index || at > shows[index - 1]), `motion: notifications show at ${shows}`);
	check(items.every(item => item.opacity === 255 && !item.translation_y), 'motion: notifications did not come home');
	checkPane(menu.box, 'calendar');
	await shoot('calendar');

	menu.close();
	await sleep(500);
	menu.open();
	await sleep(70);
	await shoot('calendar-opening');
	await sleep(900);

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
	check(!menu._boxPointer.visible && !dateContent.has_clip, 'motion: calendar still visible or clipped after closing early');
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

// The capsule and its card, what is in the logo menu, Keep Awake, and windows that pop.
/** The chosen app of the switcher: one highlight that slides there, also while the list scrolls. */
async function checkSwitcherGlide() {
	const list = new SwitcherList(true);

	for (let i = 0; i < 12; i++) {
		list.addItem(new St.Icon({ icon_name: 'folder-symbolic', icon_size: 96 }), new St.Label({ text: `${i}` }));
	}

	Main.uiGroup.add_child(list);
	list.set_position(200, 300);
	list.set_size(1000, 140);
	list.get_allocation_box();
	list.highlight(0);
	await sleep(600);

	const drop = list.get_children().find(child => child.constructor.name === 'GlassSurfacesGlide')?._drop;
	const off = index => drop.get_transformed_position()[0] - list._items[index].get_transformed_position()[0];

	check(drop?.opacity === 255 && Math.abs(off(0)) < 0.5, 'switcher glide: no highlight on the first app');

	if (drop) {
		for (const index of [3, 11]) {
			const start = off(index);

			list.highlight(index);

			const way = await watch(() => [off(index), drop.opacity], 900);

			console.log(`SWITCHER GLIDE from ${start}: ${way.slice(0, 24).map(([at]) => at.toFixed())}`);
			check(way.filter(([at]) => at < -4 && at > start + 4).length > 3, `switcher glide: it jumps to ${index}`);
			check(way.every(([at]) => at < 8), `switcher glide: it leaves the glass behind ${index}`);
			check(way.every(([, opacity]) => opacity === 255), `switcher glide: it goes out on the way to ${index}`);
			check(Math.abs(way.at(-1)[0]) < 0.5, `switcher glide: ends ${way.at(-1)[0]} from ${index}`);
			check(list._items[index].get_theme_node().get_background_color().alpha === 0, 'switcher glide: the app is lit as well');
		}

		list.highlight(3, true);
		await sleep(600);
		check(!drop.has_style_pseudo_class('selected'), 'switcher glide: as bright although a window of the app is chosen');
		list.highlight(4);
		await sleep(80);
		await shoot('switcher-glide');
		list.removeItem(4);
		list.highlight(4);
		await sleep(900);
		check(drop.opacity === 255 && Math.abs(off(4)) < 0.5, 'switcher glide: lost when an app closed');
	}

	list.destroy();
	await sleep(200);
}

/** One highlight that glides over the rows, without a jump and without a gap. */
async function checkGlide(host, rows) {
	const mouse = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
	const move = row => {
		const [x, y] = row.get_transformed_position();

		mouse.notify_absolute_motion(GLib.get_monotonic_time(), x + 60, y + row.height / 2);
	};
	const [first, , third, fourth] = rows;

	move(first);
	await sleep(500);

	const glide = host.get_children().find(child => child.constructor.name === 'GlassSurfacesGlide');
	const drop = glide?._drop;

	check(drop?.opacity === 255 && Math.abs(drop.height - first.height) < 0.5, `glide: ${drop?.height} high with ${drop?.opacity} on ${first.height}`);

	if (!glide) {
		return;
	}

	const off = row => drop.get_transformed_position()[1] - row.get_transformed_position()[1];
	const start = off(fourth);

	move(third);
	await sleep(60);
	move(fourth);
	const way = await watch(() => [off(fourth), drop.opacity], 700);
	const steps = way.slice(1).map(([now], i) => Math.abs(now - way[i][0]));

	console.log(`GLIDE from ${start}: ${way.slice(0, 24).map(([at]) => at.toFixed())}`);
	check(way.some(([at]) => at < -4 && at > start + 4), 'glide: it jumps');
	check(Math.max(...steps) < Math.abs(start) * 0.6, `glide: a step of ${Math.max(...steps)} of ${start}`);
	check(way.every(([, opacity]) => opacity === 255) && Math.abs(way.at(-1)[0]) < 0.5, `glide: ends ${way.at(-1)} from the row`);
	check(fourth.get_theme_node().get_background_color().alpha === 0, 'glide: the row is lit as well');
	await shoot('bar-glide');
	mouse.notify_absolute_motion(GLib.get_monotonic_time(), 900, 900);
	await sleep(600);
	check(drop.opacity === 0 && !glide._timeline.is_playing(), 'glide: stays without the pointer');
}

async function checkBar() {
	const glass = Main.extensionManager.lookup(GLASS).stateObj;
	const { _settings: settings } = glass;
	const { statusArea } = Main.panel;

	check(!statusArea['glass-surfaces-logo'], 'bar: a logo that nobody asked for');
	check(!glass._modules._running.length, 'bar: modules run although they are off');

	// Stands in for the session manager, which the test has not got.
	const inhibitors = new Map();
	const manager = Gio.DBusExportedObject.wrapJSObject(`<node><interface name="org.gnome.SessionManager">
		<method name="Inhibit"><arg type="s" direction="in"/><arg type="u" direction="in"/><arg type="s" direction="in"/>
		<arg type="u" direction="in"/><arg type="u" direction="out"/></method>
		<method name="Uninhibit"><arg type="u" direction="in"/></method></interface></node>`, {
		Inhibit(_app, _window, _reason, flags) {
			const cookie = inhibitors.size + 41;

			inhibitors.set(cookie, flags);
			return cookie;
		},
		Uninhibit(cookie) {
			inhibitors.delete(cookie);
		},
	});

	settings.set_boolean('show-awake', true);
	await sleep(400);

	const toggle = () => find(statusArea.quickSettings.menu._grid, actor => actor.title === 'Keep Awake');

	toggle().checked = true;
	await sleep(400);
	check(!toggle().checked, 'awake: stays on without a session manager');
	manager.export(Gio.DBus.session, '/org/gnome/SessionManager');

	const name = Gio.bus_own_name_on_connection(Gio.DBus.session, 'org.gnome.SessionManager', 0, null, null);

	await sleep(300);
	toggle().checked = true;
	await sleep(300);
	check([...inhibitors.values()].join() === '8', `awake: holds ${[...inhibitors.values()]}`);
	settings.set_boolean('show-logo', true);
	await sleep(600);
	check(toggle().checked && inhibitors.size === 1, `awake: after a settings change ${toggle().checked}, ${inhibitors.size}`);
	statusArea.quickSettings.menu.open();
	await sleep(900);
	await shoot('bar-awake');
	statusArea.quickSettings.menu.close();
	await sleep(400);

	// The card grows out of the logo, and turns around halfway.
	const capsule = statusArea['glass-surfaces-logo'];
	const { menu, card } = capsule;
	const pointer = menu._boxPointer;
	const pane = () => glass._panes.get(menu.box);
	const width = () => menu.box.width + 2 * (pane()?._shape.glass_grow_x ?? 0);

	check(capsule.mapped && Main.panel._leftBox.get_first_child() === capsule.container, 'logo: not the first in the top bar');
	await shoot('bar-logo');
	menu.open();
	const widths = await watch(width, 1000);
	check(Math.min(...widths) < 90 && Math.max(...widths) > menu.box.width, `card: from ${Math.min(...widths)} to ${Math.max(...widths)} of ${menu.box.width}`);
	check(!capsule._melt._timeline.is_playing() && pointer.opacity === 255 && !card.actor.has_clip, 'card: not at rest');
	checkPane(menu.box, 'card');
	await shoot('bar-card');

	const [x, y] = menu.box.get_transformed_position();
	const { primaryMonitor: monitor } = Main.layoutManager;
	check(x >= monitor.x && y >= monitor.y + Main.panel.height && y + menu.box.height <= monitor.y + monitor.height,
		`card: at ${x},${y}, ${menu.box.width}x${menu.box.height}`);

	menu.close();
	await sleep(70);
	const halfway = width();
	menu.open();
	const back = await watch(width, 900);
	check(halfway < menu.box.width && Math.abs(back[0] - halfway) < menu.box.width * 0.35, `card: jumped from ${halfway} to ${back[0]}`);
	check(menu.isOpen && pointer.visible && pointer.opacity === 255, 'card: gone after turning around');
	menu.close();
	await sleep(90);
	await shoot('bar-card-closing');
	await sleep(900);
	check(!pointer.visible && !capsule._melt._timeline.is_playing(), 'card: still there');

	// What it lists.
	const titles = () => card._getMenuItems().filter(item => item.visible && item.label?.text).map(item => item.label.text);
	const window = global.get_window_actors().map(actor => actor.meta_window).find(({ window_type: type }) => type === Meta.WindowType.NORMAL);

	menu.open();
	await sleep(700);
	check(titles().includes('App Grid') && titles().includes('Recent Files'), `logo: lists ${titles()}`);
	const recent = card._getMenuItems().find(item => item.label?.text === 'Recent Files');
	recent.menu.open();
	await sleep(900);
	check(recent.menu._getMenuItems().map(item => item.label.text).join() === 'new.txt,old notes.txt',
		`logo: recent files are ${recent.menu._getMenuItems().map(item => item.label.text)}`);
	await shoot('bar-recent');
	await checkGlide(menu.box, card._getMenuItems().filter(item => item.mapped && item.label?.text && item.can_focus));

	if (window) {
		const app = Shell.WindowTracker.get_default().get_window_app(window);
		const quit = card._getMenuItems().find(item => item.label?.text === 'Force Quit');

		quit.menu.open();
		await sleep(700);
		quit.menu._getMenuItems()[0].activate(Clutter.get_current_event());
		await sleep(900);
		check(Main.modalCount > 0, 'force quit: did not ask');
		await shoot('bar-force-quit');
		check(app.state === Shell.AppState.RUNNING, 'force quit: did not wait for an answer');
		glass._modules._running.find(([key]) => key === 'show-logo')[1]._dialog.close();
		await sleep(600);
		check(Main.modalCount === 0, 'force quit: the question stays');
	}

	menu.close();
	await sleep(800);

	// Reduced motion only fades.
	const looks = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
	looks.set_boolean('enable-animations', false);
	await sleep(200);
	menu.open();
	check(pointer.opacity === 255 && width() === menu.box.width, 'card: moves without animations');
	menu.close();
	check(!pointer.visible, 'card: closes slowly without animations');
	looks.reset('enable-animations');
	await sleep(200);

	// The settings change, and the extension goes, while a card is still opening.
	menu.open();
	await sleep(60);
	settings.set_string('logo-icon', 'distro');
	await sleep(500);
	check(statusArea['glass-surfaces-logo'] !== capsule && Main.modalCount === 0, 'logo: not made anew');
	await shoot('bar-distro');

	const a11y = new Gio.Settings({ schema_id: 'org.gnome.desktop.a11y.interface' });
	a11y.set_boolean('high-contrast', true);
	await sleep(500);
	statusArea['glass-surfaces-logo'].menu.open();
	await sleep(700);
	check(statusArea['glass-surfaces-logo'].card.actor.opacity === 255, 'high contrast: empty card');
	await shoot('bar-high-contrast');
	statusArea['glass-surfaces-logo'].menu.close();
	a11y.set_boolean('high-contrast', false);
	await sleep(700);

	await checkPop(glass);
	await checkFlow();

	// Something broken takes nothing else along.
	Main.panel.statusArea['glass-surfaces-logo'].destroy();
	const clash = Main.panel.addToStatusArea('glass-surfaces-logo', new PanelMenu.Button(0, 'clash', true));
	console.log('TEST expects a failing module');
	settings.reset('logo-icon');
	await sleep(500);
	check(glass._panes.size > 0 && toggle().checked, 'modules: one failure took the rest along');
	clash.destroy();

	statusArea.quickSettings.menu.open();
	await sleep(50);
	Main.extensionManager.disableExtension(GLASS);
	await sleep(600);
	check(!statusArea['glass-surfaces-logo'] && !toggle(), 'disabled: still in the top bar');
	check(inhibitors.size === 0, 'disabled: still awake');
	check(!Main.wm._mapping.size && !Main.wm._destroying.size, 'disabled: windows left halfway');
	Main.extensionManager.enableExtension(GLASS);
	await sleep(800);
	check(toggle().checked && inhibitors.size === 1, 'enabled again: no longer awake');
	statusArea.quickSettings.menu.close();
	toggle().checked = false;
	await sleep(300);
	check(inhibitors.size === 0, 'awake: does not let go');
	Gio.bus_unown_name(name);
	manager.unexport();
}

async function checkPop(glass) {
	const { _docks: [dock], _settings: settings } = glass;

	// Otherwise it leaves the dock when it ends.
	global.settings.set_strv('favorite-apps', [...global.settings.get_strv('favorite-apps'), 'org.gnome.Calculator.desktop']);
	await sleep(500);

	const icon = dock._row().find(({ item }) => item.child?.app?.get_id().includes('Calculator'))?.item;

	check(icon, 'pop: no Calculator in the dock');

	const { app } = icon.child;
	const actors = () => app.get_windows().map(window => window.get_compositor_private());
	const gone = async () => {
		for (let i = 0; i < 100 && app.state !== Shell.AppState.STOPPED; i++) {
			await sleep(50);
		}

		check(app.state === Shell.AppState.STOPPED, 'pop: the app does not end');
	};
	// Every change, because a frame is easily missed from here.
	const record = async start => {
		const seen = { scales: [], opacities: [] };
		const id = global.window_manager.connect('map', (_wm, actor) => {
			actor.connect('notify::scale-x', () => seen.scales.push(actor.scale_x));
			actor.connect('notify::opacity', () => seen.opacities.push(actor.opacity));
		});

		start();

		for (let i = 0; i < 200 && !actors().length; i++) {
			await sleep(50);
		}

		check(actors().length, 'pop: no window');
		await sleep(1500);
		global.window_manager.disconnect(id);

		return seen;
	};

	app.request_quit();
	app.get_windows().forEach(window => window.delete(global.get_current_time()));
	await gone();
	await sleep(500);

	let highest = 0;
	const hops = dock._timeline.connect('new-frame', () => {
		highest = Math.max(highest, -icon.child.translation_y);
	});
	const seen = await record(() => icon.child.emit('clicked', 1));

	dock._timeline.disconnect(hops);
	check(highest > dock.iconSize * 0.3, `hop: ${highest} high`);
	check(icon._hopping === undefined, 'hop: does not stop');

	const own = seen.scales.filter(scale => scale > 0.5);

	check(own.length > 5 && Math.min(...own) > 0.9 && Math.max(...own) > 1.002 && Math.max(...own) < 1.05,
		`pop: scales from ${Math.min(...own)} to ${Math.max(...own)}`);
	// Once in place it stays there: no second bounce.
	const turns = own.slice(1).filter((scale, index) => (scale - 1) * (own[index] - 1) < 0).length;
	check(turns <= 2, `pop: bounced ${turns} times`);

	const [actor] = actors();
	check(actor.scale_x === 1 && actor.opacity === 255 && !actor.translation_y, 'pop: did not settle');
	check(!Main.wm._mapping.size, 'pop: the Shell still waits');

	let smallest = 1;
	actor.connect('notify::scale-x', () => (smallest = Math.min(smallest, actor.scale_x)));
	actor.meta_window.delete(global.get_current_time());
	await gone();
	await sleep(400);
	check(smallest >= 0.949 && smallest < 0.97, `pop: closes at ${smallest}`);
	check(!Main.wm._destroying.size, 'pop: a closed window stays');

	// Closed while it still opens.
	const map = global.window_manager.connect('map', (_wm, opened) => {
		global.window_manager.disconnect(map);
		sleep(50).then(() => opened.meta_window?.delete(global.get_current_time()));
	});
	icon.child.emit('clicked', 1);
	await sleep(3000);
	await gone();
	check(!Main.wm._mapping.size && !Main.wm._destroying.size, 'pop: stuck when closed at once');

	settings.set_boolean('window-pop', false);
	await sleep(500);
	check(!glass._motions.some(motion => motion.constructor.name === 'WindowPop'), 'pop: cannot be turned off');
	const stock = await record(() => app.activate());
	check(Math.min(...stock.scales) < 0.5, 'pop: the animation of the Shell did not come back');
	settings.reset('window-pop');
	await sleep(700);
}

/** Windows open, close, tile and grow in one go, also when they change their mind on the way. */
async function checkFlow() {
	const { wm } = Main;
	const app = Shell.AppSystem.get_default().lookup_app('org.gnome.Calculator.desktop');
	const problems = [];
	const keyboard = global.stage.context.get_backend().get_default_seat()
		.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
	const tap = async key => {
		for (const [value, state] of [[Clutter.KEY_Super_L, 1], [key, 1], [key, 0], [Clutter.KEY_Super_L, 0]]) {
			keyboard.notify_keyval(GLib.get_monotonic_time(), value,
				state ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
			await sleep(5);
		}
	};
	let sample = null;
	/** Where the edges of the window are seen, on every frame that is painted. */
	const follow = actor => {
		const seen = [];
		let inner = null;
		let closed = false;

		actor.connect('destroy', () => (closed = true));
		sample = () => {
			if (closed || !actor.mapped) {
				return;
			}

			const waits = wm._resizePending.has(actor);

			// A frozen window still shows its old size.
			if (!waits || !inner) {
				const frame = actor.meta_window.get_frame_rect();
				const buffer = actor.meta_window.get_buffer_rect();

				inner = [frame.x - buffer.x, frame.y - buffer.y, frame.width, frame.height];
			}

			const [left, top, width, height] = inner;
			const at = (x, y) => actor.apply_relative_transform_to_point(null, new Graphene.Point3D({ x, y }));
			const [start, end] = [at(left, top), at(left + width, top + height)];

			seen.push({
				edges: [start.x, start.y, end.x, end.y], alpha: actor.opacity / 255, waits,
				time: GLib.get_monotonic_time() / 1000,
			});
		};

		return seen;
	};
	const paint = global.stage.connect('before-paint', () => sample?.());
	const judge = (name, all) => {
		// Before a window has its place, nobody sees it.
		const seen = all.slice(all.findIndex(({ alpha }) => alpha > 0));
		const { edges: home } = seen.at(-1);
		const furthest = (a, b) => Math.max(...a.map((edge, index) => Math.abs(edge - b[index])));
		const travel = Math.max(...seen.map(({ edges }) => furthest(edges, home)));
		const steps = seen.slice(1).map(({ edges }, index) => furthest(edges, seen[index].edges));
		const fades = seen.slice(1).map(({ alpha }, index) => Math.abs(alpha - seen[index].alpha));
		const away = seen.slice(1).map(({ edges }) => furthest(edges, home));
		const begin = steps.findIndex(step => step > 0.5);
		const arrived = steps.findIndex((step, index) => index > begin && index && Math.max(step, away[index], away[index - 1]) < 0.5);
		const again = arrived < 0 ? 0 : Math.max(...away.slice(arrived));
		const pauses = steps.filter((_step, index) => index > begin + 2 && away[index] > 1.5
			&& [index - 2, index - 1, index].every(i => steps[i] < 0.05 && !seen[i + 1].waits)).length;
		const largest = Math.max(...steps) / travel;

		console.log(`FLOW ${name}: ${seen.length} frames, ${travel.toFixed()} px, largest step ${(largest * 100).toFixed()}%, `
			+ `largest fade ${(Math.max(...fades) * 100).toFixed()}%, at rest after ${arrived < 0 ? '-' : (seen[arrived].time - seen[Math.max(begin, 0)].time).toFixed()} ms, `
			+ `then moves ${again.toFixed(1)} px, stands still for ${pauses} frames`);
		problems.push(...[
			[seen.length > 5, 'hardly seen'], [largest < 0.35, `jumps ${(largest * 100).toFixed()}% of the way`],
			[Math.max(...fades) < 0.6, 'opacity jumps'], [again < 1.5, `moves ${again} px after it arrived`],
			[!pauses, 'stops on its way'],
		].filter(([fine]) => !fine).map(([, problem]) => `${name}: ${problem}`));
	};
	const settled = (name, actor) => {
		const { scale_x: x, scale_y: y, translation_x: right, translation_y: down, opacity } = actor;

		if (x !== 1 || y !== 1 || right || down || opacity !== 255) {
			problems.push(`${name}: left at scale ${x},${y}, moved ${right},${down}, opacity ${opacity}`);
		}
	};
	const idle = name => {
		for (const list of ['_mapping', '_destroying', '_resizing', '_resizePending']) {
			if (wm[list].size) {
				problems.push(`${name}: the Shell still waits in ${list}`);
			}
		}
	};
	const during = async (name, actor, act, ms = 1300) => {
		const seen = follow(actor);

		await act();
		await sleep(ms);
		sample = null;
		judge(name, seen);
		settled(name, actor);
		idle(name);
	};
	/** @param {number} [after] ends the app again this many ms later */
	const open = async (name, after) => {
		let seen = null;
		let opened = null;
		const id = global.window_manager.connect('map', (_wm, actor) => {
			global.window_manager.disconnect(id);
			opened = actor;
			seen = follow(actor);
		});

		app.activate();

		for (let i = 0; i < 200 && !opened; i++) {
			await sleep(20);
		}

		check(opened, `${name}: no window`);

		if (after) {
			await sleep(after);
			check(wm._mapping.has(opened), `${name}: open already`);
			// The app itself would take a while to answer.
			opened.meta_window.kill();
		}

		await sleep(1500);
		sample = null;
		judge(name, seen);
		idle(name);

		if (!after) {
			settled(name, opened);
		}

		return opened;
	};
	const close = async (name, actor) => {
		const seen = follow(actor);

		actor.meta_window.delete(global.get_current_time());
		await sleep(1000);
		sample = null;
		judge(name, seen);
		idle(name);
	};

	for (const window of app.get_windows()) {
		window.delete(global.get_current_time());
	}

	await sleep(2000);

	await open('close while opening', 60);
	await sleep(1500);

	const actor = await open('open');
	const { meta_window: window } = actor;

	await during('maximize', actor, () => window.maximize());
	await during('unmaximize', actor, () => window.unmaximize());
	await during('tile', actor, () => tap(Clutter.KEY_Left));
	check(window.get_maximize_flags() || window.get_frame_rect().x === 0, 'flow: did not tile');
	await during('untile', actor, () => window.unmaximize());
	await during('unmaximize while maximizing', actor, async () => {
		window.maximize();

		for (let i = 0; i < 100 && !wm._resizing.has(actor); i++) {
			await sleep(5);
		}

		await sleep(90);
		window.unmaximize();
	});
	const pointer = global.stage.context.get_backend().get_default_seat()
		.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
	const point = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
	const press = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
	const { x: left, y: top, width: wide } = Main.layoutManager.getWorkAreaForMonitor(window.get_monitor());

	window.maximize();
	await sleep(1000);
	point(left + wide / 4, top + 15);
	await sleep(100);
	await during('drag out of maximized', actor, async () => {
		press(Clutter.ButtonState.PRESSED);
		await sleep(50);

		for (let part = 1; part <= 15; part++) {
			point(left + wide / 4 + part * 8, top + 15 + part * 8);
			await sleep(16);
		}
	});
	check(!window.get_maximize_flags(), 'flow: the drag did not start');
	press(Clutter.ButtonState.RELEASED);
	await sleep(300);
	await during('maximize while it swings', actor, async () => {
		Main.extensionManager.lookup(GLASS).stateObj._motions[1]._jellies.get(actor).push(300, -200);
		await sleep(50);
		window.maximize();
	});
	await during('minimize while unmaximizing', actor, async () => {
		window.unmaximize();

		for (let i = 0; i < 100 && !wm._resizing.has(actor); i++) {
			await sleep(5);
		}

		await sleep(60);
		window.minimize();
	});
	check(!actor.visible, 'flow: not minimized');

	// The lamp turns around where it is.
	const lamp = [];
	const bend = global.stage.connect('before-paint', () => lamp.push(actor.get_effects()[0]?.progress));

	window.unminimize();
	await sleep(200);
	window.minimize();
	await sleep(120);
	window.unminimize();
	await sleep(1000);
	global.stage.disconnect(bend);

	const bends = lamp.filter(progress => progress !== undefined);
	const leap = Math.max(...bends.slice(1).map((progress, index) => Math.abs(progress - bends[index])));

	console.log(`FLOW lamp: ${bends.length} frames, largest step ${(leap * 100).toFixed()}%`);
	check(bends.length > 10 && leap < 0.25, `flow: the lamp jumps ${leap}`);
	settled('lamp', actor);

	// Turned off in the middle of it: the window is where it belongs at once.
	const { _settings: settings } = Main.extensionManager.lookup(GLASS).stateObj;

	window.maximize();
	await sleep(150);
	settings.set_int('motion-strength', 0);
	await sleep(700);
	settled('restarted while maximizing', actor);
	idle('restarted while maximizing');

	// Without any swing it grows no smaller than it ends.
	let least = Infinity;
	const narrow = global.stage.connect('before-paint', () => {
		if (!window.get_maximize_flags() && !wm._resizePending.has(actor)) {
			least = Math.min(least, actor.scale_x);
		}
	});

	await during('unmaximize without swing', actor, () => window.unmaximize());
	global.stage.disconnect(narrow);
	check(least > 0.999, `flow: swings to ${least} although it should not`);
	settings.reset('motion-strength');
	await sleep(700);
	St.Settings.get().inhibit_animations();
	window.maximize();
	await sleep(600);
	settled('without animations', actor);
	idle('without animations');
	window.unmaximize();
	await sleep(600);
	settled('without animations', actor);
	idle('without animations');
	St.Settings.get().uninhibit_animations();
	await during('fullscreen', actor, () => window.make_fullscreen());
	await during('leave fullscreen', actor, () => window.unmake_fullscreen());
	await close('close', actor);
	global.stage.disconnect(paint);
	check(!problems.length, `flow: ${problems.join('; ')}`);
}

/** A music player of its own, on a connection of its own. */
function fakePlayer(name, metadata, more = {}) {
	const bus = Gio.DBusConnection.new_for_address_sync(GLib.getenv('DBUS_SESSION_BUS_ADDRESS'),
		Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, null, null);
	const calls = [];
	const props = ['PlaybackStatus:s', 'Metadata:a{sv}', 'Position:x', 'CanPlay:b', 'CanSeek:b', 'CanGoNext:b', 'CanGoPrevious:b',
		...'Shuffle' in more ? ['Shuffle:b', 'LoopStatus:s'] : []];
	const state = { PlaybackStatus: 'Paused', Metadata: metadata, Position: 30e6, CanPlay: true, CanSeek: true, CanGoNext: true,
		CanGoPrevious: false, ...more };
	const types = Object.fromEntries(props.map(prop => prop.split(':')));
	const target = {
		PlayPause: () => (player.set('PlaybackStatus', state.PlaybackStatus === 'Playing' ? 'Paused' : 'Playing'), calls.push('PlayPause')),
		Next: () => void calls.push('Next'),
		Previous: () => void calls.push('Previous'),
		Seek: by => void calls.push(`Seek ${by}`),
		SetPosition: (id, to) => {
			state.Position = to;
			calls.push(`SetPosition ${id} ${to}`);
		},
	};

	for (const prop of Object.keys(types)) {
		Object.defineProperty(target, prop, { get: () => state[prop], set: value => player.set(prop, value) });
	}

	const exported = Gio.DBusExportedObject.wrapJSObject(`<node><interface name="org.mpris.MediaPlayer2.Player">
		<method name="PlayPause"/><method name="Next"/><method name="Previous"/>
		<method name="Seek"><arg type="x" direction="in"/></method>
		<method name="SetPosition"><arg type="o" direction="in"/><arg type="x" direction="in"/></method>
		<signal name="Seeked"><arg type="x"/></signal>
		${Object.entries(types).map(([prop, type]) => `<property name="${prop}" type="${type}" access="readwrite"/>`).join('')}
		</interface></node>`, target);
	const root = Gio.DBusExportedObject.wrapJSObject(`<node><interface name="org.mpris.MediaPlayer2"><method name="Raise"/>
		<property name="CanRaise" type="b" access="read"/><property name="Identity" type="s" access="read"/>
		<property name="DesktopEntry" type="s" access="read"/></interface></node>`,
	{ Raise: () => void calls.push('Raise'), CanRaise: true, Identity: name, DesktopEntry: 'org.gnome.Calculator' });
	const player = {
		calls, state,
		set(prop, value) {
			state[prop] = value;
			exported.emit_property_changed(prop, new GLib.Variant(types[prop], value));
			exported.flush();
		},
		quit: () => bus.close_sync(null),
	};

	exported.export(bus, '/org/mpris/MediaPlayer2');
	root.export(bus, '/org/mpris/MediaPlayer2');
	Gio.bus_own_name_on_connection(bus, `org.mpris.MediaPlayer2.${name}`, 0, null, null);

	return player;
}

async function checkMedia() {
	const glass = Main.extensionManager.lookup(GLASS).stateObj;
	const { _settings: settings, _panes: panes } = glass;
	const { statusArea } = Main.panel;
	const messages = statusArea.dateMenu._messageList._messageView;
	const capsule = () => statusArea['glass-surfaces-media'];
	const media = () => glass._modules._running.find(([key]) => key === 'show-media')?.[1];
	const v = (type, value) => new GLib.Variant(type, value);
	const lyrics = '[00:01.00]First line\n[00:28.00]The line that is sung right now, and it is long enough to need two rows\n'
		+ Array.from({ length: 20 }, (_, i) => `[01:${10 + i}.00]Line ${i}`).join('\n');
	const song = {
		'mpris:trackid': v('o', '/song/1'), 'xesam:title': v('s', 'A Song With Quite a Long Title Indeed'), 'xesam:artist': v('as', ['Someone', 'Else']),
		'mpris:length': v('x', 200e6), 'mpris:artUrl': v('s', `file://${GLib.getenv('WALLPAPER')}`), 'xesam:asText': v('s', lyrics),
	};
	const one = fakePlayer('One', song, { Shuffle: false, LoopStatus: 'None' });

	await sleep(600);
	check(messages._playerToMessage.size === 1, 'media: the Shell does not see the player');
	check(!capsule(), 'media: on without being asked');
	settings.set_boolean('show-logo', true);
	settings.set_boolean('show-media', true);
	await sleep(900);
	check(messages._playerToMessage.size === 0 && !messages.messages.some(message => message.has_style_class_name('media-message')), `media: also in the calendar: ${messages.messages}`);

	const row = () => capsule().get_first_child();
	const [cover, title, equalizer, controls] = row().get_children();
	check(capsule().mapped && title.child !== null && title.width > 60, `media: title is ${title.width} wide`);
	check(cover._surface, 'media: no cover');
	check(controls.width === 0, 'media: buttons without a pointer');
	check(!equalizer._listener, 'media: listens while paused');
	await shoot('media-paused');
	one.set('PlaybackStatus', 'Playing');
	await sleep(400);
	check(equalizer._listener, 'media: does not listen');
	const heights = new Set(await watch(() => equalizer.get_first_child().scale_y, 900));
	check(heights.size > 12, `media: dances in ${heights.size} steps`);

	// The pointer brings out the buttons, which do not open the card.
	const pointer = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
	const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
	const click = async actor => {
		const [x, y] = actor.get_transformed_position();
		const [width, height] = actor.get_transformed_size();

		move(x + width / 2, y + height / 2);
		await sleep(150);

		for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED]) {
			pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
			await sleep(60);
		}

		await sleep(250);
	};
	const [coverX, coverY] = cover.get_transformed_position();

	move(coverX + 5, coverY + 5);
	const opening = await watch(() => controls.width, 900);
	check(Math.max(...opening) > controls.width && controls.width > 50, `media: buttons went from ${opening[0]} to ${controls.width}`);
	await shoot('media-hover');
	const [, , next] = controls.get_first_child().get_children();
	await click(next);
	check(one.calls.join() === 'Next', `media: next did ${one.calls}`);
	check(!capsule().menu.isOpen, 'media: a button in the capsule opened the card');
	await click(controls.get_first_child().get_children()[1]);
	check(one.state.PlaybackStatus === 'Paused', 'media: does not pause');
	await sleep(300);
	check(!equalizer._listener && equalizer.get_children().every(bar => bar.scale_y === 0.25), 'media: bars do not settle');
	one.set('PlaybackStatus', 'Playing');

	const volume = [];
	const { _volumeOutput: output } = statusArea.quickSettings;
	output._handleScroll = (_item, dy) => volume.push(dy);
	pointer.notify_discrete_scroll(GLib.get_monotonic_time(), Clutter.ScrollDirection.UP, Clutter.ScrollSource.WHEEL);
	await sleep(200);
	delete output._handleScroll;
	check(volume.length && volume[0] < 0, `media: the wheel did ${volume}`);

	// Too many icons: only the title gives way.
	const side = (Main.panel.width - Main.panel._centerBox.width) / 2;
	move(800, 600);
	await sleep(700);
	// Around 90 px more than there is room for.
	const each = Math.floor((side - Main.panel._leftBox.get_preferred_width(-1)[1] + 90) / 3);
	const crowdWith = (i, width) => {
		const button = new PanelMenu.Button(0, 'crowd', true);
		button.add_child(new St.Widget({ width: width - 24, height: 10, style: 'background-color: gray;' }));
		Main.panel.addToStatusArea(`crowd-${i}`, button, 9, 'left');
		return button;
	};
	const crowd = [0, 1, 2].map(i => crowdWith(i, each));
	await sleep(900);
	const last = crowd.at(-1).container.allocation.x2;
	check(last <= Main.panel._leftBox.width + 1 && crowd.every(button => button.width >= button.get_preferred_width(-1)[1]), `shrink: ends at ${last} of ${Main.panel._leftBox.width}`);
	await shoot('media-crowded-little');
	crowd.push(crowdWith(3, 60));
	await sleep(500);
	await shoot('media-crowded');
	check(title.get_first_child().opacity === 0 && cover.width >= 20, `shrink: title of ${title.width} still shows`);
	crowd.forEach(button => button.destroy());
	await sleep(400);

	// Outputs, which the test has not got.
	const devices = ['Speakers', 'Headphones'].map((description, id) => ({
		description, origin: 'Test', get_id: () => id, get_gicon: () => Gio.ThemedIcon.new('audio-speakers-symbolic'),
	}));
	const picked = [];
	output._output._deviceItems = new Map(devices.map((device, id) => [id, { destroy() {} }]));
	output._output._lookupDevice = id => devices[id];
	output._output._activateDevice = device => picked.push(device.description);
	media()._host.card._syncOutput();

	await click(cover);
	await sleep(900);
	check(capsule().menu.isOpen, 'media: the card did not open');
	const { card } = media()._host;
	checkPane(capsule().menu.box, 'media card');
	check(card._passed.text === '0:30' && card._left.text === '-2:50', `media: at ${card._passed.text} ${card._left.text}`);
	await shoot('media-card');
	one.calls.length = 0;
	await click(card._seek);
	check(/^SetPosition \/song\/1 (99|10[01])\d{6}$/.test(one.calls.join()), `media: seeking did ${one.calls}`);
	await click(card._shuffle);
	await click(card._loop);
	check(one.state.Shuffle === true && one.state.LoopStatus === 'Playlist' && card._loop.checked, `media: shuffle ${one.state.Shuffle}, loop ${one.state.LoopStatus}`);
	one.state.Position = 30e6;
	await click(card._output);
	await sleep(400);
	await shoot('media-outputs');
	await click(card._drawer.get_first_child().get_children()[1]);
	check(picked.join() === 'Headphones' && !card._output.checked, `media: output ${picked}`);
	await sleep(400);
	check(!card._drawer.visible, 'media: the drawer stays');
	await click(card._lyrics);
	await sleep(1300);
	check(card._view?._at === 1, `media: sings line ${card._view?._at}`);
	await shoot('media-lyrics');
	one.calls.length = 0;
	await click(card._view._box.get_children()[2]);
	check(one.calls.join() === 'SetPosition /song/1 70000000', `media: a line of the lyrics did ${one.calls}`);

	// Another one starts and takes over; one without a title, length, cover or id.
	const two = fakePlayer('Two', { 'xesam:title': v('i', 3), 'xesam:artist': v('s', 'odd'), 'mpris:artUrl': v('s', 'nonsense') }, { CanSeek: false });
	await sleep(400);
	check(media()._players.name && media()._players.current._busName.endsWith('One'), 'media: a paused player took over');
	two.set('PlaybackStatus', 'Playing');
	await sleep(900);
	check(media()._players.current._busName.endsWith('Two') && !card._seek.visible, 'media: the new player did not take over');
	check(!card._cover._surface, 'media: the old cover stays');
	await click(card._lyrics);
	await click(card._source);
	await sleep(500);
	await shoot('media-players');
	await click(card._drawer.get_first_child().get_children()[0]);
	check(media()._players.current._busName.endsWith('One'), 'media: did not switch players');
	await sleep(700);
	fakePlayer('playerctld', song).set('PlaybackStatus', 'Playing');
	await sleep(400);
	check(media()._players.list.length === 2, 'media: lists the repeater');
	one.quit();
	await sleep(600);
	check(media()._players.current._busName.endsWith('Two') && capsule().menu.isOpen, 'media: lost when a player quit');
	two.quit();
	await sleep(700);
	check(!capsule().visible && !capsule().menu.isOpen, 'media: stays without players');

	// The lock screen of the Shell, with a card that is open on the way in.
	const three = fakePlayer('Three', song, { PlaybackStatus: 'Playing' });
	await sleep(700);
	check(capsule().visible, 'media: did not come back');
	capsule().menu.open();
	await sleep(100);
	const shield = Main.layoutManager.screenShieldGroup;
	const holder = new St.Widget({ width: global.screen_width, height: global.screen_height });
	shield.add_child(holder);
	const dialog = new UnlockDialog(holder);
	dialog.set_size(global.screen_width, global.screen_height);
	shield.show();
	dialog.show();
	await sleep(500);
	check(dialog._notificationsBox._players.size > 0, 'lock: the Shell shows no player to take the place of');
	Main.sessionMode.pushMode('unlock-dialog');
	await sleep(1500);
	const state = () => Main.extensionManager.lookup(GLASS).state;
	check(state() === 1 && glass._locked, `lock: state ${state()}`);
	check(!glass._docks.length && !glass._panes.size && !glass._windows && !glass._motions, 'lock: glass is still there');
	check(!capsule() && dialog._notificationsBox._players.size === 0, 'lock: not the only card');
	const locked = media()._host;
	check(locked.card.mapped && locked._bin.width > 300, 'lock: no card');
	const backdrop = locked._bin.get_first_child()._backdrop.get_children().map(({ source }) => source);
	check(backdrop.length === 1 && backdrop[0] === dialog._backgroundGroup, 'lock: glass shows more than the wallpaper');
	const logo = statusArea['glass-surfaces-logo'];
	check(logo.mapped && !logo.reactive && !logo.can_focus && !(logo.menu instanceof PopupMenu), 'lock: the logo does something');
	await shoot('lock');
	three.calls.length = 0;
	await click(locked.card._transport.buttons[1]);
	check(three.state.PlaybackStatus === 'Paused', 'lock: does not pause');
	check(!locked.card._lyrics, 'lock: lyrics');

	const policy = new Gio.Settings({ schema_id: 'org.gnome.desktop.notifications' });
	policy.set_boolean('show-in-lock-screen', false);
	three.set('PlaybackStatus', 'Playing');
	await sleep(400);
	check(!locked._bin.visible, 'lock: shows an app that may not');
	policy.reset('show-in-lock-screen');
	settings.set_int('icon-size', 40);
	await sleep(500);
	check(!glass._docks.length && media()._host.card.mapped, 'lock: a setting brought the dock back');

	Main.sessionMode.popMode('unlock-dialog');
	await sleep(100);
	check(dialog._notificationsBox._notificationBox.get_children().some(child => child.has_style_class_name('glass-lock-card')), 'unlock: the card is gone before the lock screen is');
	await sleep(900);
	check(panes.size === glass._panes.size && glass._docks.length && capsule().visible, 'unlock: not everything came back');
	dialog.destroy();
	holder.destroy();
	shield.hide();
	await sleep(400);
	await shoot('unlocked');

	// Off, and the calendar gets its players back.
	settings.set_boolean('show-media', false);
	await sleep(500);
	check(messages._playerToMessage.size >= 1 && !capsule(), 'media: the calendar stays without');
	const again = fakePlayer('Four', song);
	await sleep(500);
	check([...messages._playerToMessage.keys()].some(player => player._busName.endsWith('Four')), 'media: the calendar misses a new player');
	again.quit();
	settings.set_boolean('show-media', true);
	await sleep(500);
	capsule().menu.open();
	await sleep(60);
	Main.extensionManager.disableExtension(GLASS);
	await sleep(500);
	check(!capsule() && messages._playerToMessage.size >= 1, 'disabled: media left behind');
	three.quit();
}

const newBus = () => Gio.DBusConnection.new_for_address_sync(GLib.getenv('DBUS_SESSION_BUS_ADDRESS'),
	Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, null, null);

/** An app with a tray icon. `props` maps a name to a variant; `entries` is its menu. */
function fakeTrayApp(props, entries = null, { path = '/StatusNotifierItem', activates = true } = {}) {
	const bus = newBus();
	const calls = [];
	const node = ([id, values, children = []]) => new GLib.Variant('(ia{sv}av)', [id, values, children.map(node)]);
	const reply = (invocation, value = null) => invocation.return_value(value);
	const all = { ...props, ...entries && { Menu: new GLib.Variant('o', '/menu') } };
	const methods = `${activates ? '<method name="Activate"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>' : ''}
		<method name="SecondaryActivate"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
		<method name="ContextMenu"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>
		<method name="Scroll"><arg type="i" direction="in"/><arg type="s" direction="in"/></method>`;
	const parse = (xml, iface) => Gio.DBusNodeInfo.new_for_xml(`<node><interface name="${iface}">${xml}</interface></node>`).lookup_interface(iface);
	const properties = Object.entries(all).map(([name, value]) => `<property name="${name}" type="${value.get_type_string()}" access="read"/>`).join('');

	bus.register_object(path, parse(methods + properties, 'org.kde.StatusNotifierItem'), (_bus, _sender, _path, _iface, method, parameters, invocation) => {
		calls.push([method, ...parameters.deepUnpack()].join(' '));
		reply(invocation);
	}, (_bus, _sender, _path, _iface, name) => all[name], null);

	const app = {
		bus, calls, entries,
		signal: name => bus.emit_signal(null, path, 'org.kde.StatusNotifierItem', name, null),
		set(name, value) {
			all[name] = value;
			app.signal('NewIcon');
		},
		menuChanged: () => bus.emit_signal(null, '/menu', 'com.canonical.dbusmenu', 'LayoutUpdated', new GLib.Variant('(ui)', [2, 0])),
		quit: () => bus.close_sync(null),
	};

	if (entries) {
		bus.register_object('/menu', parse(`<method name="GetLayout"><arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="as" direction="in"/>
			<arg type="u" direction="out"/><arg type="(ia{sv}av)" direction="out"/></method>
			<method name="AboutToShow"><arg type="i" direction="in"/><arg type="b" direction="out"/></method>
			<method name="Event"><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="in"/><arg type="u" direction="in"/></method>`,
		'com.canonical.dbusmenu'), (_bus, _sender, _path, _iface, method, parameters, invocation) => {
			const [id, name] = parameters.deepUnpack();

			if (method === 'GetLayout') {
				reply(invocation, GLib.Variant.new_tuple([new GLib.Variant('u', 1), node([0, {}, app.entries])]));
			} else {
				calls.push(method === 'Event' ? `${name} ${id}` : `AboutToShow ${id}`);
				reply(invocation, method === 'AboutToShow' ? new GLib.Variant('(b)', [false]) : null);
			}
		}, null, null);
	}

	return app;
}

/** Whether everything in the top bar sits in a pill of its own that does not touch the next one. */
function checkPills(least) {
	const { _pills: glass } = Main.extensionManager.lookup(GLASS).stateObj;
	const { activities } = Main.panel.statusArea;
	const pills = [...glass._swells.keys()].map(button => glass._pill(button, 0)).filter(pill => pill).sort(([a], [b]) => a - b);

	check(!activities.visible && !activities.container.width, 'pills: the workspace button is there');
	check(pills.length === glass.pillCount && pills.length >= least, `pills: only ${pills.length}`);
	check(pills.every(([x, y, wide, high]) => x - wide >= 0 && x + wide <= Main.panel.width && y - high >= 0 && y + high <= Main.panel.height),
		`pills: outside the bar, ${JSON.stringify(pills)}`);
	check(pills.every(([x, , wide], i) => !i || x - wide > pills[i - 1][0] + pills[i - 1][2] + 2), `pills: they touch, ${JSON.stringify(pills)}`);
}

/** Every part at once, in the order that it belongs in, and the pages of the settings. */
async function checkTogether() {
	const glass = Main.extensionManager.lookup(GLASS).stateObj;
	const { _settings: settings } = glass;
	const { statusArea } = Main.panel;
	const parts = ['show-logo', 'show-media', 'show-tray', 'show-vitals', 'show-awake'];
	const v = (type, value) => new GLib.Variant(type, value);
	const right = actor => actor.get_transformed_position()[0] + actor.get_transformed_size()[0];
	const left = actor => actor.get_transformed_position()[0];
	const capsules = () => ['logo', 'media', 'tray'].map(name => statusArea[`glass-surfaces-${name}`]);

	Main.overview.hide();
	check(statusArea.activities.visible, 'pills: the workspace button is gone without any part');
	settings.set_strv('tray-pinned', ['app-0', 'app-1', 'app-2']);
	settings.set_strv('vitals-pinned', ['processor/usage', 'memory/usage', 'network/download', 'battery/power', 'graphics/usage']);
	parts.forEach(key => settings.set_boolean(key, true));

	const player = fakePlayer('One', { 'xesam:title': v('s', 'A Song With Quite a Long Title Indeed'), 'xesam:artist': v('as', ['Someone']),
		'mpris:length': v('x', 200e6), 'mpris:artUrl': v('s', `file://${GLib.getenv('WALLPAPER')}`) });
	await sleep(600);
	player.set('PlaybackStatus', 'Playing');

	const apps = Array.from({ length: 5 }, (_, i) => fakeTrayApp({ Id: v('s', `app-${i}`), Title: v('s', `App ${i}`),
		IconName: v('s', ['mail-unread', 'folder', 'user-trash', 'camera-photo', 'printer'][i] + '-symbolic') }));
	apps.forEach(app => app.bus.call('org.kde.StatusNotifierWatcher', '/StatusNotifierWatcher', 'org.kde.StatusNotifierWatcher',
		'RegisterStatusNotifierItem', v('(s)', [app.bus.get_unique_name()]), null, 0, 2000, null, null));
	await sleep(2500);

	check(glass._modules._running.length === parts.length, `together: only ${glass._modules._running.map(([key]) => key)} run`);
	const inOrder = () => capsules().every((capsule, i, all) => capsule.visible && (!i || left(capsule) + 1 >= right(all[i - 1])));
	check(inOrder(), `together: the capsules are at ${capsules().map(left)}`);
	check(right(Main.panel._leftBox) <= left(Main.panel._centerBox) + 1, 'together: the left side runs into the clock');
	check(right(Main.panel._centerBox) <= left(Main.panel._rightBox) + 1, 'together: the right side runs into the clock');
	checkPills(6);
	await shoot('together');

	// Nobody sees the top bar below a fullscreen window, so nothing of it runs.
	const window = global.get_window_actors().map(actor => actor.meta_window).find(({ window_type: type }) => type === Meta.WindowType.NORMAL);

	if (window) {
		const equalizer = capsules()[1].get_first_child().get_children()[2];
		const numbers = glass._modules._running.find(([key]) => key === 'show-vitals')[1];
		const recorder = equalizer._listener?._process;

		check(recorder?.get_identifier() && numbers._timer, 'together: nothing runs to begin with');
		window.make_fullscreen();
		await sleep(1200);
		check(!equalizer.mapped && !equalizer._listener && !recorder.get_identifier(), 'fullscreen: still listens');
		check(!numbers._timer && !numbers._second, 'fullscreen: still reads the sensors');
		window.unmake_fullscreen();
		await sleep(1200);
		check(equalizer._listener?._process.get_identifier() && numbers._timer, 'fullscreen: does not go on afterwards');
	}

	// The glass swells below the pointer on a spring, and gives when pressed.
	const mouse = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
	const [logo] = capsules();
	const half = () => glass._pills._pill(logo, glass._pills._swells.get(logo).value)[2];
	const rest = half();
	const move = actor => mouse.notify_absolute_motion(GLib.get_monotonic_time(), left(actor) + actor.width / 2, 20);

	move(logo);
	const swelling = await watch(half, 700);
	const steps = swelling.slice(1).map((now, i) => Math.abs(now - swelling[i]));
	check(Math.max(...swelling) > swelling.at(-1) + 0.1 && swelling.at(-1) > rest + 1, `pills: hovering goes from ${rest} over ${Math.max(...swelling)} to ${swelling.at(-1)}`);
	check(Math.max(...steps) < 2, `pills: hovering jumps by ${Math.max(...steps)}`);
	await shoot('together-hover');
	move(Main.panel.statusArea.dateMenu);
	await sleep(700);
	check(Math.abs(half() - rest) < 0.1, `pills: stays at ${half()} of ${rest}`);

	// Less room on both sides, as with a few other extensions: all of it gives way, and nothing gets lost.
	const others = ['left', 'right'].map(side => {
		const button = new PanelMenu.Button(0, 'other', true);

		button.add_child(new St.Widget({ width: side === 'left' ? 330 : 420, height: 10, style: 'background-color: gray;' }));
		return Main.panel.addToStatusArea(`other-${side}`, button, side === 'left' ? 9 : 1, side);
	});
	await sleep(900);
	await shoot('together-crowded');
	checkPills(7);
	const vitals = statusArea['glass-surfaces-vitals'];
	const row = glass._modules._running.find(([key]) => key === 'show-vitals')[1]._stages.shown;
	check(!row || Math.abs(row.width - vitals.width) < 1, `together: ${row?.width} of vitals in a pill of ${vitals.width}`);
	check(inOrder(), `together: when crowded the capsules are at ${capsules().map(left)}`);
	check(right(others[0]) <= left(Main.panel._centerBox) + 1, `together: the other icon ends at ${right(others[0])}`);
	check(right(statusArea.quickSettings) <= Main.panel.width + 1
		&& statusArea.quickSettings.width + 1 >= statusArea.quickSettings.get_preferred_width(-1)[1], 'together: the system icons are cut off');
	const pins = glass._modules._running.find(([key]) => key === 'show-tray')[1]._pins;
	const shown = pins.get_children().filter(button => button.opacity > 0).length;
	check(pins.get_parent().width - shown * pins.first_child.width < pins.first_child.width * 2, `together: ${shown} icons in ${pins.get_parent().width} px`);
	others.forEach(button => button.destroy());

	// Any other setting makes it all anew.
	settings.set_int('icon-size', 40);
	await sleep(2500);
	check(glass._modules._running.length === parts.length && inOrder(), 'together: something is missing after a change');
	check(statusArea['glass-surfaces-tray'].visible, 'together: the tray lost its icons');

	// The pages of the settings, by clicking where they are.
	const pointer = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
	const click = async (x, y) => {
		const { x: frameX, y: frameY, width } = global.display.focus_window.get_frame_rect();

		pointer.notify_absolute_motion(GLib.get_monotonic_time(), frameX + width / 2 + x, frameY + y);
		await sleep(150);

		for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED]) {
			pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
			await sleep(60);
		}

		await sleep(900);
	};

	Main.extensionManager.openExtensionPrefs(GLASS, '', {});

	for (let i = 0; i < 100 && global.display.focus_window?.title !== 'Glass Surfaces'; i++) {
		await sleep(100);
	}

	await sleep(1000);
	await click(120, 24);
	await sleep(700);
	await shoot('settings-bar');
	await click(-150, 345);
	await shoot('settings-vitals');
	global.display.focus_window.delete(global.get_current_time());
	await sleep(500);
	settings.set_boolean('hide-workspaces', false);
	settings.set_boolean('panel-pills', false);
	await sleep(700);
	check(statusArea.activities.visible && !glass._pills, 'pills: they cannot be turned off');
	parts.forEach(key => settings.reset(key));
	await sleep(700);
	check(!glass._modules._running.length && capsules().every(capsule => !capsule) && !statusArea['glass-surfaces-vitals'], 'together: something stays after turning it off');
}

async function checkTray() {
	const glass = Main.extensionManager.lookup(GLASS).stateObj;
	const { _settings: settings } = glass;
	const capsule = () => Main.panel.statusArea['glass-surfaces-tray'];
	const tray = () => glass._modules._running.find(([key]) => key === 'show-tray')?.[1];
	const v = (type, value) => new GLib.Variant(type, value);
	const names = items => items.map(({ key }) => key).join();
	const square = (size, [a, r, g, b]) => [size, size, new Uint8Array(size * size * 4).map((_, i) => [a, r, g, b][i % 4])];
	const register = async (app, service) => {
		// On a connection of its own, but in the same process: it must not wait for itself.
		app.bus.call('org.kde.StatusNotifierWatcher', '/StatusNotifierWatcher', 'org.kde.StatusNotifierWatcher',
			'RegisterStatusNotifierItem', v('(s)', [service]), null, 0, 2000, null, null);
		await sleep(400);
	};
	const pointer = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
	const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
	const press = (state, button = Clutter.BUTTON_PRIMARY) => pointer.notify_button(GLib.get_monotonic_time(), button, state);
	const middle = actor => {
		const [[x, y], [width, height]] = [actor.get_transformed_position(), actor.get_transformed_size()];

		return [x + width / 2, y + height / 2];
	};
	const click = async (actor, button = Clutter.BUTTON_PRIMARY) => {
		move(...middle(actor));
		await sleep(150);
		press(Clutter.ButtonState.PRESSED, button);
		await sleep(60);
		press(Clutter.ButtonState.RELEASED, button);
		await sleep(700);
	};

	// Someone else has the tray: ours waits.
	const rival = newBus();
	const rivalName = Gio.bus_own_name_on_connection(rival, 'org.kde.StatusNotifierWatcher', 0, null, null);
	await sleep(300);
	settings.set_boolean('show-logo', true);
	settings.set_boolean('show-tray', true);
	await sleep(700);
	check(!capsule().visible, 'tray: there without icons');

	const early = fakeTrayApp({ Id: v('s', 'early'), Title: v('s', 'Early Bird'), IconName: v('s', 'mail-unread-symbolic') });
	const earlyName = Gio.bus_own_name_on_connection(early.bus, 'org.kde.StatusNotifierItem-77-1', 0, null, null);
	await sleep(300);
	check(!capsule().visible, 'tray: took icons although another one has the name');
	Gio.bus_unown_name(rivalName);
	await sleep(900);
	check(capsule().visible && tray()._service.items.length === 1, `tray: did not take over, ${tray()._service.items.length} icons`);

	// All ways to register and to send an icon.
	const pixels = fakeTrayApp({ Id: v('s', 'pixels'), Title: v('s', 'Pixels With a Rather Long Name'),
		IconPixmap: v('a(iiay)', [square(22, [255, 250, 120, 20]), square(64, [255, 30, 160, 250])]) });
	await register(pixels, 'nonsense!');
	check(tray()._service.items.length === 1, 'tray: took nonsense');
	await register(pixels, pixels.bus.get_unique_name());
	await register(pixels, pixels.bus.get_unique_name());

	const entries = [
		[1, { label: v('s', '_Open Window') }],
		[2, { type: v('s', 'separator') }],
		[3, { label: v('s', 'Sound'), 'toggle-type': v('s', 'checkmark'), 'toggle-state': v('i', 1) }],
		[4, { label: v('s', 'Not now'), enabled: v('b', false) }],
		[5, { label: v('s', 'Status'), 'children-display': v('s', 'submenu') }, [
			[6, { label: v('s', 'Online'), 'toggle-type': v('s', 'radio'), 'toggle-state': v('i', 1) }],
			[7, { label: v('s', 'Away'), 'toggle-type': v('s', 'radio'), 'toggle-state': v('i', 0) }]]],
		[8, { label: v('s', 'Hidden'), visible: v('b', false) }],
		[9, { label: v('i', 7), enabled: v('s', 'odd') }],
	];
	// No Activate, like every app that uses libayatana-appindicator.
	const folder = GLib.dir_make_tmp('tray-XXXXXX');
	GLib.file_set_contents(`${folder}/own-icon.svg`, '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="#2ecc71"/></svg>');
	const chat = fakeTrayApp({ Id: v('s', 'chat'), Title: v('s', 'Chat'), Status: v('s', 'Active'), IconName: v('s', 'own-icon'), IconThemePath: v('s', folder) },
		entries, { path: '/org/ayatana/NotificationItem/chat', activates: false });
	await register(chat, '/org/ayatana/NotificationItem/chat');

	const electron = fakeTrayApp({ Id: v('s', 'chrome_status_icon_1'), IconName: v('s', 'does-not-exist') });
	await register(electron, '/StatusNotifierItem');
	const odd = fakeTrayApp({ Id: v('i', 3), Title: v('b', true), Status: v('s', 'What'), IconName: v('s', 'folder'),
		IconPixmap: v('s', 'no'), Menu: v('s', 'not a path') });
	await register(odd, '/StatusNotifierItem');
	const lying = fakeTrayApp({ Id: v('s', 'lying'), IconPixmap: v('a(iiay)', [[4096, 4096, [1, 2]], [32, 32, [1]], [-5, 9, []]]) });
	await register(lying, '/StatusNotifierItem');
	const idle = fakeTrayApp({ Id: v('s', 'idle'), Status: v('s', 'Passive'), IconName: v('s', 'folder') });
	await register(idle, '/StatusNotifierItem');
	const empty = fakeTrayApp({ Nothing: v('s', '') });
	await register(empty, '/StatusNotifierItem');
	await sleep(1200);

	const board = () => tray()._board;
	const { _service: service } = tray();
	const item = key => tray()._service.items.find(other => other.key === key);
	check(service.items.length === 7, `tray: has ${names(service.items)}`);
	check(board().others.length === 6 && !board().pinned.length, `tray: shows ${names(board().others)}`);
	check(item('early').icon instanceof Gio.ThemedIcon && item('chat').icon.get_file?.().get_basename() === 'own-icon.svg', 'tray: wrong icons by name');
	check(item('pixels').icon instanceof St.ImageContent && item('pixels').icon.preferred_width === 64, 'tray: wrong picture');
	check(item('gnome-shell:chrome_status_icon_1'), 'tray: Electron apps all look the same');
	await shoot('tray-bar');

	// The card, and dragging in it.
	await click(tray()._capsule.get_first_child().get_children()[1]);
	check(capsule().menu.isOpen, 'tray: the card did not open');
	checkPane(capsule().menu.box, 'tray card');
	await sleep(500);
	await shoot('tray-card');
	const cell = key => board()._cells.get(item(key));
	const drag = async (from, to) => {
		const [x, y] = middle(from);

		move(x, y);
		await sleep(150);
		press(Clutter.ButtonState.PRESSED);

		for (let step = 1; step <= 12; step++) {
			move(x + (to[0] - x) * step / 12, y + (to[1] - y) * step / 12);
			await sleep(16);
		}

		await sleep(400);
		await shoot(`tray-dragging-${from.item.key}`);
		press(Clutter.ButtonState.RELEASED);
		await sleep(600);
	};
	const [boardX, boardY] = board().get_transformed_position();
	const before = capsule();
	await drag(cell('chat'), [boardX + 30, boardY + 60]);
	check(names(board().pinned) === 'chat' && settings.get_strv('tray-pinned').join() === 'chat', `tray: pinned ${names(board().pinned)}`);
	check(before === capsule() && capsule().menu.isOpen, 'tray: a drag closed the card');
	check(!chat.calls.length, `tray: a drag did ${chat.calls}`);
	await drag(cell('pixels'), [boardX + 30, boardY + 60]);
	check(names(board().pinned) === 'pixels,chat', `tray: order is ${names(board().pinned)}`);
	await drag(cell('chat'), [boardX + 10, boardY + 60]);
	check(names(board().pinned) === 'chat,pixels' && settings.get_strv('tray-order').slice(0, 2).join() === 'chat,pixels', `tray: order is ${settings.get_strv('tray-order')}`);
	await shoot('tray-pinned');
	check(tray()._buttons.length === 2 && tray()._buttons.every(button => button.mapped), 'tray: pinned icons are not in the top bar');

	// Left click, and what comes of one that only has a menu.
	await click(cell('early'));
	check(early.calls.some(call => call.startsWith('Activate ')) && !capsule().menu.isOpen, `tray: a click did ${early.calls}`);
	await sleep(500);
	const [chatPin, pixelsPin] = tray()._buttons;
	await click(pixelsPin, Clutter.BUTTON_MIDDLE);
	check(pixels.calls.some(call => call.startsWith('SecondaryActivate ')), `tray: a middle click did ${pixels.calls}`);
	pointer.notify_discrete_scroll(GLib.get_monotonic_time(), Clutter.ScrollDirection.UP, Clutter.ScrollSource.WHEEL);
	await sleep(200);
	check(pixels.calls.includes('Scroll 120 vertical'), `tray: the wheel did ${pixels.calls}`);
	await click(pixelsPin, Clutter.BUTTON_SECONDARY);
	check(pixels.calls.some(call => call.startsWith('ContextMenu ')) && !capsule().menu.isOpen, `tray: without a menu it did ${pixels.calls}`);
	await click(chatPin);
	await sleep(500);
	const entry = text => find(tray()._section.box, actor => actor.label?.text === text);
	check(capsule().menu.isOpen && entry('Open Window') && !tray()._grid.visible, 'tray: no menu');
	check(chat.calls.includes('AboutToShow 0') && chat.calls.includes('opened 0'), `tray: the app heard ${chat.calls}`);
	check(!entry('Hidden').visible && !entry('Not now').sensitive, 'tray: menu ignores what is hidden or off');
	entry('Status').menu.open();
	await sleep(600);
	await shoot('tray-menu');
	check(chat.calls.includes('opened 5'), 'tray: a submenu says nothing');

	// It changes below the pointer: the submenu stays open.
	const sound = entry('Sound');
	chat.entries = entries.map(([id, values, children]) =>
		[id, id === 3 ? { ...values, label: v('s', 'Muted'), 'toggle-state': v('i', 0) } : values, children]);
	chat.menuChanged();
	await sleep(400);
	check(sound.label.text === 'Muted' && entry('Status').menu.isOpen, 'tray: a changed label rebuilt the menu');
	chat.entries = [...chat.entries, [10, { label: v('s', 'Added') }], ...Array.from({ length: 60 }, (_, i) => [20 + i, { label: v('s', `Entry ${i}`) }])];
	chat.menuChanged();
	await sleep(500);
	check(entry('Added'), 'tray: a new entry is missing');
	const [, menuY] = capsule().menu.box.get_transformed_position();
	check(menuY + capsule().menu.box.height <= global.screen_height, `tray: the menu is ${capsule().menu.box.height} high`);
	await shoot('tray-menu-long');
	await click(entry('Open Window'));
	check(chat.calls.includes('clicked 1') && !capsule().menu.isOpen, `tray: an entry did ${chat.calls}`);
	check(chat.calls.includes('closed 0'), 'tray: the app does not know that its menu closed');

	// The way back, and pinning with a button.
	await click(tray()._buttons[0], Clutter.BUTTON_SECONDARY);
	await click(tray()._pin);
	check(!settings.get_strv('tray-pinned').includes('chat') && capsule().menu.isOpen, 'tray: the pin does nothing');
	await click(tray()._header.get_first_child());
	check(tray()._grid.visible && names(board().pinned) === 'pixels', 'tray: no way back');

	// It calls, and quits while its menu is open.
	chat.set('Status', v('s', 'NeedsAttention'));
	await sleep(400);
	check(tray()._buttons.length === 2, 'tray: hides one that calls');
	await click(cell('chat'), Clutter.BUTTON_SECONDARY);
	check(tray()._header.visible, 'tray: no menu from the card');
	const glides = [...glass._motions[0]._glides._glides.values()];
	check(glides.every(({ row, _drop: drop }) => drop.opacity === 0 || row?.mapped), 'tray: a highlight stays behind without its icon');
	await shoot('tray-menu-from-card');
	chat.quit();
	await sleep(600);
	check(capsule().menu.isOpen && tray()._grid.visible && !item('chat'), 'tray: an app that quit is still there');
	capsule().menu.close();
	await sleep(700);

	// No room: just the arrow.
	const crowd = Main.panel.addToStatusArea('crowd', new PanelMenu.Button(0, 'crowd', true), 9, 'left');
	const width = 740 - Main.panel._leftBox.width;
	crowd.add_child(new St.Widget({ width: width + 20, height: 10, style: 'background-color: gray;' }));
	await sleep(400);
	await shoot('tray-crowded');
	check(tray()._pins.get_children().every(button => button.opacity === 0) && crowd.width >= width, `tray: takes ${tray()._fold.width} although there is no room`);
	crowd.destroy();

	// Anything that makes everything anew, and the lock screen.
	settings.set_int('icon-size', 40);
	check(capsule() !== before && capsule().visible && tray()._service === service, 'tray: lost its icons with a setting');
	await sleep(300);
	check(tray()._service === service && names(board().pinned) === 'pixels', 'tray: started over');
	const count = service.items.length;
	Main.sessionMode.pushMode('unlock-dialog');
	await sleep(700);
	check(!capsule() && !service.items.length, 'lock: the tray is there');
	Main.sessionMode.popMode('unlock-dialog');
	await sleep(1500);
	check(capsule().visible && tray()._service.items.length === count, `unlock: ${tray()._service.items.length} of ${count} icons`);

	// Everyone goes.
	Gio.bus_unown_name(earlyName);
	await sleep(300);
	check(!item('early') && item('pixels'), 'tray: keeps an icon whose name is gone');
	[early, pixels, electron, odd, lying, idle, empty].forEach(app => app.quit());
	await sleep(600);
	check(!capsule().visible, 'tray: stays without icons');
	settings.set_boolean('show-tray', false);
	await sleep(300);
	const [[owners]] = [Gio.DBus.session.call_sync('org.freedesktop.DBus', '/', 'org.freedesktop.DBus', 'ListNames', null, null, 0, -1, null).deepUnpack()];
	check(!capsule() && !owners.includes('org.kde.StatusNotifierWatcher'), 'tray: off, and still holds the name');
}

// Time on the processor of the thread that draws, in ms. Reads in other threads do not hold it up.
const busy = () => Number(new TextDecoder().decode(GLib.file_get_contents('/proc/thread-self/schedstat')[1]).split(' ')[0]) / 1e6;

async function checkVitals() {
	const glass = Main.extensionManager.lookup(GLASS).stateObj;
	const { _settings: settings } = glass;
	const { panel } = Main;
	const capsule = () => panel.statusArea['glass-surfaces-vitals'];
	const vitals = () => glass._modules._running.find(([key]) => key === 'show-vitals')?.[1];
	const texts = actor => [actor instanceof St.Label ? actor.text : null, ...actor.get_children().flatMap(texts)].filter(Boolean);

	console.log(`TEST vitals on ${global.screen_width}x${global.screen_height}, monitor ${Main.layoutManager.primaryMonitor.width}`);
	check(!capsule(), 'vitals: on without being asked');
	settings.set_boolean('show-vitals', true);
	await sleep(1500);
	const first = vitals();
	const stages = first._stages;
	const stage = () => stages.get_children().indexOf(stages.shown);
	check(capsule().get_parent().get_parent() === panel._rightBox, 'vitals: not on the right');
	await sleep(2500);
	console.log(`TEST vitals say ${texts(stages.shown)}`);
	check(stage() === 0 && texts(stages.shown).length === 2 && texts(stages.shown).every(text => /^\d+%$/.test(text)), `vitals: stage ${stage()} says ${texts(stages.shown)}`);
	await shoot('vitals-full');

	// Reads only what is pinned.
	const paths = [];
	const { _sensors: sensors } = first;
	const { _text } = sensors;
	sensors._text = path => (paths.push(path), _text.call(sensors, path));
	await sleep(3500);
	check(paths.length && new Set(paths).size === 2 && ['/proc/stat', '/proc/meminfo'].every(path => paths.includes(path)), `vitals: reads ${paths}`);

	// Numbers of any length take the same room.
	const usage = first._rows.get('processor/usage');
	const widths = [5, 42, 100].map(value => {
		first._rows.set('processor/usage', { ...usage, value });
		first._update();
		return stages.shown.get_preferred_width(-1)[1];
	});
	check(new Set(widths).size === 1, `vitals: widths ${widths}`);
	check(stages.shown.get_first_child().has_style_class_name('hot'), 'vitals: 100% is not hot');

	// More and more icons of others on the right: vitals give way, the battery never does.
	settings.set_strv('vitals-pinned', ['processor/usage', 'memory/usage', 'network/download', 'system/load-1', 'storage/free']);
	await sleep(1500);
	check(vitals() === first, 'vitals: pinning started everything anew');
	const { quickSettings } = panel.statusArea;
	const icons = quickSettings.width;
	const battery = quickSettings._system;
	battery._indicator.show();
	const label = battery._percentageLabel;
	label.text = '88 %';
	label.show();
	battery.show();
	await sleep(300);
	const whole = quickSettings.width;
	const crowd = new PanelMenu.Button(0, 'crowd', true);
	const others = new St.Widget({ width: 0, height: 10, style: 'background-color: gray;' });
	const seen = [stage()];
	const end = () => quickSettings.get_transformed_position()[0] + quickSettings.get_transformed_size()[0];
	crowd.add_child(others);
	panel.addToStatusArea('crowd', crowd, 1, 'right');
	console.log(`TEST icons ${icons}, with battery ${whole}, right box ${panel._rightBox.width}, center ${panel._centerBox.width}, vitals ${stages.get_children().map(child => child.get_preferred_width(-1)[1])}`);

	while (stages.shown && others.width < panel.width) {
		others.width += 6;
		await sleep(50);
		check(quickSettings.width === whole && end() <= panel.width + 0.5, `vitals: ${others.width} of others leave ${quickSettings.width} of ${whole}, ending at ${end()} of ${panel.width}`);

		if (stage() !== seen.at(-1)) {
			seen.push(stage());
			console.log(`TEST ${others.width} of others: stage ${stage()}, ${stages.width} wide`);
			await sleep(200);
			await shoot(`vitals-stage-${stage()}`);
		}
	}

	check(seen.join() === '0,1,2,-1', `vitals: stages ${seen}`);
	// Nothing flickers while the numbers change.
	others.width -= 60;
	await sleep(300);
	const kept = stage();
	const steady = await watch(() => stage(), 3500);
	check(kept > 0 && steady.every(now => now === kept), `vitals: stage went ${[...new Set(steady)]}`);
	crowd.destroy();
	await sleep(400);
	check(stage() === 0, `vitals: stays at stage ${stage()}`);
	settings.reset('vitals-pinned');
	await sleep(400);

	// The card, a page, and pinning from it.
	const pointer = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
	const click = async actor => {
		const [x, y] = actor.get_transformed_position();
		const [width, height] = actor.get_transformed_size();

		pointer.notify_absolute_motion(GLib.get_monotonic_time(), x + width / 2, y + height / 2);
		await sleep(150);

		for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED]) {
			pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
			await sleep(60);
		}

		await sleep(250);
	};
	const { menu } = capsule();
	const tile = name => find(menu.box, actor => actor.has_style_class_name?.('glass-tile') && actor.has_style_class_name(name));

	await click(capsule());
	await sleep(1500);
	check(menu.isOpen, 'vitals: the card did not open');
	checkPane(menu.box, 'vitals card');
	const tiles = ['processor', 'memory', 'network', 'storage', 'system'].filter(name => !tile(name));
	check(!tiles.length, `vitals: no tile for ${tiles}`);
	const there = [...first._rows.values()].reduce((all, { category, id }) => ({ ...all, [category]: [...all[category] ?? [], id] }), {});
	console.log(`TEST vitals found ${JSON.stringify(there)}`);
	check(!there.fan === !tile('fan'), 'vitals: a tile without anything');
	const color = actor => actor.get_theme_node().get_foreground_color().to_string();
	const mark = name => color(find(tile(name), actor => actor instanceof St.Icon));
	const chart = () => color(find(tile('processor'), actor => actor.has_style_class_name?.('glass-chart')));
	const marks = ['processor', 'memory', 'network'].map(mark);
	check(new Set(marks).size === 3, `vitals: tiles are colored ${marks}`);
	check(first._pages.has_style_class_name('light') === (GLib.getenv('VARIANT') === 'Light'), 'vitals: the colors are for the other style');
	// Full or hot wins over the color of the category.
	const calm = chart();
	first._rows.set('processor/usage', { ...usage, value: 100 });
	first._update();
	const full = chart();
	check(full !== calm && mark('processor') === marks[0], `vitals: a full processor is ${full}, was ${calm}`);
	await sleep(150);
	await shoot('vitals-hot');
	await sleep(3200);
	await shoot('vitals-card');

	for (const name of ['battery', 'graphics', 'temperature', 'storage', 'system'].filter(tile)) {
		await click(tile(name));
		await sleep(1200);
		await shoot(`vitals-${name}`);
		await click(find(menu.box, actor => actor.accessible_name === 'Back'));
		await sleep(400);
	}

	await click(tile('network'));
	await sleep(1200);
	const rows = () => find(menu.box, actor => actor.has_style_class_name?.('glass-vitals-list')).child.get_children().filter(row => row instanceof St.Button);
	const download = rows().find(row => row.accessible_name.startsWith('Download'));
	check(download, `vitals: rows ${rows().map(row => row.accessible_name)}`);
	await click(download);
	await sleep(600);
	check(menu.isOpen && vitals() === first && download.mapped && download.checked, 'vitals: pinning closed the card');
	check(settings.get_strv('vitals-pinned').at(-1) === 'network/download' && texts(stages.get_first_child()).length === 3, `vitals: pinned ${settings.get_strv('vitals-pinned')}`);
	await shoot('vitals-network');
	await click(download);
	check(settings.get_strv('vitals-pinned').length === 2 && !download.checked, 'vitals: did not unpin');
	check(!paths.some(path => path.startsWith('http')) && !rows().some(row => row.accessible_name.startsWith('Public')), 'vitals: public address without being asked');
	menu.close();
	await sleep(900);

	// What one reading costs, with the pins alone and with every page.
	const cost = async wanted => {
		const reads = 60;
		let longest = 0;
		let last = GLib.get_monotonic_time();
		const beat = GLib.timeout_add(GLib.PRIORITY_HIGH, 1, () => {
			longest = Math.max(longest, GLib.get_monotonic_time() - last);
			last = GLib.get_monotonic_time();
			return GLib.SOURCE_CONTINUE;
		});
		const [time, work] = [GLib.get_monotonic_time(), busy()];

		for (let i = 0; i < reads; i++) {
			await sensors.read(wanted);
		}

		GLib.source_remove(beat);
		return `${((busy() - work) / reads).toFixed(2)} ms of the main thread, ${((GLib.get_monotonic_time() - time) / 1000 / reads).toFixed(1)} ms in all, longest pause ${(longest / 1000).toFixed(1)} ms`;
	};
	delete sensors._text;
	console.log(`TEST cost pinned: ${await cost(first._wanted([]))}`);
	console.log(`TEST cost tiles: ${await cost(first._wanted(Object.keys(sensors._readers)))}`);
	console.log(`TEST cost everything: ${await cost(new Map(Object.keys(sensors._readers).map(name => [name, null])))}`);
	const drawn = busy();
	for (let i = 0; i < 100; i++) {
		first._update();
	}
	console.log(`TEST cost of writing it down: ${((busy() - drawn) / 100).toFixed(2)} ms`);

	// Nothing runs while nobody can see it, and nothing at all while locked.
	check(first._timer, 'vitals: no timer');
	panel.hide();
	await sleep(200);
	check(!first._timer && !first._second, 'vitals: reads while hidden');
	panel.show();
	await sleep(300);
	check(first._timer, 'vitals: did not start again');
	Main.sessionMode.pushMode('unlock-dialog');
	await sleep(600);
	check(!capsule() && !vitals() && !first._timer && sensors.gone, 'vitals: on the lock screen');
	Main.sessionMode.popMode('unlock-dialog');
	await sleep(900);
	check(capsule()?.mapped, 'vitals: did not come back');

	// Other settings do start it anew, also with its card open.
	capsule().menu.open();
	await sleep(400);
	settings.set_string('vitals-temperature', 'fahrenheit');
	await sleep(900);
	check(vitals() && vitals() !== first && vitals()._units.fahrenheit, 'vitals: a setting did nothing');
	settings.set_strv('vitals-pinned', ['nonsense', 'fan/gone/fan1', '']);
	await sleep(600);
	check(capsule().mapped && vitals()._stages.shown, 'vitals: pins of another computer leave nothing');
	await shoot('vitals-nothing');
	const last = vitals();
	Main.extensionManager.disableExtension(GLASS);
	await sleep(400);
	check(!capsule() && !last._timer && !last._second, 'disabled: vitals left behind');
}

async function checkAmbient() {
	const extension = Main.extensionManager.lookup(GLASS).stateObj;
	const settings = extension._settings;
	const monitors = Main.layoutManager.monitors;
	const { perf } = await import(`file://${GLib.get_home_dir()}/.local/share/gnome-shell/extensions/${GLASS}/perf.js`);
	const a11y = new Gio.Settings({ schema_id: 'org.gnome.desktop.a11y.interface' });
	const backgrounds = () => {
		const found = [];

		const walk = actor => {
			if (!actor?.get_children) {
				return;
			}

			if (actor._backgroundGroup && actor._bgManager && actor._stateAdjustment) {
				found.push(actor);
			}

			actor.get_children().forEach(child => walk(child));
		};

		walk(Main.layoutManager.overviewGroup);
		return found;
	};
	const ambientChildren = group =>
		group.get_children().filter(child => child.constructor.name.includes('AmbientSurface'));

	check(!settings.get_boolean('ambient-wallpaper'), 'ambient: on by default');
	check(!extension._ambient, 'ambient: there before it is on');
	const overlay = new Clutter.Actor();
	Main.layoutManager._backgroundGroup.add_child(overlay);
	settings.set_boolean('ambient-wallpaper', true);
	await sleep(900);

	const controller = extension._ambient;
	check(controller, 'ambient: did not start');
	for (const [target, pane] of [...extension._panes]) {
		if (pane?.mapped && !pane.ambientQuiet && target.constructor.name === 'NotificationMessage') {
			target.close();
		}
	}
	await sleep(500);
	check(controller._timer, 'ambient: not moving');
	check(controller._intervalMs === 100, `ambient: interval is ${controller._intervalMs}`);
	const desktop = [...controller._surfaces].filter(surface => !surface.snapshot
		&& surface.get_parent() === controller._backgroundGroup);
	check(desktop.length === monitors.length, `ambient: ${desktop.length} surfaces for ${monitors.length} monitors`);

	const bgChildren = controller._backgroundGroup.get_children();
	const overlayIndex = bgChildren.indexOf(overlay);

	for (const monitor of monitors) {
		const surface = desktop.find(candidate => candidate.monitorIndex === monitor.index);
		check(surface && surface.get_parent() === controller._backgroundGroup, `ambient: no surface for monitor ${monitor.index}`);
		check(surface.width === monitor.width && surface.height === monitor.height,
			`ambient: monitor ${monitor.index} surface is ${surface.width}x${surface.height}, not ${monitor.width}x${monitor.height}`);
		const [x, y] = surface.get_transformed_position();
		check(Math.abs(x - monitor.x) < 1 && Math.abs(y - monitor.y) < 1,
			`ambient: monitor ${monitor.index} surface at ${x},${y}, not ${monitor.x},${monitor.y}`);
		const native = bgChildren.findIndex(child => child instanceof Meta.BackgroundActor);
		const index = bgChildren.indexOf(surface);
		check(native >= 0 && index > native, `ambient: monitor ${monitor.index} surface at ${index} is not above background ${native}`);
		check(overlayIndex > index, `ambient: monitor ${monitor.index} surface at ${index} covered overlay at ${overlayIndex}`);
		check(surface.visible && surface.opacity === 255, `ambient: monitor ${monitor.index} surface is hidden`);
	}
	overlay.destroy();
	check(desktop.every(surface => surface._uniforms.ambient_dark === (GLib.getenv('VARIANT') === 'Dark' ? 1 : 0)),
		'ambient: palette is for the other style');
	check(controller._quality === 1 && desktop.every(surface => surface._uniforms.ambient_quality === 1),
		'ambient: low quality on line power');

	const first = controller._time;
	const firstUniform = desktop[0]._uniforms.ambient_time;
	await sleep(700);
	check(controller._time > first + 0.1, `ambient: time only moved ${(controller._time - first).toFixed(3)} in 0.7 s`);
	check(desktop[0]._uniforms.ambient_time > firstUniform, 'ambient: time uniform did not follow');
	await shoot('ambient-desktop');
	console.log(`GPU ambient on: idle ${await measure(async () => sleep(2000))}%`);

	// Motion is live, with no rebuild and no reset of the frame.
	const beforeMotion = controller._time;
	settings.set_int('ambient-motion', 0);
	await sleep(300);
	check(extension._ambient === controller && desktop.every(surface => surface.get_parent()),
		'ambient: changing motion rebuilt the wallpaper');
	check(!controller._timer && controller._intervalMs === 0, `ambient: moving at motion 0 (${controller._intervalMs})`);
	const still = controller._time;
	await sleep(500);
	check(controller._time === still, `ambient: time moved ${controller._time - still} at motion 0`);
	settings.set_int('ambient-motion', 100);
	await sleep(500);
	check(controller._timer && controller._intervalMs === 100, 'ambient: did not restart when motion returned');
	check(controller._time > still + 0.25, `ambient: speed 100 moved only ${(controller._time - still).toFixed(3)} in 0.5 s`);
	settings.set_int('ambient-motion', 50);
	await sleep(200);

	// The overview freezes the picture, and its workspace cards show that same frame instead of empty grey.
	Main.overview.show();
	await sleep(1400);
	check(Main.overview.visible, 'ambient: overview did not open');
	check(controller._frozen && !controller._timer && controller._active.size === 0, 'ambient: still moving in the overview');
	const frozen = controller._time;
	const cards = backgrounds();
	check(cards.length > 0, 'ambient: no workspace backgrounds in the overview');
	const snapshots = [...controller._surfaces].filter(surface => surface.snapshot);
	check(snapshots.length === cards.length, `ambient: ${snapshots.length} snapshots for ${cards.length} workspace cards`);

	for (const surface of controller._surfaces) {
		check(surface._frame.time === frozen, `ambient: a ${surface.snapshot ? 'snapshot' : 'live'} surface is at ${surface._frame.time}, not ${frozen}`);
	}

	for (const card of cards) {
		const children = ambientChildren(card._backgroundGroup);
		check(children.length === 1, `ambient: workspace card has ${children.length} surfaces`);
		const [surface] = children;
		check(surface.snapshot, 'ambient: workspace card is not a snapshot');
		const [x, y] = surface.get_transformed_position();
		check(surface.mapped && x === 0 || x >= 0, `ambient: workspace card surface is at ${x},${y}`);
		const bgActor = card._bgManager?.backgroundActor;
		const monitor = monitors.find(({ index }) => index === surface.monitorIndex) ?? monitors[0];
		if (bgActor) {
			check(Math.abs(surface.width - bgActor.width) <= 2 && Math.abs(surface.height - bgActor.height) <= 2,
				`ambient: workspace card surface is ${surface.width}x${surface.height}, background actor is ${bgActor.width}x${bgActor.height}`);
		}
		if (monitor) {
			check(surface.width < monitor.width,
				`ambient: workspace card surface width ${surface.width} was not shrunk below monitor width ${monitor.width}`);
		}
		const content = bgActor?.content;
		if (content && 'rounded_clip_radius' in content && content.rounded_clip_radius > 0) {
			check(surface._uniforms.ambient_radius > 0,
				`ambient: workspace card radius uniform is ${surface._uniforms.ambient_radius}, expected > 0`);
		}
	}

	await sleep(500);
	check(controller._time === frozen, 'ambient: time moved in the overview');
	await shoot('ambient-overview');
	await sleep(300);

	// App Grid shrinks the workspace card into a thumbnail strip without squishing its aspect ratio.
	Main.overview.dash.showAppsButton.checked = true;
	await sleep(1200);
	for (const card of backgrounds()) {
		const [surface] = ambientChildren(card._backgroundGroup);
		const monitor = monitors.find(({ index }) => index === surface?.monitorIndex) ?? monitors[0];
		if (!surface || !monitor) {
			continue;
		}
		const [tw, th] = surface.get_transformed_size();
		check(tw < monitor.width * 0.6,
			`ambient: app grid workspace card width ${tw} is too wide for monitor ${monitor.width}`);
		const surfaceAspect = tw / Math.max(th, 1);
		const monitorAspect = monitor.width / Math.max(monitor.height, 1);
		check(Math.abs(surfaceAspect - monitorAspect) < 0.2,
			`ambient: app grid workspace card aspect ${surfaceAspect.toFixed(2)} does not match monitor ${monitorAspect.toFixed(2)}`);
	}
	await shoot('ambient-app-grid');
	Main.overview.dash.showAppsButton.checked = false;
	await sleep(600);

	Main.overview.hide();
	await sleep(1100);
	check(!controller._frozen && controller._timer, 'ambient: did not resume after the overview');
	check(controller._time > frozen, 'ambient: time did not continue after the overview');
	check(![...controller._surfaces].some(surface => surface.snapshot), 'ambient: overview snapshots left behind');

	// Glass stops it while open; closing starts it again.
	const { quickSettings, dateMenu } = Main.panel.statusArea;

	quickSettings.menu.open();
	await sleep(700);
	check(quickSettings.menu.isOpen, 'ambient: quick settings did not open');
	check(!controller._timer && controller._active.size === 0, 'ambient: moving under an open glass menu');
	const underGlass = controller._time;
	await sleep(400);
	check(controller._time === underGlass, 'ambient: time moved under an open glass menu');
	await shoot('ambient-glass');
	quickSettings.menu.close();
	await sleep(800);
	check(controller._timer && controller._active.size === monitors.length, 'ambient: did not resume after the menu closed');

	// A focused, maximized window covers its monitor and stops its frame; another monitor can keep going.
	const before = new Set(global.get_window_actors());
	GLib.spawn_command_line_async(`env WAYLAND_DISPLAY=glass-test GDK_BACKEND=wayland python3 ${GLib.getenv('GLASS_TEST_ROOT')}/tests/gtk3-app.py`);
	let app = null;

	for (let i = 0; i < 150 && !app; i++) {
		await sleep(100);
		app = global.get_window_actors().find(actor => !before.has(actor) && actor.meta_window?.title === 'GTK 3');
	}

	check(app, 'ambient: test window did not open');
	app.meta_window.maximize(Meta.MaximizeFlags.HORIZONTAL | Meta.MaximizeFlags.VERTICAL);
	app.meta_window.activate(global.get_current_time());
	await sleep(800);
	const coveredIndex = app.meta_window.get_monitor();
	check(!controller._active.has(coveredIndex), `ambient: moving under maximized window on monitor ${coveredIndex}`);
	const coveredSurface = desktop.find(surface => surface.monitorIndex === coveredIndex);
	const coveredUniform = coveredSurface._uniforms.ambient_time;
	await sleep(500);
	check(coveredSurface._uniforms.ambient_time === coveredUniform, 'ambient: covered monitor frame changed');
	if (monitors.length === 1) {
		check(!controller._timer && controller._intervalMs === 0, 'ambient: timer still running behind maximized window');
	} else {
		check(controller._active.size === monitors.length - 1, `ambient: active monitors ${[...controller._active]}`);
	}
	await shoot('ambient-maximized');
	app.meta_window.unmaximize(Meta.MaximizeFlags.HORIZONTAL | Meta.MaximizeFlags.VERTICAL);
	await sleep(800);
	check(controller._active.has(coveredIndex), 'ambient: monitor did not resume after unmaximize');
	await sleep(400);
	check(coveredSurface._uniforms.ambient_time > coveredUniform, 'ambient: covered monitor frame stayed frozen');
	app.meta_window.delete(global.get_current_time());
	await sleep(300);
	if (global.get_window_actors().includes(app)) {
		app.meta_window.kill();
		await sleep(300);
	}

	// Battery: fewer frames and the low-quality shader.
	const power = extension._power;
	extension._power = { get_cached_property: () => ({ unpack: () => true }) };
	extension._syncPower();
	await sleep(300);
	check(controller._onBattery && controller._quality === 0, 'ambient: battery did not lower quality');
	check(controller._intervalMs === 200 && controller._timer, `ambient: battery interval is ${controller._intervalMs}`);
	check(desktop.every(surface => surface._uniforms.ambient_quality === 0), 'ambient: battery shader still high');
	await shoot('ambient-battery');
	console.log(`GPU ambient battery: idle ${await measure(async () => sleep(2000))}%`);
	extension._power = { get_cached_property: () => ({ unpack: () => false }) };
	extension._syncPower();
	extension._power = power;
	await sleep(300);
	check(!controller._onBattery && controller._quality === 1 && controller._intervalMs === 100 && controller._timer,
		'ambient: line power did not restore quality and speed');

	// The governor slows it when pressured and stops it when heavy.
	perf.reset();
	await sleep(200);
	check(perf.state === 'full' && controller._intervalMs === 100, `ambient: governor starts ${perf.state} at ${controller._intervalMs}`);
	for (let i = 0; i < 10 && perf.state !== 'pressured'; i++) {
		perf.sample(0.06);
	}
	await sleep(250);
	check(perf.state === 'pressured', `ambient: governor never got pressured (${perf.state})`);
	check(controller._intervalMs === 125 && controller._timer, `ambient: pressured interval is ${controller._intervalMs}`);
	for (let i = 0; i < 25 && perf.state !== 'heavy'; i++) {
		perf.sample(0.09);
	}
	await sleep(300);
	check(perf.state === 'heavy', `ambient: governor never got heavy (${perf.state})`);
	check(controller._intervalMs === 0 && !controller._timer && controller._active.size === 0,
		`ambient: heavy still runs ${controller._timer} at ${controller._intervalMs}`);
	perf.reset();
	await sleep(300);
	check(perf.state === 'full' && controller._timer && controller._intervalMs === 100, 'ambient: did not come back after heavy');

	// Reduced motion and disabled animations also stop it.
	const interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
	const animations = interfaceSettings.get_boolean('enable-animations');
	interfaceSettings.set_boolean('enable-animations', false);
	await sleep(300);
	check(!controller._timer, 'ambient: moving with animations off');
	interfaceSettings.set_boolean('enable-animations', animations);
	await sleep(300);
	check(controller._timer, 'ambient: did not resume after animations on');

	// Turning it off destroys everything, including the overview hook.
	settings.set_boolean('ambient-wallpaper', false);
	await sleep(500);
	check(!extension._ambient, 'ambient: still there when switched off');
	check(controller._destroyed && !controller._timer && controller._surfaces.size === 0, 'ambient: timer or surfaces left behind');
	check(ambientChildren(controller._backgroundGroup).length === 0, 'ambient: desktop surface left behind');
	Main.overview.show();
	await sleep(900);
	check(backgrounds().every(card => ambientChildren(card._backgroundGroup).length === 0),
		'ambient: workspace card surface left behind after switch off');
	await shoot('ambient-off-overview');
	Main.overview.hide();
	await sleep(900);
	console.log(`GPU ambient off: idle ${await measure(async () => sleep(2000))}%`);

	// High Contrast stays solid; turning it off brings the wallpaper back when it is on.
	settings.set_boolean('ambient-wallpaper', true);
	await sleep(600);
	check(extension._ambient?._timer, 'ambient: did not come back when switched on');
	a11y.set_boolean('high-contrast', true);
	await sleep(500);
	check(St.Settings.get().high_contrast && !extension._ambient, 'ambient: runs in High Contrast');
	check(ambientChildren(controller._backgroundGroup).length === 0, 'ambient: left a surface in High Contrast');
	a11y.set_boolean('high-contrast', false);
	await sleep(700);
	check(extension._ambient?._timer, 'ambient: did not return after High Contrast');
	const second = extension._ambient;

	// Disabling the extension removes the wallpaper and its timer.
	Main.extensionManager.disableExtension(GLASS);
	await sleep(500);
	check(second._destroyed && !second._timer && second._surfaces.size === 0, 'ambient: disable left the wallpaper running');
	check(ambientChildren(controller._backgroundGroup).length === 0, 'ambient: disable left a surface on the desktop');
	console.log('TEST ambient done');
}

async function checkOsd() {
	const osd = Main.osdWindowManager._osdWindows[0];
	const icon = Gio.ThemedIcon.new('audio-volume-high-symbolic');
	const bounds = actor => {
		const [x, y] = actor.get_transformed_position();
		const [width, height] = actor.get_transformed_size();

		return { left: x, top: y, right: x + width, bottom: y + height, width, height };
	};
	const overflow = () => {
		const [inner, pill] = [bounds(osd._icon), bounds(osd._hbox)];

		return Math.max(pill.left - inner.left, pill.top - inner.top,
			inner.right - pill.right, inner.bottom - pill.bottom);
	};

	Main.osdWindowManager.showAll(icon, null, 0.1, 1);
	await sleep(900);

	let worst = 0;
	let paneMismatch = 0;
	let clearance = Infinity;
	let maxIcon = { scale: 0, width: 0, height: 0, pill: 0 };

	// As holding down a volume key does.
	for (let i = 0; i < 200; i++) {
		Main.osdWindowManager.showAll(icon, null, 0.1 + 0.004 * i, 1);
		await sleep(10);
		worst = Math.max(worst, overflow());

		const [iconSize, pill] = [bounds(osd._icon), bounds(osd._hbox)];

		clearance = Math.min(clearance, iconSize.top - pill.top, pill.bottom - iconSize.bottom,
			iconSize.left - pill.left, pill.right - iconSize.right);

		if (osd._icon.scale_x > maxIcon.scale) {
			maxIcon = {
				scale: osd._icon.scale_x, width: iconSize.width, height: iconSize.height, pill: pill.height,
				box: [osd._icon.width, osd._icon.height], hbox: [osd._hbox.width, osd._hbox.height],
				pillScale: osd._hbox.scale_y,
			};
		}

		const pane = Main.extensionManager.lookup(GLASS).stateObj._panes.get(osd._hbox);
		const [hbox, glass] = [bounds(osd._hbox), bounds(pane)];

		paneMismatch = Math.max(paneMismatch, Math.abs(hbox.left - glass.left), Math.abs(hbox.top - glass.top),
			Math.abs(hbox.width - glass.width), Math.abs(hbox.height - glass.height));
	}

	console.log(`TEST osd overflow=${worst.toFixed(2)} clearance=${clearance.toFixed(2)} pane mismatch=${paneMismatch.toFixed(2)} icon=${JSON.stringify(maxIcon)}`);
	await shoot('osd-rapid');
	check(worst < 1, `osd: icon sticks out of its pill by ${worst.toFixed(1)} px`);
	check(clearance >= 3, `osd: icon is only ${clearance.toFixed(1)} px inside its pill`);
	check(paneMismatch < 1, `osd: pane is ${paneMismatch.toFixed(1)} px off its pill`);
}

async function checkIsland() {
	const ext = Main.extensionManager.lookup(GLASS).stateObj;
	const settings = ext._settings;
	const featureKeys = [
		'island-osd',
		'island-privacy',
		'island-live-activities',
		'island-notifications',
		'island-shelf',
	];

	settings.set_boolean('show-island', true);

	for (const key of featureKeys) {
		settings.set_boolean(key, true);
	}

	await sleep(600);

	const getIsland = () => ext._modules?._running?.find(([key]) => key === 'show-island')?.[1] ?? null;
	let island = getIsland();

	check(island, 'island: module did not start');
	check(Main.panel.statusArea.dateMenu?._glassIslandPill, 'island: _glassIslandPill not attached');

	const callIsland = (method, params = null) => new Promise((resolve, reject) => {
		Gio.DBus.session.call(
			'org.gnome.Shell',
			'/org/gnome/shell/extensions/GlassSurfaces/Island',
			'org.gnome.shell.extensions.GlassSurfaces.Island',
			method,
			params,
			null,
			Gio.DBusCallFlags.NO_AUTO_START,
			3000,
			null,
			(conn, res) => {
				try {
					resolve(conn.call_finish(res));
				} catch (err) {
					reject(err);
				}
			}
		);
	});

	// 1. Unified OSD
	const volIcon = Gio.ThemedIcon.new('audio-volume-high-symbolic');

	Main.osdWindowManager.showAll(volIcon, 'Volume', 0.72, 1.0);
	await sleep(450);
	check(!Main.osdWindowManager._osdWindows[0].visible, 'island osd: native OSD window stayed visible');
	check(island._queue.active?.category === 'osd', 'island osd: active alert is not osd');
	check(Math.abs(island._pill._osdFill.scale_x - 0.72) < 0.05,
		`island osd: expected scale_x ~0.72, got ${island._pill._osdFill.scale_x}`);
	await shoot('island-osd');

	for (let i = 0; i < 15; i++) {
		Main.osdWindowManager.showAll(volIcon, 'Volume', 0.1 + 0.05 * i, 1.0);
	}

	await sleep(150);
	check(island._queue.pending.length === 0,
		`island osd: burst queued ${island._queue.pending.length} items instead of updating in place`);
	await sleep(1700);
	check(!island._queue.active, 'island osd: did not dismiss back to idle');
	console.log('TEST island osd PASS');

	// 2. Privacy Indicators
	await callIsland('SetPrivacy', new GLib.Variant('(bbb)', [true, true, true]));
	await sleep(350);
	check(island._pill._dotCamera.visible && island._pill._dotMic.visible && island._pill._dotScreen.visible,
		'island privacy: not all three dots visible');
	await shoot('island-privacy-pill');

	await callIsland('SetExpanded', new GLib.Variant('(b)', [true]));
	await sleep(500);
	check(island._card.visible && island._card._privacyBox.visible,
		'island privacy: expanded privacy card not visible');
	await shoot('island-privacy-card');

	await callIsland('SetExpanded', new GLib.Variant('(b)', [false]));
	await sleep(450);
	await callIsland('SetPrivacy', new GLib.Variant('(bbb)', [false, false, false]));
	await sleep(200);
	console.log('TEST island privacy PASS');

	// 3. Live Activities (Pomodoro Timer)
	await callIsland('StartTimer', new GLib.Variant('(is)', [1500, 'Focus']));
	await sleep(450);
	check(island._queue.currentLive()?.key === 'live:timer', 'island timer: live:timer not registered');
	await shoot('island-timer-pill');

	await sleep(1150);
	check(island._pill._badgeText.text !== '25:00',
		`island timer: did not tick down (still ${island._pill._badgeText.text})`);

	await callIsland('SetExpanded', new GLib.Variant('(b)', [true]));
	await sleep(500);
	check(island._card.visible && island._card._ring.visible, 'island timer: expanded card ring not visible');
	await shoot('island-timer-card');

	await callIsland('StopTimer');
	await sleep(450);
	check(island._watchers.get('island-live-activities')._tickId === 0,
		'island timer: 1Hz tick timer still running after stop');
	console.log('TEST island timer PASS');

	// 4. Notification Morph-in (real MessageTray interception)
	// Clear any startup notification banner created before the feature was toggled on.
	if (Main.messageTray._notificationState !== MessageTray.State.HIDDEN) {
		Main.messageTray._hideNotification(false);
		await sleep(300);
	}

	const source = new MessageTray.Source({ title: 'Meniscus Chat', iconName: 'mail-unread-symbolic' });

	Main.messageTray.add(source);
	const notif = new MessageTray.Notification({
		source,
		title: 'Deploy Ready',
		body: 'All 5 Dynamic Island upgrades passed zero-leak checks.',
	});

	source.addNotification(notif);
	await sleep(450);
	check(island._queue.active?.category === 'notification',
		'island notif: incoming MessageTray notification was not intercepted');
	check(Main.messageTray._bannerBin.get_n_children() === 0,
		'island notif: duplicate native banner appeared in _bannerBin');
	await shoot('island-notif-pill');

	await callIsland('SetExpanded', new GLib.Variant('(b)', [true]));
	await sleep(500);
	check(island._card.visible && island._card._bodyLabel.visible,
		'island notif: expanded card body not visible');
	await shoot('island-notif-card');

	await callIsland('Dismiss');
	await sleep(450);
	console.log('TEST island notif PASS');

	// 5. Drop Shelf
	await callIsland('ShelfAdd', new GLib.Variant('(s)', ['file:///home/user/Downloads/meniscus-report.pdf']));
	await callIsland('ShelfAdd', new GLib.Variant('(s)', ['https://github.com/SamVivan1/meniscus']));
	await sleep(500);
	check(island._card.visible && island._card._shelfBox.visible,
		'island shelf: expanded shelf card not visible');
	await shoot('island-shelf-card');

	await callIsland('SetExpanded', new GLib.Variant('(b)', [false]));
	await sleep(450);
	check(island._pill._shelfBadge.visible && island._pill._shelfCountLabel.text === '2',
		`island shelf: badge expected 2, got visible=${island._pill._shelfBadge.visible} text=${island._pill._shelfCountLabel.text}`);
	await shoot('island-shelf-pill');

	await callIsland('ShelfClear');
	await sleep(300);
	check(!island._pill._shelfBadge.visible, 'island shelf: badge still visible after clear');

	// Regression: empty drag-hover cancel must never leave Drop Shelf card stuck open.
	const shelfCtrl = island._watchers.get('island-shelf');

	shelfCtrl._onDragHover?.(true);
	await sleep(350);
	check(island._card.isOpen && island._card.visible, 'island shelf: drag-hover did not open card');
	shelfCtrl._onDragHover?.(false);
	await sleep(450);
	check(!island._card.isOpen && !island._card.visible,
		'island shelf: empty drag-hover left Drop Shelf card stuck open');
	console.log('TEST island shelf PASS');

	// 6. Teardown & Zero-Leak Lifecycle Check
	for (const key of featureKeys) {
		settings.set_boolean(key, false);
	}

	await sleep(250);

	for (const key of featureKeys) {
		check(!island._watchers.has(key), `island teardown: watcher ${key} still active after toggle off`);
	}

	settings.set_boolean('show-island', false);
	await sleep(400);
	check(!Main.panel.statusArea.dateMenu._glassIslandPill, 'island teardown: _glassIslandPill leaked');
	check(Main.panel.statusArea.dateMenu._clockDisplay.opacity === 255,
		'island teardown: _clockDisplay opacity was not restored to 255');
	const leftoverCards = Main.layoutManager.uiGroup.get_children().filter(
		child => child.constructor?.name === 'GlassSurfacesUnifiedIsland'
	);

	check(leftoverCards.length === 0, `island teardown: ${leftoverCards.length} UnifiedIsland actor(s) leaked`);

	settings.set_boolean('show-island', true);

	for (const key of featureKeys) {
		settings.set_boolean(key, true);
	}

	await sleep(400);
	island = getIsland();
	check(island && Main.panel.statusArea.dateMenu?._glassIslandPill, 'island re-enable failed');
	console.log('TEST island done');
}

async function checkBatch1() {
	const ext = Main.extensionManager.lookup(GLASS).stateObj;
	const settings = ext._settings;
	const notifSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.notifications' });
	const originalBanners = notifSettings.get_boolean('show-banners');

	settings.set_boolean('show-mixer', true);
	settings.set_boolean('show-focus', true);
	settings.set_boolean('show-island', true);
	settings.set_boolean('island-live-activities', true);
	await sleep(700);

	const getMod = key => ext._modules?.get(key);
	const mixer = getMod('show-mixer');
	const focus = getMod('show-focus');
	const island = getMod('show-island');

	check(mixer, 'batch1: AppMixer did not start');
	check(focus, 'batch1: FocusMode did not start');
	check(island, 'batch1: Island did not start');

	const { quickSettings } = Main.panel.statusArea;
	const output = quickSettings._volumeOutput?._output;

	check(output, 'batch1: built-in Sound Output slider missing');
	check(!quickSettings.menu._grid.get_children().some(child => child.title === 'Audio Mixer'),
		'batch1: redundant standalone Audio Mixer tile still exists');

	// In headless mode without PipeWire, ensure the menu can open for visual layout verification.
	output.menuEnabled = true;

	quickSettings.menu.open();
	await sleep(450);
	const mainGridH = quickSettings.menu._grid.height;

	// 1. Unified Sound Output + Per-App Volume Mixer drill-down page
	output.menu.open(true);
	await sleep(550);
	check(output.menu.isOpen, 'batch1 mixer: Sound Output submenu did not open');
	check(mixer._mixerSection?.actor?.get_parent(), 'batch1 mixer: Applications section not mounted in Sound Output');
	check(Math.abs(quickSettings.menu._grid.height - output.menu.actor.height) <= 2,
		`batch1 mixer: grid height ${quickSettings.menu._grid.height} did not adapt to page height ${output.menu.actor.height}`);
	check(!output.menu.box.has_style_class_name('glass-qs-scrollable'),
		'batch1 mixer: unexpected scrollbar when Sound Output fits on one page');
	await shoot('batch1-mixer-page');
	output.menu.close(true);
	await sleep(450);
	check(!quickSettings.menu._grid.has_clip, 'batch1 mixer: grid clip not restored after closing submenu');
	console.log('TEST batch1 mixer PASS');

	// 2. Focus Mode drill-down page
	focus._toggle.menu.open(true);
	await sleep(550);
	check(focus._toggle.menu.isOpen, 'batch1 focus: submenu did not open');
	check(Math.abs(quickSettings.menu._grid.height - focus._toggle.menu.actor.height) <= 2,
		`batch1 focus: grid height ${quickSettings.menu._grid.height} did not adapt to page height ${focus._toggle.menu.actor.height}`);
	check(quickSettings.menu._grid.height <= 320,
		`batch1 focus: expected compact adaptive height (mainGridH ${mainGridH}), got ${quickSettings.menu._grid.height}`);
	await shoot('batch1-focus-page');
	focus._toggle.menu.close(true);
	await sleep(450);
	check(!quickSettings.menu._grid.has_clip, 'batch1 focus: grid clip not restored after closing submenu');

	quickSettings.menu.close();
	await sleep(350);

	// 3. Gaming profile: DND + quiet dock badges + force frugal GPU
	settings.set_string('focus-profile', 'gaming');
	await sleep(450);
	check(ext._frugal === true, 'batch1 focus: gaming did not enable frugal mode');
	check(ext._docks[0]._focusMuted === true, 'batch1 focus: gaming did not hide dock badges');
	check(notifSettings.get_boolean('show-banners') === false, 'batch1 focus: gaming did not enable DND');

	// 4. Deep Focus profile: restores frugal, keeps badges muted, starts Island timer
	settings.set_string('focus-profile', 'deep');
	await sleep(450);
	check(ext._frugal === false, 'batch1 focus: deep did not restore frugal mode');
	check(ext._docks[0]._focusMuted === true, 'batch1 focus: deep did not keep dock badges muted');
	check(island._queue.currentLive()?.key === 'live:timer',
		'batch1 focus: deep did not start Island Pomodoro timer');

	// 5. Off profile: restores everything cleanly
	settings.set_string('focus-profile', 'off');
	await sleep(450);
	check(ext._frugal === false, 'batch1 focus: off left frugal enabled');
	check(ext._docks[0]._focusMuted === false, 'batch1 focus: off left dock badges muted');
	check(notifSettings.get_boolean('show-banners') === originalBanners,
		'batch1 focus: off did not restore show-banners');
	check(island._watchers.get('island-live-activities')._tickId === 0,
		'batch1 focus: off left Island timer ticking');
	console.log('TEST batch1 focus PASS');

	// 6. Teardown check
	settings.set_boolean('show-mixer', false);
	settings.set_boolean('show-focus', false);
	await sleep(400);
	check(!ext._modules.get('show-mixer'), 'batch1 teardown: mixer still active');
	check(!ext._modules.get('show-focus'), 'batch1 teardown: focus still active');
	console.log('TEST batch1 done');
}

async function checkBatch2() {
	const ext = Main.extensionManager.lookup(GLASS).stateObj;
	const settings = ext._settings;

	// Create a temporary stack folder with 2 real PNG thumbnails + 2 docs.
	const tempDir = GLib.dir_make_tmp('meniscus-stack-XXXXXX');
	const root = GLib.getenv('GLASS_TEST_ROOT');
	const sampleImg = Gio.File.new_for_path(`${root}/src/extension/assets/bloom-dark.jpg`);

	for (const name of ['shot-1.jpg', 'shot-2.jpg']) {
		if (sampleImg.query_exists(null)) {
			sampleImg.copy(Gio.File.new_for_path(`${tempDir}/${name}`), Gio.FileCopyFlags.OVERWRITE, null, null);
		} else {
			GLib.file_set_contents(`${tempDir}/${name}`, '');
		}
	}

	GLib.file_set_contents(`${tempDir}/notes.txt`, 'hello');
	GLib.file_set_contents(`${tempDir}/report.pdf`, 'pdf');

	settings.set_strv('dock-folders', [tempDir]);
	settings.set_string('dock-stack-style', 'grid');
	settings.set_boolean('show-bartender', true);
	settings.set_boolean('panel-gestures', true);
	await sleep(700);

	// 1. Custom Folder Stack (Grid & Fan + thumbnail disposal on close)
	const dock = ext._docks[0];
	const stackItem = dock._places.find(place => place.uri === GLib.filename_to_uri(tempDir, null));

	check(stackItem, 'batch2 stack: custom folder stack not added to dock');
	await stackItem.activate();
	await sleep(500);
	check(stackItem._menu?.isOpen, 'batch2 stack: grid menu did not open');
	await shoot('batch2-stack-grid');

	stackItem._menu.close();
	await sleep(300);
	check(stackItem._menu.numMenuItems === 0,
		`batch2 stack: menu items not disposed on close (${stackItem._menu.numMenuItems})`);

	settings.set_string('dock-stack-style', 'fan');
	await sleep(400);
	const fanDock = ext._docks[0];
	const fanItem = fanDock._places.find(place => place.uri === GLib.filename_to_uri(tempDir, null));

	check(fanItem, 'batch2 stack: fan stack item missing');
	await fanItem.activate();
	await sleep(500);
	check(fanItem._menu?.isOpen, 'batch2 stack: fan menu did not open');
	await shoot('batch2-stack-fan');
	fanItem._menu.close();
	await sleep(300);
	console.log('TEST batch2 stack PASS');

	// 2. Bartender auto-collapse
	const makeMock = (role, iconName) => {
		const btn = new PanelMenu.Button(0.5, role, true);

		btn.add_child(new St.Icon({ style_class: 'system-status-icon', icon_name: iconName }));
		Main.panel.addToStatusArea(role, btn, 0, 'right');
		return btn;
	};
	const mock1 = makeMock('mock-ext-1', 'emblem-favorite-symbolic');
	const mock2 = makeMock('mock-ext-2', 'starred-symbolic');
	const mockHidden = makeMock('mock-ext-hidden', 'dialog-information-symbolic');

	mockHidden.visible = false;

	await sleep(400);
	const bartender = ext._modules.get('show-bartender');

	check(bartender && bartender._button.visible, 'batch2 bartender: button not visible with mock icons');
	check(bartender._countLabel.text === '2',
		`batch2 bartender: expected count 2 (ignoring hidden indicator), got ${bartender._countLabel.text}`);
	check(!mock1.container.visible && !mock2.container.visible,
		'batch2 bartender: mock third-party icons were not collapsed');
	await shoot('batch2-bartender-collapsed');

	bartender._setExpanded(true);
	await sleep(400);
	check(mock1.container.visible && mock2.container.visible,
		'batch2 bartender: mock icons did not expand');
	await shoot('batch2-bartender-expanded');

	settings.set_boolean('show-bartender', false);
	await sleep(400);
	check(mock1.container.visible && mock2.container.visible,
		'batch2 bartender: disabling did not restore hidden icons');
	mock1.destroy();
	mock2.destroy();
	mockHidden.destroy();
	console.log('TEST batch2 bartender PASS');

	// 2b. Spotlight launcher
	settings.set_boolean('show-spotlight', true);
	await sleep(500);
	const spotlight = ext._modules.get('show-spotlight');

	check(spotlight, 'spotlight: module did not start');
	check(Boolean(Main.panel.statusArea['glass-surfaces-spotlight']?.visible),
		'spotlight: top bar button not visible');

	settings.set_boolean('spotlight-panel-button', false);
	await sleep(250);
	check(!Main.panel.statusArea['glass-surfaces-spotlight'],
		'spotlight: top bar button did not hide when toggled off');
	settings.set_boolean('spotlight-panel-button', true);
	await sleep(250);
	check(Boolean(Main.panel.statusArea['glass-surfaces-spotlight']),
		'spotlight: top bar button did not reappear when toggled on');

	spotlight.open('= 25 * 4');
	await sleep(450);
	check(spotlight._open && spotlight._items[0]?.title === '100',
		`spotlight: math query failed (open=${spotlight._open}, top=${spotlight._items[0]?.title})`);
	await shoot('spotlight-calc');

	spotlight.open('#3b82f6');
	await sleep(350);
	check(spotlight._items[0]?.title === '#3B82F6',
		`spotlight: color query failed (top=${spotlight._items[0]?.title})`);
	spotlight._toggleActionDrawer();
	await sleep(250);
	check(spotlight._actionMenuOpen, 'spotlight: action drawer did not open');
	await shoot('spotlight-color-actions');

	spotlight.close(true);
	await sleep(200);
	check(!spotlight._open && Main.modalCount === 0,
		`spotlight: close left state dirty (open=${spotlight._open}, modal=${Main.modalCount})`);
	settings.set_boolean('show-spotlight', false);
	await sleep(300);
	check(!ext._modules.get('show-spotlight') && !Main.panel.statusArea['glass-surfaces-spotlight'],
		'spotlight: module or panel button leaked after disable');
	console.log('TEST spotlight PASS');

	// 3. Panel Scroll Gestures
	const gestures = ext._modules.get('panel-gestures');

	check(gestures, 'batch2 gestures: module did not start');
	const startWs = global.workspace_manager.get_active_workspace_index();

	if (global.workspace_manager.get_n_workspaces() > 1) {
		gestures._stepWorkspace(1, global.get_current_time());
		await sleep(300);
		check(global.workspace_manager.get_active_workspace_index() !== startWs || startWs === global.workspace_manager.get_n_workspaces() - 1,
			'batch2 gestures: workspace did not advance');
		gestures._lastWsMs = 0;
		gestures._stepWorkspace(-1, global.get_current_time());
		await sleep(250);
	}

	settings.set_boolean('panel-gestures', false);
	await sleep(300);
	check(!ext._modules.get('panel-gestures'), 'batch2 gestures: module still active after disable');
	console.log('TEST batch2 gestures PASS');

	// Cleanup temp folder
	settings.set_strv('dock-folders', []);
	try {
		const dir = Gio.File.new_for_path(tempDir);

		for (const name of ['shot-1.jpg', 'shot-2.jpg', 'notes.txt', 'report.pdf']) {
			dir.get_child(name).delete(null);
		}

		dir.delete(null);
	} catch {
		// Best-effort temp cleanup.
	}

	console.log('TEST batch2 done');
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

	if (GLib.getenv('GLASS_TEST_BAR')) {
		await checkBar();
		return;
	}

	if (GLib.getenv('GLASS_TEST_VITALS')) {
		await checkVitals();
		return;
	}

	if (GLib.getenv('GLASS_TEST_MEDIA')) {
		await checkMedia();
		return;
	}

	if (GLib.getenv('GLASS_TEST_TOGETHER')) {
		await checkTogether();
		return;
	}

	if (GLib.getenv('GLASS_TEST_OSD')) {
		await checkOsd();
		return;
	}

	if (GLib.getenv('GLASS_TEST_ISLAND')) {
		await checkIsland();
		return;
	}

	if (GLib.getenv('GLASS_TEST_BATCH1')) {
		await checkBatch1();
		return;
	}

	if (GLib.getenv('GLASS_TEST_BATCH2')) {
		await checkBatch2();
		return;
	}

	if (GLib.getenv('GLASS_TEST_AMBIENT')) {
		await checkAmbient();
		return;
	}

	if (GLib.getenv('GLASS_TEST_TRAY')) {
		await checkTray();
		return;
	}

	if (GLib.getenv('GLASS_TEST_BLUR')) {
		await checkBlur();
		return;
	}

	if (GLib.getenv('GLASS_TEST_SHOT_TILE')) {
		await checkShotAndTiling();
		return;
	}

	if (GLib.getenv('GLASS_TEST_POWER')) {
		await checkPowerSaver();
		return;
	}

	if (GLib.getenv('GLASS_TEST_MAC')) {
		await checkMac();
		return;
	}

	await checkDock();

	const settled = (actor, name) => check(actor.scale_x === 1 && actor.scale_y === 1, `${name}: still at ${actor.scale_x},${actor.scale_y}`);
	const { box: quickBox } = quickSettings.menu;
	const { on: menuToggle, slider: sliderItem } = addControls(quickSettings);

	const quickWidth = widthOf(quickBox);

	quickSettings.menu.open();
	const widths = await watch(quickWidth, 1100);
	check(Math.min(...widths) < quickBox.width * 0.6 && Math.max(...widths) > quickBox.width,
		`motion: menu went from ${Math.min(...widths)} to ${Math.max(...widths)} of ${quickBox.width}`);
	check(quickWidth() === quickBox.width && quickSettings.menu._boxPointer.opacity === 255
		&& quickSettings.menu._grid.opacity === 255 && !quickSettings.menu._grid.has_clip,
		'motion: menu did not rest');
	settled(quickBox, 'motion: menu');
	checkPane(quickBox, 'quick settings');
	await shoot('quick-settings');

	// Closing halfway and reopening continues from where it is.
	quickSettings.menu.close();
	await sleep(70);
	const halfway = quickWidth();
	quickSettings.menu.open();
	const back = await watch(quickWidth, 900);
	check(halfway < quickBox.width && Math.abs(back[0] - halfway) < quickBox.width * 0.35,
		`motion: menu jumped from ${halfway} to ${back[0]}`);
	check(quickSettings.menu.isOpen && quickSettings.menu._boxPointer.opacity === 255 && !quickSettings.menu._grid.has_clip,
		'motion: menu gone after turning around');
	quickSettings.menu.close();
	await sleep(500);
	quickSettings.menu.open();
	await sleep(70);
	await shoot('quick-settings-opening');
	await sleep(900);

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
	check(quickSettings.menu._boxPointer.opacity === 255 && quickWidth() === quickBox.width,
		'motion: moves without animations');
	quickSettings.menu.close();
	check(!quickSettings.menu._boxPointer.visible, 'motion: closes slowly without animations');
	interfaceSettings.reset('enable-animations');
	await sleep(200);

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

	// Notification popups can be moved to any corner or edge center.
	const traySettings = Main.extensionManager.lookup(GLASS).stateObj._settings;
	const checkBannerAt = async (position, shotName) => {
		traySettings.set_string('notification-position', position);
		await sleep(300);

		const bannerSource = MessageTray.getSystemSource();
		const note = new MessageTray.Notification({
			source: bannerSource, title: 'Glass test', body: `Position: ${position}`, urgency: MessageTray.Urgency.CRITICAL,
		});

		bannerSource.addNotification(note);
		await sleep(700);
		checkPane(Main.messageTray._banner, `notification ${position}`);

		const [bx, by] = Main.messageTray._banner.get_transformed_position();
		const [bw, bh] = Main.messageTray._banner.get_transformed_size();
		const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
		const [vertical, horizontal] = position.split('-');

		if (horizontal === 'left') {
			check(bx < area.x + 80, `${position}: banner x=${bx}, area.x=${area.x}`);
		} else if (horizontal === 'right') {
			check(bx + bw > area.x + area.width - 80, `${position}: banner right=${bx + bw}, area right=${area.x + area.width}`);
		} else {
			check(Math.abs(bx + bw / 2 - (area.x + area.width / 2)) < 20, `${position}: banner center=${bx + bw / 2}, area center=${area.x + area.width / 2}`);
		}

		if (vertical === 'top') {
			check(by < area.y + 80, `${position}: banner y=${by}, area.y=${area.y}`);
		} else {
			check(by + bh > area.y + area.height - 80, `${position}: banner bottom=${by + bh}, area bottom=${area.y + area.height}`);
		}

		if (shotName) {
			await shoot(shotName);
		}

		note.destroy();
		await sleep(600);
		check(Main.messageTray._bannerBin.translation_y === 0, `${position}: translation_y left at ${Main.messageTray._bannerBin.translation_y}`);
	};

	await checkBannerAt('top-right', 'notification-top-right');
	await checkBannerAt('bottom-right', 'notification-bottom-right');
	await checkBannerAt('top-left');
	await checkBannerAt('bottom-left');
	await checkBannerAt('bottom-center');
	traySettings.reset('notification-position');
	await sleep(300);
	check(Main.messageTray._bannerBin.x_align === Clutter.ActorAlign.CENTER
		&& Main.messageTray._bannerBin.y_align === Clutter.ActorAlign.START,
		'notification-position: reset did not restore top-center');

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
	await checkOsd();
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
	const [own, other] = scheme === 'prefer-dark' ? ['Meniscus-Dark', 'Meniscus-Light'] : ['Meniscus-Light', 'Meniscus-Dark'];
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
	for (const key of ['waterfall', 'window-pop', 'magic-lamp', 'folder-depth']) {
		settings.set_boolean(key, false);
	}

	settings.set_int('motion-strength', 0);
	quickSettings.menu.open();
	const stillGrow = await watch(
		() => Main.extensionManager.lookup(GLASS).stateObj._panes.get(quickBox)?._shape.glass_grow_x ?? 0, 600);
	check(Math.max(...stillGrow) <= 0.5, `settings: still swings by ${Math.max(...stillGrow)}`);
	check(quickSettings.menu._grid.get_children().every(item => item.translation_y === 0), 'settings: still a waterfall');
	check(Main.extensionManager.lookup(GLASS).stateObj._motions.length === 2, 'settings: motions left');
	quickSettings.menu.close();

	for (const key of ['waterfall', 'window-pop', 'magic-lamp', 'folder-depth', 'motion-strength']) {
		settings.reset(key);
	}

	await sleep(500);
	Main.extensionManager.openExtensionPrefs(GLASS, '', {});

	for (let i = 0; i < 100 && global.display.focus_window?.title !== 'Glass Surfaces'; i++) {
		await sleep(100);
	}

	await sleep(1000);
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
	check(quickWidth() !== quickBox.width, 'motion: nothing to interrupt');
	Main.extensionManager.disableExtension(GLASS);
	await sleep(150);
	settled(quickBox, 'disabled');
	check(quickSettings.menu._boxPointer.opacity === 255 && quickSettings.menu._grid.opacity === 255
		&& !quickSettings.menu._grid.has_clip, 'disabled: quick settings left hidden or clipped');
	check(!Object.hasOwn(quickSettings.menu._boxPointer, 'open')
		&& !Object.hasOwn(quickSettings.menu._boxPointer, 'glassMargin'), 'disabled: box pointer still hooked');
	check(!quickSettings.menu.box.get_children().some(child => child.constructor.name === 'GlassSurfacesPane'),
		'disabled: pane left behind');
	check(Main.messageTray._bannerBin.x_align === Clutter.ActorAlign.CENTER
		&& Main.messageTray._bannerBin.y_align === Clutter.ActorAlign.START
		&& Main.messageTray._bannerBin.translation_y === 0,
		'disabled: bannerBin not restored');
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

async function checkShotAndTiling() {
	const ext = Main.extensionManager.lookup(GLASS).stateObj;
	const settings = ext._settings;
	const root = GLib.getenv('GLASS_TEST_ROOT');
	const home = GLib.get_home_dir();
	const shotsDir = GLib.build_filenamev([home, 'Pictures', 'Screenshots']);
	const decoder = new TextDecoder('utf-8');

	const readRssKb = () => {
		try {
			const [ok, bytes] = GLib.file_get_contents('/proc/self/status');

			if (!ok) {
				return 0;
			}

			const m = decoder.decode(bytes).match(/^VmRSS:\s+(\d+)\s+kB/m);

			return m ? parseInt(m[1], 10) : 0;
		} catch {
			return 0;
		}
	};

	const readCpuTicks = () => {
		try {
			const [ok, bytes] = GLib.file_get_contents('/proc/self/stat');

			if (!ok) {
				return 0;
			}

			const text = decoder.decode(bytes);
			const afterComm = text.slice(text.lastIndexOf(')') + 2).split(' ');

			return (parseInt(afterComm[11], 10) || 0) + (parseInt(afterComm[12], 10) || 0);
		} catch {
			return 0;
		}
	};

	const waitWindow = async (pred, label, timeoutMs = 8000) => {
		const end = GLib.get_monotonic_time() + timeoutMs * 1000;

		while (GLib.get_monotonic_time() < end) {
			const hit = global.display.list_all_windows().find(pred);

			if (hit && hit.get_compositor_private()) {
				return hit;
			}

			await sleep(80);
		}

		throw new Error(`timeout waiting for window: ${label}`);
	};

	const spawnApp = async (cmd, label) => {
		const before = new Set(global.display.list_all_windows().map(w => w.get_id()));

		GLib.spawn_command_line_async(`env WAYLAND_DISPLAY=glass-test GDK_BACKEND=wayland ${cmd}`);
		const win = await waitWindow(
			w => !before.has(w.get_id()) && w.get_window_type() === Meta.WindowType.NORMAL,
			label
		);

		await sleep(600);
		return win;
	};

	// Prepare a real PNG screenshot on disk using GNOME Shell's own screenshot API.
	GLib.mkdir_with_parents(shotsDir, 0o755);
	const samplePath = GLib.build_filenamev([shotsDir, 'Screenshot From 2026-12-30 01-20-00.png']);
	const tempStream = Gio.File.new_for_path(samplePath).replace(null, false, Gio.FileCreateFlags.NONE, null);

	await new Shell.Screenshot().screenshot(false, tempStream);
	tempStream.close(null);

	// 1. Enable both modules.
	settings.set_boolean('show-screenshot', true);
	settings.set_boolean('show-tiling', true);
	settings.set_int('tiling-window-gap', 8);
	settings.set_int('tiling-screen-gap', 8);
	await sleep(700);

	const shotMod = ext._modules.get('show-screenshot');
	const tileMod = ext._modules.get('show-tiling');

	check(shotMod, 'screenshot: module did not start');
	check(tileMod, 'tiling: module did not start');

	// Verify Mutter edge-tiling override is active.
	const mutterSettings = new Gio.Settings({ schema_id: 'org.gnome.mutter' });

	check(!mutterSettings.get_boolean('edge-tiling'), 'tiling: org.gnome.mutter.edge-tiling was not overridden');

	// 2. Test Floating Screenshot HUD (GTK4 Wayland Drag-and-Drop window).
	shotMod.showHud(samplePath);
	const hudWin = await waitWindow(
		w => w.get_gtk_application_id?.() === 'io.samvivan.meniscus.ShotHud',
		'ShotHud'
	);

	await sleep(700);
	const workArea = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
	const hudFrame = hudWin.get_frame_rect();

	check(hudWin.is_above(), 'screenshot: HUD is not always-on-top');
	check(hudWin.is_on_all_workspaces(), 'screenshot: HUD is not sticky');
	check(hudFrame.x + hudFrame.width > workArea.x + workArea.width - 60,
		`screenshot: HUD not in bottom-right (x=${hudFrame.x}, w=${hudFrame.width}, workW=${workArea.width})`);
	check(hudFrame.y + hudFrame.height > workArea.y + workArea.height - 140,
		`screenshot: HUD not near bottom (y=${hudFrame.y}, h=${hudFrame.height}, workH=${workArea.height})`);
	await shoot('shot-hud');

	// Verify CopyFile populates GNOME Shell's persistent clipboard.
	shotMod.copyFile(samplePath);
	await sleep(250);
	const clipMimes = global.display.get_selection().get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD);

	check(clipMimes.includes('image/png'), `screenshot: clipboard missing image/png (got ${clipMimes.join(',')})`);

	// Dismiss HUD and verify process/window exits cleanly.
	shotMod.dismissHud();
	await sleep(500);
	check(!global.display.list_all_windows().some(w => w.get_gtk_application_id?.() === 'io.samvivan.meniscus.ShotHud'),
		'screenshot: HUD window remained after dismiss');

	// 3. Test Pin to Screen (native Liquid Glass always-on-top reference overlay).
	const pinnedOk = await shotMod.pinFile(samplePath);

	check(pinnedOk, 'screenshot: pinFile failed');
	await sleep(400);
	const pinState1 = shotMod.getState();

	check(pinState1.pinCount === 1, `screenshot: expected 1 pin, got ${pinState1.pinCount}`);
	const pinObj = shotMod._pins.items[0];

	check(pinObj._pane?.mapped, 'screenshot: pin GlassPane not mapped');
	await shoot('shot-pin');

	// Test REAL pointer interactions on the pinned screenshot (hover toolbar, click opacity/reset/close/delete, drag).
	const pointer = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
	const clickAt = async (x, y, button = Clutter.BUTTON_PRIMARY) => {
		pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
		await sleep(140);
		pointer.notify_button(GLib.get_monotonic_time(), button, Clutter.ButtonState.PRESSED);
		await sleep(60);
		pointer.notify_button(GLib.get_monotonic_time(), button, Clutter.ButtonState.RELEASED);
		await sleep(180);
	};
	const clickActor = async (actor, button = Clutter.BUTTON_PRIMARY) => {
		const [ax, ay] = actor.get_transformed_position();
		const [aw, ah] = actor.get_transformed_size();

		await clickAt(ax + aw / 2, ay + ah / 2, button);
	};

	// Hover over pin center to reveal toolbar naturally.
	const [pinX, pinY] = pinObj._root.get_transformed_position();
	const [pinW, pinH] = pinObj._root.get_transformed_size();

	pointer.notify_absolute_motion(GLib.get_monotonic_time(), pinX + pinW / 2, pinY + pinH / 2);
	await sleep(250);
	check(pinObj._toolbar.visible && pinObj._toolbar.opacity > 200, 'screenshot: hover did not reveal pin toolbar');

	// Real drag on pin body moves the pin smoothly.
	const dragStartX = pinObj._x;

	pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
	await sleep(50);
	pointer.notify_absolute_motion(GLib.get_monotonic_time(), pinX + pinW / 2 - 80, pinY + pinH / 2 + 20);
	await sleep(60);
	pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
	await sleep(150);
	check(pinObj._x < dragStartX - 40, `screenshot: dragging pin did not move it (${dragStartX} -> ${pinObj._x})`);

	// Hover + click Copy button: verifies tooltip AND toast feedback appear on real pointer interaction!
	await clickActor(pinObj._copyBtn);
	check(pinObj._tooltip.visible && pinObj._tooltip.text.includes('Copy'),
		`screenshot: tooltip not shown on hover (${pinObj._tooltip.visible}, "${pinObj._tooltip.text}")`);
	check(pinObj._toast.visible && pinObj._toast.text.includes('Copied'),
		`screenshot: toast feedback not shown on Copy (${pinObj._toast.visible}, "${pinObj._toast.text}")`);
	await shoot('shot-pin-hover');

	// Real left-click on Opacity & Reset toolbar buttons (regression check: drag handler must NOT swallow button clicks!).
	await clickActor(pinObj._opacityBtn);
	check(pinObj._opacity < 0.9, `screenshot: clicking opacity button had no effect (opacity=${pinObj._opacity})`);
	check(pinObj._toast.text.includes('Opacity'), `screenshot: opacity toast missing ("${pinObj._toast.text}")`);
	await clickActor(pinObj._resetBtn);
	check(pinObj._opacity === 1.0, `screenshot: clicking reset button had no effect (opacity=${pinObj._opacity})`);

	const beforeW = pinObj._width;

	pinObj.zoomBy(2);
	check(pinObj._width > beforeW, `screenshot: pin zoomBy(2) did not grow (${beforeW} -> ${pinObj._width})`);
	pinObj.resetGeometry();
	check(pinObj._width === beforeW && pinObj._opacity === 1.0, 'screenshot: pin resetGeometry failed');
	await sleep(150);

	// Real left-click on Close (×) button must immediately unpin and destroy the pin!
	await clickActor(pinObj._closeBtn);
	await sleep(250);
	check(shotMod.getState().pinCount === 0, `screenshot: clicking Close (x) button did not unpin (count=${shotMod.getState().pinCount})`);

	// Real middle-click on pin body must unpin!
	await shotMod.pinFile(samplePath);
	await sleep(300);
	const midPin = shotMod._pins.items[0];
	const [mx, my] = midPin._root.get_transformed_position();
	const [mw, mh] = midPin._root.get_transformed_size();

	await clickAt(mx + mw / 2, my + mh / 2, Clutter.BUTTON_MIDDLE);
	await sleep(250);
	check(shotMod.getState().pinCount === 0, 'screenshot: middle-click did not unpin');

	// Real left-click on Trash button on a pinned disposable copy must BOTH delete the file AND unpin!
	const disposable = GLib.build_filenamev([shotsDir, 'Screenshot From disposable.png']);
	const [, sampleBytes] = GLib.file_get_contents(samplePath);

	GLib.file_set_contents(disposable, sampleBytes);
	check(GLib.file_test(disposable, GLib.FileTest.IS_REGULAR), 'screenshot: disposable file not created');
	await shotMod.pinFile(disposable);
	await sleep(350);
	const dispPin = shotMod._pins.items[0];
	const [dx, dy] = dispPin._root.get_transformed_position();
	const [dw, dh] = dispPin._root.get_transformed_size();

	pointer.notify_absolute_motion(GLib.get_monotonic_time(), dx + dw / 2, dy + dh / 2);
	await sleep(250);
	await clickActor(dispPin._deleteBtn);
	await sleep(450);
	check(shotMod.getState().pinCount === 0, 'screenshot: clicking Trash on pin did not unpin');
	check(!GLib.file_test(disposable, GLib.FileTest.IS_REGULAR), 'screenshot: clicking Trash on pin did not delete file');

	// Max-pins eviction cap check.
	settings.set_int('screenshot-pin-max', 2);
	await shotMod.pinFile(samplePath);
	await shotMod.pinFile(samplePath);
	await shotMod.pinFile(samplePath);
	check(shotMod.getState().pinCount === 2, `screenshot: max-pins cap failed (${shotMod.getState().pinCount})`);

	shotMod.closeAllPins();
	settings.reset('screenshot-pin-max');
	await sleep(250);
	check(shotMod.getState().pinCount === 0, 'screenshot: pins left after closeAllPins');

	// 4. Test Built-in Liquid Glass Tiling Assistant with 2 real Wayland apps.
	const app1 = await spawnApp(`python3 ${root}/tests/gtk4-app.py`, 'gtk4-app');
	const app2 = await spawnApp(`python3 ${root}/tests/adw-app.py`, 'adw-app');
	const isPortrait = workArea.height > workArea.width;

	app1.activate(global.get_current_time());
	await sleep(300);

	if (isPortrait) {
		// Portrait monitor: Super+Up cycles top-50 -> top-65 -> maximize.
		tileMod._runKeyAction('cycle-up');
		await sleep(350);
		const t50 = app1.get_frame_rect();

		check(Math.abs(t50.y - (workArea.y + 8)) <= 4, `tiling portrait: top-50 y=${t50.y}`);
		check(Math.abs(t50.height - Math.round((workArea.height - 16) / 2 - 4)) <= 16,
			`tiling portrait: top-50 h=${t50.height}`);

		tileMod._runKeyAction('cycle-up');
		await sleep(350);
		const t65 = app1.get_frame_rect();

		check(t65.height > t50.height + 100, `tiling portrait: top-65 did not grow (${t50.height} -> ${t65.height})`);

		// Snap app1 to top-50 and verify Tiling Popup offers app2 for the bottom-50 half.
		tileMod.tileWindowToZone(app1, 'top-50', true);
		await sleep(450);
		check(tileMod._popup.open, 'tiling portrait: assistive Tiling Popup did not open');
		await shoot('tiling-popup');

		tileMod._popup._choose(0);
		await sleep(500);
		check(!tileMod._popup.open, 'tiling portrait: Tiling Popup stayed open after pick');
		const p1 = app1.get_frame_rect();
		const p2 = app2.get_frame_rect();

		check(p2.y >= p1.y + p1.height, `tiling portrait: app2 overlaps app1 (p1 bottom=${p1.y + p1.height}, p2 y=${p2.y})`);
		check(tileMod.getState().groupCount >= 2, 'tiling portrait: tile group not formed after popup pick');
		await shoot('tiling-portrait-split');
	} else {
		// Landscape monitor: Super+Left smart cycling 50% -> 65% -> 35%, then Super+Up -> top-left quarter.
		tileMod._runKeyAction('cycle-left');
		await sleep(350);
		const f50 = app1.get_frame_rect();

		check(Math.abs(f50.x - (workArea.x + 8)) <= 4, `tiling: left-50 x=${f50.x}`);
		check(Math.abs(f50.width - Math.round((workArea.width - 16) / 2 - 4)) <= 12, `tiling: left-50 w=${f50.width}`);

		tileMod._runKeyAction('cycle-left');
		await sleep(350);
		const f65 = app1.get_frame_rect();

		check(f65.width > f50.width + 100, `tiling: left-65 did not widen (${f50.width} -> ${f65.width})`);

		tileMod._runKeyAction('cycle-left');
		await sleep(350);
		const f35 = app1.get_frame_rect();

		check(f35.width < f50.width - 100, `tiling: left-35 did not narrow (${f50.width} -> ${f35.width})`);

		tileMod._runKeyAction('cycle-up');
		await sleep(350);
		const fQ1 = app1.get_frame_rect();

		check(fQ1.height < workArea.height * 0.56, `tiling: cycle-up from left did not quarter (h=${fQ1.height})`);

		// Verify top/bottom middle split (top-50 + bottom-50) works cleanly in landscape too.
		tileMod.tileWindowToZone(app1, 'top-50', false);
		tileMod.tileWindowToZone(app2, 'bottom-50', false);
		await sleep(400);
		const vt1 = app1.get_frame_rect();
		const vt2 = app2.get_frame_rect();

		check(vt2.y >= vt1.y + vt1.height, `tiling: top-50/bottom-50 overlap (${vt1.y + vt1.height} vs ${vt2.y})`);

		// Test Liquid Glass Tiling Popup after snapping app1 to left-65.
		tileMod.restoreWindow(app2);
		await sleep(250);
		tileMod.tileWindowToZone(app1, 'left-65', true);
		await sleep(450);
		check(tileMod._popup.open, 'tiling: assistive Tiling Popup did not open');
		await shoot('tiling-popup');

		// Pick app2 from the Tiling Popup to fill the right 35% zone.
		tileMod._popup._choose(0);
		await sleep(500);
		check(!tileMod._popup.open, 'tiling: Tiling Popup stayed open after pick');
		const a1 = app1.get_frame_rect();
		const a2 = app2.get_frame_rect();

		check(a2.x >= a1.x + a1.width, `tiling: app2 overlaps app1 (a1 right=${a1.x + a1.width}, a2 x=${a2.x})`);
		check(tileMod.getState().groupCount >= 2, 'tiling: tile group not formed after popup pick');
		await shoot('tiling-split-65-35');
	}

	// Test Top-Edge Liquid Glass Snap Layouts Bar + fast GPU Snap Preview.
	const previewRect = isPortrait
		? {
			x: workArea.x + 8,
			y: Math.round(workArea.y + workArea.height / 2 + 4),
			width: workArea.width - 16,
			height: Math.round(workArea.height / 2 - 12),
		}
		: {
			x: Math.round(workArea.x + workArea.width * 2 / 3),
			y: workArea.y + 8,
			width: Math.round(workArea.width / 3 - 12),
			height: workArea.height - 16,
		};

	tileMod._preview.show(previewRect, app1);
	tileMod._picker.show(Main.layoutManager.primaryIndex);
	await sleep(350);

	if (isPortrait) {
		check(tileMod._picker._builtPortrait === true, 'tiling portrait: picker did not switch to portrait presets');
		const b50 = tileMod._picker._zoneActors.find(z => z.zone.id === 'bottom-50');

		check(b50, 'tiling portrait: picker missing bottom-50 zone');
		b50.actor.add_style_class_name('active');
	} else {
		check(tileMod._picker._zoneActors.some(z => z.zone.id === 'top-50'), 'tiling: landscape picker missing top-50');
		const thirdCell = tileMod._picker._zoneActors.find(z => z.zone.id === 'third-3');

		thirdCell?.actor.add_style_class_name('active');
	}

	await sleep(150);
	check(tileMod._preview.visible && tileMod._picker.visible, 'tiling: preview or layout picker not visible');
	await shoot('tiling-picker-preview');
	tileMod._preview.hide(true);
	tileMod._picker.hide(true);
	await sleep(200);

	// Fast-drag SnapPreview stress test: rapidly flick across 6 different snap zones 60 times (16ms/step)
	// and measure real GPU % and CPU ticks to prove silky-smooth performance.
	const fastZones = [
		{ x: workArea.x + 8, y: workArea.y + 8, width: Math.round(workArea.width / 2 - 12), height: workArea.height - 16 },
		{ x: Math.round(workArea.x + workArea.width / 2 + 4), y: workArea.y + 8, width: Math.round(workArea.width / 2 - 12), height: workArea.height - 16 },
		{ x: workArea.x + 8, y: workArea.y + 8, width: workArea.width - 16, height: Math.round(workArea.height / 2 - 12) },
		{ x: workArea.x + 8, y: Math.round(workArea.y + workArea.height / 2 + 4), width: workArea.width - 16, height: Math.round(workArea.height / 2 - 12) },
		{ x: workArea.x + 8, y: workArea.y + 8, width: Math.round(workArea.width / 2 - 12), height: Math.round(workArea.height / 2 - 12) },
		{ x: workArea.x + 8, y: workArea.y + 8, width: workArea.width - 16, height: workArea.height - 16 },
	];
	const cpuFastBefore = readCpuTicks();
	const gpuFastDrag = await measure(async () => {
		for (let i = 0; i < 60; i++) {
			tileMod._preview.show(fastZones[i % fastZones.length], app1);
			await sleep(25);
		}
		tileMod._preview.hide(true);
	});
	const cpuFastTicks = readCpuTicks() - cpuFastBefore;

	console.log(`PERF FAST-PREVIEW (${isPortrait ? 'portrait' : 'landscape'}): gpu=${gpuFastDrag}% cpuTicks=${cpuFastTicks}`);

	// Test Center & Restore.
	tileMod.centerWindow(app1);
	await sleep(300);
	const fc = app1.get_frame_rect();

	check(Math.abs(fc.width - Math.round(workArea.width * 0.7)) <= 24, `tiling: center w=${fc.width}`);

	// Cleanly close test apps (adw-app opens a modal dialog at 4s, so kill if delete doesn't close it).
	app1.delete(global.get_current_time());
	app2.delete(global.get_current_time());
	await sleep(600);

	for (const w of [app1, app2]) {
		if (global.display.list_all_windows().includes(w)) {
			w.kill();
		}
	}

	await sleep(600);
	check(tileMod.getState().tiledCount === 0, `tiling: stale tiled state left (${tileMod.getState().tiledCount})`);

	// 5. Performance, CPU, GPU & Memory Leak Audit.
	System.gc();
	await sleep(500);
	const rssBefore = readRssKb();
	const cpuBefore = readCpuTicks();
	const gpuIdle = await measure(() => sleep(2000));
	const cpuAfterIdle = readCpuTicks();
	const idleCpuTicks = cpuAfterIdle - cpuBefore;

	// Stress cycle: 10x Pin/Unpin + 20x Preview/Picker open/close cycles.
	for (let i = 0; i < 10; i++) {
		await shotMod.pinFile(samplePath);
		shotMod.closeAllPins();
	}

	for (let i = 0; i < 20; i++) {
		tileMod._preview.show(fastZones[i % fastZones.length]);
		tileMod._picker.show(Main.layoutManager.primaryIndex);
		await sleep(20);
		tileMod._preview.hide(true);
		tileMod._picker.hide(true);
	}

	System.gc();
	await sleep(700);
	const rssAfter = readRssKb();
	const rssDeltaKb = rssAfter - rssBefore;

	console.log(`PERF SHOT+TILE: idleGPU=${gpuIdle}% fastPreviewGPU=${gpuFastDrag}% idleCpuTicks=${idleCpuTicks} rssBefore=${rssBefore}kB rssAfter=${rssAfter}kB delta=${rssDeltaKb}kB`);
	check(idleCpuTicks <= 15, `perf: idle CPU too high (${idleCpuTicks} ticks in 2s)`);
	check(rssDeltaKb < 24576, `leak: RSS grew by ${rssDeltaKb} kB after stress + GC`);

	// Verify zero leaked UI actors when idle.
	const uiChildren = Main.layoutManager.uiGroup.get_children();

	check(!uiChildren.some(c => c.has_style_class_name?.('glass-shot-pin')), 'leak: orphan glass-shot-pin actor');

	// Verify disabling restores original Mutter settings and tears down everything.
	settings.set_boolean('show-tiling', false);
	settings.set_boolean('show-screenshot', false);
	await sleep(500);
	check(mutterSettings.get_boolean('edge-tiling'), 'tiling: org.gnome.mutter.edge-tiling was not restored on disable');
	check(settings.get_string('tiling-overridden-settings') === '', 'tiling: overridden-settings backup not cleared');
	check(!Main.layoutManager.uiGroup.get_children().some(c =>
		c.has_style_class_name?.('glass-tile-preview')
		|| c.has_style_class_name?.('glass-tile-picker')
		|| c.has_style_class_name?.('glass-tile-popup-backdrop')),
	'leak: tiling overlay actors left in uiGroup after disable');
	check(!global.window_group.get_children().some(c => c.has_style_class_name?.('glass-tile-preview')),
		'leak: tiling preview actor left in window_group after disable');
}

async function checkPowerSaver() {
	const ext = () => Main.extensionManager.lookup(GLASS).stateObj;
	const settings = ext()._settings;
	const { quickSettings } = Main.panel.statusArea;
	const windows = () => global.get_window_actors().filter(({ meta_window: w }) => w?.window_type === Meta.WindowType.NORMAL);
	const decoder = new TextDecoder('utf-8');
	const readCpuTicks = () => {
		try {
			const [ok, bytes] = GLib.file_get_contents('/proc/self/stat');

			if (!ok) {
				return 0;
			}

			const text = decoder.decode(bytes);
			const afterComm = text.slice(text.lastIndexOf(')') + 2).split(' ');

			return (parseInt(afterComm[11], 10) || 0) + (parseInt(afterComm[12], 10) || 0);
		} catch {
			return 0;
		}
	};

	addControls(quickSettings);

	// Launch one glass-capable GTK4/Adwaita app window to test window glass + drag + minimize.
	const root = GLib.getenv('GLASS_TEST_ROOT');
	const beforeCount = windows().length;

	GLib.spawn_command_line_async(`env WAYLAND_DISPLAY=glass-test GDK_BACKEND=wayland python3 ${root}/tests/gtk4-app.py`);

	for (let i = 0; i < 120 && windows().length === beforeCount; i++) {
		await sleep(100);
	}

	const appActor = windows().at(-1);

	check(appActor, 'power: gtk4 test app did not open');
	appActor.meta_window.move_resize_frame(true, 180, 140, 760, 520);
	await sleep(1000);

	const runMode = async (label, savePower, saverMode) => {
		settings.set_string('save-power', savePower);
		settings.set_string('power-saver-mode', saverMode);
		await sleep(1200);

		const state = ext();
		const dock = state._docks[0];
		const dockPane = dock?._pane;
		const pills = state._pills;
		const winPane = state._windows?._panes?.get(appActor);

		check(dockPane, `${label}: missing dock pane`);
		check(pills, `${label}: missing panel pills`);

		if (label === 'full') {
			check(!state._frugalBackdrop, 'full: unexpected frugal backdrop');
			check(!pills._frugalSheet && !pills._ultraSheet, 'full: pills should be full live blur');
			check(!dockPane._frugalSheet && !dockPane._ultraSheet, 'full: dock should be full live blur');
		} else if (label === 'crisp') {
			check(state._frugalBackdrop, 'crisp: missing shared frugal backdrop');
			check(pills._frugalSheet && !pills._ultraSheet, 'crisp: pills not in frugal mode');
			check(pills._frost.get_effects().length === 0, 'crisp: pills still have live BlurEffect');
			check(dockPane._frugalSheet && !dockPane._ultraSheet, 'crisp: dock not in frugal mode');
			check(dockPane._frost.get_effects().length === 0, 'crisp: dock still has live BlurEffect');
			if (winPane) {
				check(winPane._frugal && !winPane._ultra && winPane._clones.size === 0, 'crisp: window pane not frugal');
			}
		} else if (label === 'ultra') {
			check(!state._frugalBackdrop, 'ultra: should not allocate frugal backdrop');
			check(pills._ultraSheet && !pills._lens.visible, 'ultra: pills lens still active');
			check(Main.panel.has_style_class_name('glass-panel-ultra'), 'ultra: panel missing glass-panel-ultra class');
			check(dockPane._ultraSheet && !dockPane._lens.visible, 'ultra: dock lens still active');
			if (winPane) {
				check(winPane._ultra && !winPane._lens.visible, 'ultra: window lens still active');
			}
		}

		// Measure Quick Settings open + screenshot.
		const qsStart = GLib.get_monotonic_time();

		quickSettings.menu.open(true);
		await sleep(600);
		const qsElapsed = Math.round((GLib.get_monotonic_time() - qsStart) / 1000);

		await shoot(`power-${label}`);
		quickSettings.menu.close(true);
		await sleep(500);

		// Measure minimize & unminimize cycle.
		const minStart = GLib.get_monotonic_time();

		appActor.meta_window.minimize();
		for (let i = 0; i < 60 && appActor.visible; i++) {
			await sleep(20);
		}

		const minMs = Math.round((GLib.get_monotonic_time() - minStart) / 1000);

		check(!appActor.visible && appActor.get_effects().length === 0, `${label}: minimize did not finish cleanly`);
		await sleep(150);

		const restStart = GLib.get_monotonic_time();

		appActor.meta_window.unminimize();
		for (let i = 0; i < 60 && (!appActor.visible || appActor.scale_x !== 1 || appActor.get_effects().length > 0); i++) {
			await sleep(20);
		}

		const restMs = Math.round((GLib.get_monotonic_time() - restStart) / 1000);

		check(appActor.visible && appActor.scale_x === 1 && appActor.opacity === 255, `${label}: restore did not finish cleanly`);

		// Measure GPU % and CPU ticks during idle + window drag.
		const cpuIdleBefore = readCpuTicks();
		const gpuIdle = await measure(() => sleep(2000));
		const cpuIdleTicks = readCpuTicks() - cpuIdleBefore;

		const cpuDragBefore = readCpuTicks();
		const gpuDrag = await measure(async () => {
			for (let i = 0; i < 120; i++) {
				appActor.meta_window.move_frame(true, 180 + (i % 60) * 3, 140 + (i % 30) * 2);
				await sleep(16);
			}
		});
		const cpuDragTicks = readCpuTicks() - cpuDragBefore;

		console.log(`POWER ${label.toUpperCase()}: min=${minMs}ms restore=${restMs}ms qs=${qsElapsed}ms idleGPU=${gpuIdle}% dragGPU=${gpuDrag}% idleCPU=${cpuIdleTicks} dragCPU=${cpuDragTicks}`);
	};

	await runMode('full', 'never', 'crisp');
	await runMode('crisp', 'always', 'crisp');
	await runMode('ultra', 'always', 'ultra');

	// Verify automatic GNOME Power Saver profile switching (with save-power='never', auto-power-saver=true).
	settings.set_string('save-power', 'never');
	settings.set_string('power-saver-mode', 'crisp');
	settings.set_boolean('auto-power-saver', true);
	await sleep(800);
	check(!ext()._frugalBackdrop, 'auto-power-saver: should start full');

	ext()._powerSaverProfile = true;
	ext()._applyPowerMode(true);
	await sleep(800);
	check(Boolean(ext()._frugalBackdrop), 'auto-power-saver: did not engage frugal mode on power-saver');

	ext()._powerSaverProfile = false;
	ext()._applyPowerMode(true);
	await sleep(800);
	check(!ext()._frugalBackdrop, 'auto-power-saver: did not restore full mode after power-saver');

	appActor.meta_window.delete(global.get_current_time());
	await sleep(500);
	if (windows().includes(appActor)) {
		appActor.meta_window.kill();
		await sleep(300);
	}
}

async function checkMac() {
	const ext = () => Main.extensionManager.lookup(GLASS).stateObj;
	const glass = () => ext()._windows;
	const settings = ext()._settings;
	const iface = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
	const variant = GLib.getenv('VARIANT') || 'Dark';
	const scheme = `prefer-${variant.toLowerCase()}`;
	const root = GLib.getenv('GLASS_TEST_ROOT');
	const configGtk = `${GLib.get_user_config_dir()}/gtk-4.0/gtk.css`;
	const appsDir = `${GLib.get_user_data_dir()}/samvivan-glass`;
	const cssMatches = name => {
		const a = Gio.File.new_for_path(configGtk).load_bytes(null)[0];
		const b = Gio.File.new_for_path(`${appsDir}/${name}.css`).load_bytes(null)[0];

		return a.equal(b);
	};

	const windows = () => global.get_window_actors().filter(({ meta_window: window }) =>
		[Meta.WindowType.NORMAL, Meta.WindowType.DIALOG].includes(window.window_type));
	const rest = async actor => {
		const window = actor.meta_window;
		let last = '';
		let still = 0;

		for (let i = 0; i < 60; i++) {
			const rect = window.get_frame_rect();
			const now = `${rect.x},${rect.y},${rect.width}x${rect.height},${actor.scale_x},${actor.scale_y}`;

			still = now === last ? still + 1 : 0;
			last = now;

			if (still === 6) {
				return;
			}

			await sleep(50);
		}
	};
	const start = async command => {
		const before = windows();

		GLib.spawn_command_line_async(
			`env WAYLAND_DISPLAY=glass-test GDK_BACKEND=wayland ADW_DEBUG_COLOR_SCHEME=${scheme} ${command}`);

		for (let i = 0; i < 300; i++) {
			await sleep(100);
			const actor = windows().find(candidate => !before.includes(candidate));

			if (actor) {
				await rest(actor);
				await sleep(1200);
				return actor;
			}
		}

		throw new Error(`mac: ${command} did not open a window`);
	};
	const place = async (actor, x, y, width, height) => {
		const { meta_window: window } = actor;
		const there = () => window.get_frame_rect().x === x && window.get_frame_rect().y === y;

		window.move_resize_frame(true, x, y, width, height);
		await sleep(400);

		for (let i = 0; i < 100 && !there(); i++) {
			await sleep(100);
		}

		await rest(actor);
		return window.get_frame_rect();
	};
	const checkGlass = (actor, name) => {
		const pane = glass()._panes.get(actor);
		const frame = actor.meta_window.get_frame_rect();

		check(pane?.visible, `mac: ${name}: no glass pane`);

		const [x, y] = pane.get_transformed_position();

		check(Math.abs(x - frame.x) < 1 && Math.abs(y - frame.y) < 1,
			`mac: ${name}: glass at ${x},${y}, window at ${frame.x},${frame.y}`);
		check(pane.width === frame.width && pane.height === frame.height,
			`mac: ${name}: glass has another size`);
		return pane;
	};

	// 1. Default clear state -> live switch to mac.
	check(settings.get_string('glass-style') === 'clear', 'mac: expected default clear style');
	check(iface.get_string('gtk-theme') === `Meniscus-${variant}-Clear`,
		`mac: expected Clear theme, got ${iface.get_string('gtk-theme')}`);
	check(cssMatches('glass'), 'mac: expected glass.css in default clear state');
	check(!Main.uiGroup.has_style_class_name('glass-style-mac'), 'mac: unexpected glass-style-mac class');

	settings.set_string('glass-style', 'mac');
	await sleep(800);
	check(iface.get_string('gtk-theme') === `Meniscus-${variant}-Mac`,
		`mac: expected Mac theme, got ${iface.get_string('gtk-theme')}`);
	check(cssMatches('mac'), 'mac: expected mac.css after switching to mac');
	check(Main.uiGroup.has_style_class_name('glass-style-mac'), 'mac: missing glass-style-mac class');

	settings.set_boolean('show-spotlight', true);
	await sleep(600);
	Main.overview.hide();

	// 2. Files + Spotlight shot (matching reference screenshot composition).
	const files = await start('nautilus --new-window /usr/share');
	await place(files, 52, 230, 820, 560);
	checkGlass(files, 'files');

	const spotlight = ext()._modules.get('show-spotlight');
	check(spotlight, 'mac: spotlight module did not start');
	spotlight.open('');
	await sleep(700);
	await shoot('mac-finder-spotlight');
	spotlight.close(true);
	await sleep(300);

	// 3. Quick Settings over Files.
	const { quickSettings } = Main.panel.statusArea;
	quickSettings.menu.open();
	await sleep(900);
	await shoot('mac-quick-settings');
	quickSettings.menu.close();
	await sleep(500);

	// 4. All windows shot: Files + Settings + GTK 3 + Adwaita (captured before Adwaita's 4s dialog dims it).
	const settingsApp = await start('gnome-control-center background');
	await place(settingsApp, 190, 120, 860, 620);
	checkGlass(settingsApp, 'settings');

	const gtk3App = await start(`python3 ${root}/tests/gtk3-app.py`);
	await place(gtk3App, 1100, 120, 420, 460);
	checkGlass(gtk3App, 'gtk3');

	const adwApp = await start(`python3 ${root}/tests/adw-app.py`);
	await place(adwApp, 500, 180, 560, 620);
	checkGlass(adwApp, 'adwaita');

	await sleep(250);
	await shoot('mac-windows');

	// Clean up apps before testing switch back.
	for (const actor of windows()) {
		actor.meta_window.delete(global.get_current_time());
	}

	await sleep(1000);

	for (const actor of windows()) {
		actor.meta_window.kill();
	}

	await sleep(500);

	// 5. Switch back to clear.
	settings.set_string('glass-style', 'clear');
	await sleep(800);
	check(iface.get_string('gtk-theme') === `Meniscus-${variant}-Clear`,
		`mac: expected Clear theme after restore, got ${iface.get_string('gtk-theme')}`);
	check(cssMatches('glass'), 'mac: expected glass.css after restore');
	check(!Main.uiGroup.has_style_class_name('glass-style-mac'), 'mac: glass-style-mac lingered after restore');
}

export default class ShellTest extends Extension {
	enable() {
		// The Shell enables it again whenever an extension before it goes.
		if (globalThis.glassTestRuns) {
			return;
		}

		globalThis.glassTestRuns = true;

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
