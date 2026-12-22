// Drives a throwaway headless Shell: opens each glass surface, checks its pane and takes a screenshot.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

const GLASS = 'glass-surfaces@samvivan';
const out = GLib.getenv('GLASS_TEST_OUT');

const sleep = ms => new Promise(resolve =>
	GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, resolve));

async function shoot(name) {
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

async function run() {
	const { quickSettings, dateMenu } = Main.panel.statusArea;

	Main.overview.hide();
	await sleep(1500);

	check(Main.extensionManager.lookup(GLASS)?.stateObj?._panes, `${GLASS} did not start`);

	quickSettings.menu.open();
	await sleep(700);
	checkPane(quickSettings.menu.box, 'quick settings');
	await shoot('quick-settings');
	quickSettings.menu.close();
	await sleep(400);

	dateMenu.menu.open();
	await sleep(700);
	checkPane(dateMenu.menu.box, 'calendar');
	await shoot('calendar');
	dateMenu.menu.close();
	await sleep(400);

	const backgroundMenu = Main.layoutManager._bgManagers[0].backgroundActor._backgroundMenu;

	Main.layoutManager.setDummyCursorGeometry(500, 400, 0, 0);
	backgroundMenu.open();
	await sleep(700);
	checkPane(backgroundMenu.box, 'menu');
	await shoot('menu');
	backgroundMenu.close();
	await sleep(400);

	const source = MessageTray.getSystemSource();
	const notification = new MessageTray.Notification({
		source, title: 'Glass test', body: 'A notification banner over the windows', urgency: MessageTray.Urgency.CRITICAL,
	});

	source.addNotification(notification);
	await sleep(1200);
	checkPane(Main.messageTray._banner, 'notification');
	await shoot('notification');
	notification.destroy();
	await sleep(600);

	Main.osdWindowManager.showAll(Gio.ThemedIcon.new('audio-volume-high-symbolic'), 'Speakers', 0.6, 1);
	await sleep(500);
	checkPane(Main.osdWindowManager._osdWindows[0]._hbox, 'osd');
	await shoot('osd');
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

	// High Contrast drops the glass, turning it off brings the glass back.
	const a11y = new Gio.Settings({ schema_id: 'org.gnome.desktop.a11y.interface' });
	const panes = Main.extensionManager.lookup(GLASS).stateObj._panes;

	a11y.set_boolean('high-contrast', true);
	await sleep(500);
	check(St.Settings.get().high_contrast, 'high contrast did not turn on');
	check(panes.size === 0, 'high contrast: panes left');
	quickSettings.menu.open();
	await sleep(700);
	check(!quickSettings.menu.box.has_style_class_name('glass-surface'), 'high contrast: still glass');
	await shoot('high-contrast');
	quickSettings.menu.close();
	a11y.set_boolean('high-contrast', false);
	await sleep(500);
	check(panes.size > 0, 'glass did not come back after high contrast');

	// Disabling leaves nothing behind.
	Main.extensionManager.disableExtension(GLASS);
	await sleep(500);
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
