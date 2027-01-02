// Isolated headless visual test runner for Meniscus Lock Screen & GDM themes.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import { QuickMenuToggle, QuickSlider, SystemIndicator } from 'resource:///org/gnome/shell/ui/quickSettings.js';
import { UnlockDialog } from 'resource:///org/gnome/shell/ui/unlockDialog.js';

const GLASS = 'glass-surfaces@samvivan';
const out = GLib.getenv('GLASS_TEST_OUT');
const mode = GLib.getenv('GLASS_LOCK_GDM_MODE') || 'lock';
const variant = GLib.getenv('VARIANT') || 'Dark';
const gdmResourcePath = GLib.getenv('GLASS_GDM_RESOURCE');

const sleep = ms => new Promise(resolve =>
	GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, ms, resolve));

function check(condition, message) {
	if (!condition) {
		throw new Error(message);
	}
}

async function shoot(name) {
	console.log(`TEST shoot ${name}`);
	const stream = Gio.File.new_for_path(`${out}/${name}.png`)
		.replace(null, false, Gio.FileCreateFlags.NONE, null);

	await new Shell.Screenshot().screenshot(false, stream);
	stream.close(null);
}

let sampleControlsAdded = false;
function addSampleQuickSettingsControls() {
	if (sampleControlsAdded) {
		return;
	}
	sampleControlsAdded = true;
	const quickSettings = Main.panel.statusArea.quickSettings;
	const indicator = new SystemIndicator();
	const wifi = new QuickMenuToggle({
		title: 'Wi-Fi',
		subtitle: 'Meniscus 5G',
		iconName: 'network-wireless-symbolic',
		toggleMode: true,
		checked: true,
	});
	const bt = new QuickMenuToggle({
		title: 'Bluetooth',
		subtitle: 'AirPods Pro',
		iconName: 'bluetooth-active-symbolic',
		toggleMode: true,
		checked: true,
	});
	const dnd = new QuickMenuToggle({
		title: 'Do Not Disturb',
		iconName: 'notifications-disabled-symbolic',
		toggleMode: true,
		checked: false,
	});
	const nightLight = new QuickMenuToggle({
		title: 'Night Light',
		iconName: 'night-light-symbolic',
		toggleMode: true,
		checked: false,
	});
	const volume = new QuickSlider({
		iconName: 'audio-volume-high-symbolic',
		iconReactive: true,
		menuEnabled: true,
	});
	volume.slider.value = 0.68;
	const brightness = new QuickSlider({
		iconName: 'display-brightness-symbolic',
		iconReactive: false,
	});
	brightness.slider.value = 0.78;

	indicator.quickSettingsItems.push(wifi, bt, dnd, nightLight, volume, brightness);
	quickSettings.addExternalIndicator(indicator, 2);
}

function fakeMprisPlayer() {
	const busName = 'org.mpris.MediaPlayer2.MeniscusTest';
	const ifaceXml = `
	<node>
	  <interface name="org.mpris.MediaPlayer2">
	    <method name="Raise"/>
	    <method name="Quit"/>
	    <property name="CanQuit" type="b" access="read"/>
	    <property name="CanRaise" type="b" access="read"/>
	    <property name="Identity" type="s" access="read"/>
	    <property name="DesktopEntry" type="s" access="read"/>
	  </interface>
	  <interface name="org.mpris.MediaPlayer2.Player">
	    <method name="Next"/>
	    <method name="Previous"/>
	    <method name="Pause"/>
	    <method name="PlayPause"/>
	    <method name="Play"/>
	    <property name="PlaybackStatus" type="s" access="read"/>
	    <property name="Metadata" type="a{sv}" access="read"/>
	    <property name="Volume" type="d" access="readwrite"/>
	    <property name="Position" type="x" access="read"/>
	    <property name="CanGoNext" type="b" access="read"/>
	    <property name="CanGoPrevious" type="b" access="read"/>
	    <property name="CanPlay" type="b" access="read"/>
	    <property name="CanPause" type="b" access="read"/>
	    <property name="CanControl" type="b" access="read"/>
	  </interface>
	</node>`;
	const nodeInfo = Gio.DBusNodeInfo.new_for_xml(ifaceXml);
	const metadata = {
		'mpris:trackid': new GLib.Variant('o', '/org/mpris/MediaPlayer2/track/1'),
		'mpris:length': new GLib.Variant('x', 214000000),
		'xesam:title': new GLib.Variant('s', 'Above the Valley'),
		'xesam:artist': new GLib.Variant('as', ['Meniscus Ensemble']),
		'xesam:album': new GLib.Variant('s', 'Liquid Glass'),
	};
	const rootImpl = {
		Raise() {},
		Quit() {},
		get CanQuit() { return false; },
		get CanRaise() { return false; },
		get Identity() { return 'Music'; },
		get DesktopEntry() { return 'org.gnome.Music'; },
	};
	const playerImpl = {
		Next() {},
		Previous() {},
		Pause() {},
		PlayPause() {},
		Play() {},
		get PlaybackStatus() { return 'Playing'; },
		get Metadata() { return metadata; },
		get Volume() { return 0.7; },
		set Volume(_v) {},
		get Position() { return 62000000; },
		get CanGoNext() { return true; },
		get CanGoPrevious() { return true; },
		get CanPlay() { return true; },
		get CanPause() { return true; },
		get CanControl() { return true; },
	};
	const conn = Gio.DBus.session;
	const rootExp = Gio.DBusExportedObject.wrapJSObject(nodeInfo.lookup_interface('org.mpris.MediaPlayer2'), rootImpl);
	const playerExp = Gio.DBusExportedObject.wrapJSObject(nodeInfo.lookup_interface('org.mpris.MediaPlayer2.Player'), playerImpl);
	rootExp.export(conn, '/org/mpris/MediaPlayer2');
	playerExp.export(conn, '/org/mpris/MediaPlayer2');
	const ownerId = Gio.bus_own_name_on_connection(conn, busName, Gio.BusNameOwnerFlags.NONE, null, null);
	return () => {
		try { rootExp.unexport(); } catch {}
		try { playerExp.unexport(); } catch {}
		try { Gio.bus_unown_name(ownerId); } catch {}
	};
}

function assertOnlyLockWallpaperBackdrop(pane, dialog, label) {
	check(pane, `${label}: missing GlassPane`);
	const sources = pane._backdrop.get_children().map(({ source }) => source);
	check(sources.length === 1 && sources[0] === dialog._backgroundGroup,
		`${label}: privacy violation — backdrop sources count=${sources.length}, expected only dialog._backgroundGroup`);
}

async function runLockTest() {
	await sleep(1600);
	const glassExt = Main.extensionManager.lookup(GLASS);
	check(glassExt?.stateObj, 'lock test: glass-surfaces@samvivan not loaded');
	const glass = glassExt.stateObj;

	addSampleQuickSettingsControls();
	const stopPlayer = fakeMprisPlayer();

	// Add realistic notifications that show on the lock screen (lock-gdm.sh enables show-in-lock-screen).
	const mailSource = new MessageTray.Source({ title: 'Mail', iconName: 'mail-unread-symbolic' });
	Main.messageTray.add(mailSource);
	mailSource.addNotification(new MessageTray.Notification({
		source: mailSource,
		title: 'Design Review',
		body: 'Liquid glass lock screen mockups are ready to inspect.',
		urgency: MessageTray.Urgency.NORMAL,
	}));

	const sysSource = new MessageTray.Source({ title: 'System', iconName: 'dialog-warning-symbolic' });
	Main.messageTray.add(sysSource);
	sysSource.addNotification(new MessageTray.Notification({
		source: sysSource,
		title: 'Battery Low',
		body: '15% remaining — connect power adapter soon.',
		urgency: MessageTray.Urgency.CRITICAL,
	}));

	await sleep(500);

	// Mount real UnlockDialog inside screenShieldGroup.
	const shield = Main.layoutManager.screenShieldGroup;
	const holder = new St.Widget({ width: global.screen_width, height: global.screen_height });
	shield.add_child(holder);
	const dialog = new UnlockDialog(holder);
	dialog.set_size(global.screen_width, global.screen_height);
	shield.show();
	dialog.show();
	await sleep(500);

	Main.sessionMode.pushMode('unlock-dialog');
	await sleep(1500);

	// Assertions on lock screen state & privacy invariants.
	check(glass._locked, 'lock: extension did not enter locked state');
	check(glass._panes.size === 0, `lock: desktop _panes must be empty while locked, got ${glass._panes.size}`);
	check(glass._lockGlass, 'lock: LockScreenGlass was not initialized');
	check(glass._lockGlass._panes.size > 0, 'lock: no notification GlassPanes attached');

	for (const [target, pane] of glass._lockGlass._panes.entries()) {
		assertOnlyLockWallpaperBackdrop(pane, dialog, `lock-pane(${target.style_class})`);
	}

	// Ensure Switch User pill is not clipped to 32px.
	if (dialog._otherUserButton) {
		dialog._otherUserButton.show();
		dialog._otherUserButton.reactive = true;
		await sleep(150);
		const [, swWidth] = dialog._otherUserButton.get_preferred_width(-1);
		check(swWidth > 80, `lock: Switch User button clipped to ${swWidth}px`);
	}

	await sleep(400);
	await shoot(`lock-clock-${variant}`);

	// Test Quick Settings popover on lock screen with live GlassPane.
	const qsMenu = Main.panel.statusArea.quickSettings.menu;
	qsMenu.open();
	await sleep(600);
	const qsPane = glass._lockGlass._panes.get(qsMenu.box);
	assertOnlyLockWallpaperBackdrop(qsPane, dialog, 'lock-quicksettings');
	await shoot(`lock-quicksettings-${variant}`);
	qsMenu.close();
	await sleep(400);

	// Test Password Unlock Prompt view.
	dialog._showPrompt();
	await sleep(800);
	if (dialog._authPrompt) {
		dialog._authPrompt._entryArea?.show();
		dialog._authPrompt._entry?.show();
		dialog._authPrompt._entry?.set_text('meniscus123');
		dialog._authPrompt._entry?.grab_key_focus();
		dialog._authPrompt._defaultButtonWell?.show();
		dialog._authPrompt._nextButton?.show();
		dialog._authPrompt.cancelButton?.show();
		if (dialog._authPrompt.cancelButton) {
			dialog._authPrompt.cancelButton.opacity = 255;
			dialog._authPrompt.cancelButton.reactive = true;
		}
		if (dialog._authPrompt._capsLockWarningLabel) {
			dialog._authPrompt._capsLockWarningLabel.show();
		}
		if (dialog._authPrompt._message) {
			dialog._authPrompt._message.remove_style_class_name('login-dialog-message-warning');
			dialog._authPrompt._message.add_style_class_name('login-dialog-message-hint');
			dialog._authPrompt._message.opacity = 255;
			dialog._authPrompt._message.text = 'Enter your password to unlock';
		}
	}
	await sleep(400);
	await shoot(`lock-prompt-${variant}`);

	// Clean unlock teardown verification.
	Main.sessionMode.popMode('unlock-dialog');
	await sleep(800);
	check(!glass._lockGlass, 'unlock: LockScreenGlass was not destroyed after unlock');
	dialog.destroy();
	holder.destroy();
	shield.hide();
	stopPlayer();
}

function buildUserWidget(name, vertical) {
	const box = new St.BoxLayout({
		style_class: `user-widget ${vertical ? 'vertical' : 'horizontal'}`,
		orientation: vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
		x_align: Clutter.ActorAlign.CENTER,
		y_align: Clutter.ActorAlign.CENTER,
	});
	const avatar = new St.Bin({
		style_class: 'user-icon',
		x_align: Clutter.ActorAlign.CENTER,
		y_align: Clutter.ActorAlign.CENTER,
		child: new St.Icon({
			icon_name: 'avatar-default-symbolic',
			style_class: 'user-icon-image',
		}),
	});
	const label = new St.Label({
		style_class: 'user-widget-label',
		text: name,
		y_align: Clutter.ActorAlign.CENTER,
		x_align: Clutter.ActorAlign.CENTER,
	});
	box.add_child(avatar);
	box.add_child(label);
	return box;
}

function buildGdmBottomButtons() {
	const group = new St.BoxLayout({
		style_class: 'login-dialog-bottom-button-group',
		x_align: Clutter.ActorAlign.END,
		y_align: Clutter.ActorAlign.END,
		x_expand: true,
	});
	const authBtn = new St.Button({
		style_class: 'login-dialog-button login-dialog-auth-menu-button',
		icon_name: 'emblem-system-symbolic',
		can_focus: true,
	});
	const a11yBtn = new St.Button({
		style_class: 'login-dialog-button a11y-button',
		icon_name: 'org.gnome.Settings-accessibility-symbolic',
		can_focus: true,
	});
	group.add_child(authBtn);
	group.add_child(a11yBtn);
	return group;
}

async function runGdmTest() {
	await sleep(1000);
	check(gdmResourcePath, 'gdm test: GLASS_GDM_RESOURCE not set');

	// Register compiled Meniscus gdm-theme.gresource and activate gdm.css (no user extensions running).
	const resource = Gio.Resource.load(gdmResourcePath);
	resource._register();
	const themeContext = St.ThemeContext.get_for_stage(global.stage);
	const theme = new St.Theme({
		default_stylesheet: Gio.File.new_for_uri('resource:///org/gnome/shell/theme/gdm.css'),
	});
	themeContext.set_theme(theme);

	Main.overview.hide();
	Main.panel.add_style_class_name('login-screen');
	Main.panel.statusArea.activities?.hide();
	addSampleQuickSettingsControls();

	const stageW = global.screen_width;
	const stageH = global.screen_height;

	// Full-screen #lockDialogGroup background above overview/windows and beneath panel & popovers.
	const lockGroup = new St.Widget({
		name: 'lockDialogGroup',
		width: stageW,
		height: stageH,
		layout_manager: new Clutter.BinLayout(),
	});
	Main.uiGroup.insert_child_below(lockGroup, Main.layoutManager.panelBox);

	// --- View 1: GDM User Selection ---
	const usersRoot = new St.Widget({
		style_class: 'login-dialog',
		x_expand: true,
		y_expand: true,
		layout_manager: new Clutter.BinLayout(),
	});
	const selectionBox = new St.BoxLayout({
		style_class: 'login-dialog-user-selection-box',
		orientation: Clutter.Orientation.VERTICAL,
		x_align: Clutter.ActorAlign.CENTER,
		y_align: Clutter.ActorAlign.CENTER,
	});
	const userList = new St.BoxLayout({
		style_class: 'login-dialog-user-list',
		orientation: Clutter.Orientation.VERTICAL,
	});
	userList.add_style_pseudo_class('expanded');

	const user1 = new St.Button({
		style_class: 'login-dialog-user-list-item',
		x_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		child: buildUserWidget('Samvivan', false),
	});
	user1.add_style_pseudo_class('logged-in');
	user1.add_style_pseudo_class('focus');

	const user2 = new St.Button({
		style_class: 'login-dialog-user-list-item',
		x_expand: true,
		x_align: Clutter.ActorAlign.FILL,
		child: buildUserWidget('Guest', false),
	});

	userList.add_child(user1);
	userList.add_child(user2);
	selectionBox.add_child(userList);

	const notListedBtn = new St.Button({
		style_class: 'login-dialog-not-listed-button',
		x_align: Clutter.ActorAlign.CENTER,
		child: new St.Label({
			style_class: 'login-dialog-not-listed-label',
			text: 'Not listed?',
		}),
	});
	selectionBox.add_child(notListedBtn);
	usersRoot.add_child(selectionBox);
	usersRoot.add_child(buildGdmBottomButtons());
	lockGroup.add_child(usersRoot);

	await sleep(600);
	await shoot('gdm-users');

	// --- View 2: GDM Password Prompt ---
	usersRoot.destroy();
	const promptRoot = new St.Widget({
		style_class: 'login-dialog',
		x_expand: true,
		y_expand: true,
		layout_manager: new Clutter.BinLayout(),
	});
	const promptLayout = new St.BoxLayout({
		style_class: 'login-dialog-prompt-layout',
		orientation: Clutter.Orientation.VERTICAL,
		x_align: Clutter.ActorAlign.CENTER,
		y_align: Clutter.ActorAlign.CENTER,
	});
	promptLayout.add_child(buildUserWidget('Samvivan', true));

	const inputWell = new St.BoxLayout({
		style_class: 'login-dialog-input-well',
		orientation: Clutter.Orientation.VERTICAL,
		x_expand: true,
	});
	const mainRow = new St.BoxLayout({
		style_class: 'login-dialog-button-box',
		orientation: Clutter.Orientation.HORIZONTAL,
		x_expand: true,
	});
	const cancelBtn = new St.Button({
		style_class: 'login-dialog-button cancel-button',
		icon_name: 'go-previous-symbolic',
		y_align: Clutter.ActorAlign.CENTER,
	});
	const entryArea = new St.Widget({
		style_class: 'login-dialog-prompt-entry-area',
		layout_manager: new Clutter.BinLayout(),
		x_expand: true,
		y_expand: true,
	});
	const passwordEntry = new St.PasswordEntry({
		style_class: 'login-dialog-prompt-entry',
		can_focus: true,
		x_expand: true,
		y_align: Clutter.ActorAlign.CENTER,
		hint_text: 'Password',
	});
	passwordEntry.set_text('meniscus123');
	passwordEntry.add_style_pseudo_class('focus');
	const nextWell = new St.Widget({
		style_class: 'login-dialog-default-button-well',
		layout_manager: new Clutter.BinLayout(),
		x_expand: true,
		x_align: Clutter.ActorAlign.END,
		y_align: Clutter.ActorAlign.CENTER,
	});
	const nextBtn = new St.Button({
		style_class: 'login-dialog-button next-button',
		icon_name: 'go-next-symbolic',
	});
	nextWell.add_child(nextBtn);
	entryArea.add_child(passwordEntry);
	entryArea.add_child(nextWell);

	const rightSpacer = new Clutter.Actor({
		constraints: new Clutter.BindConstraint({
			source: cancelBtn,
			coordinate: Clutter.BindCoordinate.WIDTH,
		}),
	});
	mainRow.add_child(cancelBtn);
	mainRow.add_child(entryArea);
	mainRow.add_child(rightSpacer);

	const capsWarning = new St.Label({
		style_class: 'caps-lock-warning-label',
		text: 'Caps Lock is on',
		x_align: Clutter.ActorAlign.CENTER,
	});
	const hintMsg = new St.Label({
		style_class: 'login-dialog-message login-dialog-message-hint',
		text: 'Enter your password to sign in',
		x_align: Clutter.ActorAlign.CENTER,
	});

	inputWell.add_child(mainRow);
	inputWell.add_child(capsWarning);
	inputWell.add_child(hintMsg);
	promptLayout.add_child(inputWell);
	promptRoot.add_child(promptLayout);
	promptRoot.add_child(buildGdmBottomButtons());
	lockGroup.add_child(promptRoot);

	await sleep(600);
	passwordEntry.grab_key_focus();
	await sleep(200);
	await shoot('gdm-prompt');

	// --- View 3: GDM Quick Settings popover ---
	Main.panel.statusArea.quickSettings.menu.open();
	await sleep(600);
	await shoot('gdm-quicksettings');
	Main.panel.statusArea.quickSettings.menu.close();
	await sleep(600);

	// --- View 4: GDM Calendar / DateMenu popover ---
	Main.panel.statusArea.dateMenu.menu.open();
	await sleep(600);
	await shoot('gdm-calendar');
	Main.panel.statusArea.dateMenu.menu.close();
	await sleep(200);

	lockGroup.destroy();
}

export default class LockGdmTestExtension extends Extension {
	enable() {
		const file = Gio.File.new_for_path(`${out}/result.txt`);
		const write = text => file.replace_contents(text, null, false, Gio.FileCreateFlags.NONE, null);
		const run = mode === 'gdm' ? runGdmTest : runLockTest;

		run()
			.then(() => write('PASS\n'))
			.catch(error => {
				console.error(`TEST FAIL: ${error.message}\n${error.stack}`);
				write(`FAIL: ${error.message}\n`);
			})
			.finally(() => global.context.terminate());
	}

	disable() {}
}
