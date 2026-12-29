// On-demand frameless GTK4 Floating Screenshot Thumbnail HUD for Meniscus.
// Spawned only when a screenshot is taken and exits immediately on dismiss/timeout/action (0 idle RAM/CPU/GPU).
// Provides native Wayland Drag-and-Drop (Gdk.FileList + image/png) directly into browsers and chat apps.
import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

const DBUS_NAME = 'org.gnome.Shell';
const DBUS_PATH = '/org/gnome/shell/extensions/GlassSurfaces/Screenshot';
const DBUS_IFACE = 'org.gnome.shell.extensions.GlassSurfaces.Screenshot';
const APP_ID = 'io.samvivan.meniscus.ShotHud';
const MAX_INLINE_PNG_BYTES = 20 * 1024 * 1024;
const TICK_MS = 50;

const CSS = `
window.background.meniscus-shot-hud,
window.meniscus-shot-hud {
	background-color: rgba(24, 26, 34, 0.22);
	background-image: none;
	border-radius: 22px;
	border: 1px solid rgba(255, 255, 255, 0.24);
	color: rgba(248, 250, 255, 0.96);
	box-shadow: none;
}

window.background.meniscus-shot-hud.light,
window.meniscus-shot-hud.light {
	background-color: rgba(245, 247, 252, 0.28);
	background-image: none;
	border: 1px solid rgba(255, 255, 255, 0.72);
	color: rgba(20, 24, 34, 0.94);
	box-shadow: none;
}

.shot-root {
	padding: 10px 10px 8px 10px;
}

.shot-thumb-frame {
	border-radius: 14px;
	background-color: rgba(0, 0, 0, 0.28);
	border: 1px solid rgba(255, 255, 255, 0.14);
}

window.meniscus-shot-hud.light .shot-thumb-frame {
	background-color: rgba(20, 24, 34, 0.08);
	border: 1px solid rgba(20, 24, 34, 0.12);
}

.shot-drag-hint {
	background-color: rgba(16, 18, 26, 0.74);
	color: rgba(255, 255, 255, 0.95);
	border-radius: 999px;
	padding: 3px 9px;
	font-size: 11px;
	font-weight: 600;
	margin: 6px;
}

button.shot-close-btn {
	min-width: 24px;
	min-height: 24px;
	padding: 0;
	margin: 6px;
	border-radius: 999px;
	background-image: none;
	background-color: rgba(18, 20, 28, 0.78);
	color: #ffffff;
	border: 1px solid rgba(255, 255, 255, 0.24);
	box-shadow: 0 2px 6px rgba(0, 0, 0, 0.32);
}

button.shot-close-btn:hover {
	background-color: rgba(235, 72, 66, 0.92);
	color: #ffffff;
}

.shot-actions {
	margin-top: 8px;
}

button.shot-btn {
	border-radius: 12px;
	padding: 5px 10px;
	min-height: 28px;
	font-size: 12px;
	font-weight: 600;
	background-image: none;
	background-color: rgba(255, 255, 255, 0.14);
	color: rgba(248, 250, 255, 0.96);
	border: 1px solid rgba(255, 255, 255, 0.16);
	box-shadow: none;
}

button.shot-btn:hover {
	background-color: rgba(255, 255, 255, 0.24);
}

window.meniscus-shot-hud.light button.shot-btn {
	background-color: rgba(255, 255, 255, 0.56);
	color: rgba(20, 24, 34, 0.94);
	border: 1px solid rgba(20, 24, 34, 0.12);
}

window.meniscus-shot-hud.light button.shot-btn:hover {
	background-color: rgba(255, 255, 255, 0.78);
}

button.shot-btn.copied {
	background-color: rgba(52, 211, 153, 0.30);
	border-color: rgba(52, 211, 153, 0.60);
}

button.shot-btn.danger:hover {
	background-color: rgba(235, 72, 66, 0.88);
	color: #ffffff;
	border-color: rgba(255, 120, 110, 0.55);
}

progressbar.shot-timer {
	margin-top: 7px;
	min-height: 3px;
}

progressbar.shot-timer trough {
	min-height: 3px;
	border-radius: 999px;
	background-color: rgba(255, 255, 255, 0.14);
}

window.meniscus-shot-hud.light progressbar.shot-timer trough {
	background-color: rgba(20, 24, 34, 0.14);
}

progressbar.shot-timer progress {
	min-height: 3px;
	border-radius: 999px;
	background-color: @accent_bg_color;
}
`;

function callShell(method, path) {
	return new Promise(resolve => {
		try {
			Gio.DBus.session.call(
				DBUS_NAME,
				DBUS_PATH,
				DBUS_IFACE,
				method,
				path !== null ? new GLib.Variant('(s)', [path]) : null,
				null,
				Gio.DBusCallFlags.NO_AUTO_START,
				2000,
				null,
				(conn, res) => {
					try {
						conn.call_finish(res);
						resolve(true);
					} catch {
						resolve(false);
					}
				}
			);
		} catch {
			resolve(false);
		}
	});
}

function loadScaledTexture(filePath, maxW, maxH) {
	try {
		const pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(filePath, maxW, maxH, true);

		return Gdk.Texture.new_for_pixbuf(pixbuf);
	} catch {
		return null;
	}
}

function buildDragProvider(filePath) {
	const file = Gio.File.new_for_path(filePath);
	const providers = [];

	try {
		const fileList = Gdk.FileList.new_from_list([file]);

		providers.push(Gdk.ContentProvider.new_for_value(fileList));
	} catch {
		// Fall back to text/uri-list bytes below.
	}

	try {
		const uriBytes = GLib.Bytes.new(`${file.get_uri()}\r\n`);

		providers.push(Gdk.ContentProvider.new_for_bytes('text/uri-list', uriBytes));
	} catch {}

	try {
		const info = file.query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null);

		if (info.get_size() > 0 && info.get_size() <= MAX_INLINE_PNG_BYTES) {
			const [ok, raw] = file.load_contents(null);

			if (ok && raw?.length > 0) {
				providers.push(Gdk.ContentProvider.new_for_bytes('image/png', GLib.Bytes.new(raw)));
			}
		}
	} catch {}

	if (providers.length === 0) {
		return null;
	}

	return providers.length === 1 ? providers[0] : Gdk.ContentProvider.new_union(providers);
}

function main(argv) {
	const filePath = argv[0] ?? '';
	const durationMs = Math.max(1500, Math.min(30000, parseInt(argv[1] ?? '5000', 10) || 5000));
	const isDark = (argv[2] ?? '1') !== '0';

	if (!filePath || !GLib.file_test(filePath, GLib.FileTest.IS_REGULAR)) {
		return 1;
	}

	const app = new Gtk.Application({
		application_id: APP_ID,
		flags: Gio.ApplicationFlags.NON_UNIQUE,
	});

	let timerId = 0;
	let exitDelayId = 0;
	let remainingMs = durationMs;
	let hovered = false;
	let dragging = false;
	let closed = false;

	const stopTimers = () => {
		if (timerId) {
			GLib.source_remove(timerId);
			timerId = 0;
		}

		if (exitDelayId) {
			GLib.source_remove(exitDelayId);
			exitDelayId = 0;
		}
	};

	const closeApp = () => {
		if (closed) {
			return;
		}

		closed = true;
		stopTimers();
		app.quit();
	};

	app.connect('activate', () => {
		const provider = new Gtk.CssProvider();

		provider.load_from_string(CSS);
		Gtk.StyleContext.add_provider_for_display(
			Gdk.Display.get_default(),
			provider,
			Gtk.STYLE_PROVIDER_PRIORITY_USER + 10
		);

		const win = new Gtk.ApplicationWindow({
			application: app,
			title: 'Meniscus Screenshot',
			decorated: false,
			resizable: false,
			default_width: 304,
			default_height: 216,
		});

		win.add_css_class('meniscus-shot-hud');

		if (!isDark) {
			win.add_css_class('light');
		}

		const root = new Gtk.Box({
			orientation: Gtk.Orientation.VERTICAL,
			spacing: 0,
			css_classes: ['shot-root'],
		});

		// Preview image with hover drag hint and corner close button.
		const overlay = new Gtk.Overlay();
		const thumbFrame = new Gtk.Box({
			css_classes: ['shot-thumb-frame'],
			width_request: 284,
			height_request: 148,
			overflow: Gtk.Overflow.HIDDEN,
			halign: Gtk.Align.FILL,
			valign: Gtk.Align.FILL,
		});

		const texture = loadScaledTexture(filePath, 568, 296);
		const dragIcon = loadScaledTexture(filePath, 192, 120);
		const picture = new Gtk.Picture({
			paintable: texture,
			content_fit: Gtk.ContentFit.CONTAIN,
			can_shrink: true,
			hexpand: true,
			vexpand: true,
			tooltip_text: 'Drag directly into chat or browser, or click to open',
		});

		thumbFrame.append(picture);
		overlay.set_child(thumbFrame);

		const dragHint = new Gtk.Label({
			label: 'Drag to share',
			css_classes: ['shot-drag-hint'],
			halign: Gtk.Align.START,
			valign: Gtk.Align.END,
			visible: false,
		});

		overlay.add_overlay(dragHint);

		const closeBtn = new Gtk.Button({
			icon_name: 'window-close-symbolic',
			css_classes: ['shot-close-btn'],
			halign: Gtk.Align.END,
			valign: Gtk.Align.START,
			tooltip_text: 'Dismiss',
		});

		closeBtn.connect('clicked', closeApp);
		overlay.add_overlay(closeBtn);

		// Native Wayland DragSource for dragging the screenshot into any browser/chat/file manager.
		const dragSource = new Gtk.DragSource({ actions: Gdk.DragAction.COPY });

		dragSource.connect('prepare', () => buildDragProvider(filePath));
		dragSource.connect('drag-begin', source => {
			dragging = true;
			dragHint.visible = false;

			if (dragIcon) {
				source.set_icon(dragIcon, Math.round(dragIcon.get_width() / 2), Math.round(dragIcon.get_height() / 2));
			}
		});
		dragSource.connect('drag-end', (_source, _drag, _deleteData) => {
			dragging = false;
			// Dismiss briefly after a completed drop; if user dragged back inside, give them a moment.
			exitDelayId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 450, () => {
				exitDelayId = 0;

				if (!hovered && !dragging) {
					closeApp();
				}
			});
		});
		picture.add_controller(dragSource);

		// Click (without drag) opens screenshot in default image viewer.
		const click = new Gtk.GestureClick({ button: 1 });

		click.connect('released', () => {
			if (!dragging) {
				const uri = Gio.File.new_for_path(filePath).get_uri();

				Gio.AppInfo.launch_default_for_uri_async(uri, null, null, null);
				closeApp();
			}
		});
		picture.add_controller(click);

		// Middle-click anywhere dismisses.
		const midClick = new Gtk.GestureClick({ button: 2 });

		midClick.connect('pressed', closeApp);
		win.add_controller(midClick);

		// Action row: Copy | Pin | Delete.
		const actions = new Gtk.Box({
			orientation: Gtk.Orientation.HORIZONTAL,
			spacing: 6,
			homogeneous: false,
			css_classes: ['shot-actions'],
		});

		const makeButton = (iconName, labelText, tooltip, extraClass = '') => {
			const box = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 5, halign: Gtk.Align.CENTER });

			box.append(new Gtk.Image({ icon_name: iconName, pixel_size: 14 }));

			let label = null;

			if (labelText) {
				label = new Gtk.Label({ label: labelText });
				box.append(label);
			}

			const btn = new Gtk.Button({
				child: box,
				hexpand: Boolean(labelText),
				tooltip_text: tooltip,
				css_classes: extraClass ? ['shot-btn', extraClass] : ['shot-btn'],
			});

			return { btn, label };
		};

		const copy = makeButton('edit-copy-symbolic', 'Copy', 'Copy image to clipboard');
		const pin = makeButton('view-pin-symbolic', 'Pin', 'Pin screenshot floating above all windows');
		const del = makeButton('user-trash-symbolic', '', 'Move screenshot to Trash', 'danger');

		copy.btn.connect('clicked', async () => {
			copy.btn.sensitive = false;
			const ok = await callShell('CopyFile', filePath);

			if (!closed) {
				copy.btn.sensitive = true;

				if (ok) {
					copy.btn.add_css_class('copied');
					copy.label.label = 'Copied!';
					dragHint.label = 'Copied to clipboard';
					dragHint.visible = true;
					exitDelayId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 800, () => {
						exitDelayId = 0;
						closeApp();
					});
				}
			}
		});

		pin.btn.connect('clicked', async () => {
			pin.btn.sensitive = false;
			const ok = await callShell('PinFile', filePath);

			if (!closed && ok) {
				pin.btn.add_css_class('copied');
				pin.label.label = 'Pinned!';
				exitDelayId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 260, () => {
					exitDelayId = 0;
					closeApp();
				});
			} else {
				closeApp();
			}
		});

		del.btn.connect('clicked', async () => {
			del.btn.sensitive = false;
			await callShell('DeleteFile', filePath);

			if (!closed) {
				dragHint.label = 'Moved to Trash';
				dragHint.visible = true;
				exitDelayId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 280, () => {
					exitDelayId = 0;
					closeApp();
				});
			}
		});

		actions.append(copy.btn);
		actions.append(pin.btn);
		actions.append(del.btn);

		const progress = new Gtk.ProgressBar({
			fraction: 1.0,
			css_classes: ['shot-timer'],
		});

		root.append(overlay);
		root.append(actions);
		root.append(progress);
		win.set_child(root);

		// Hover pauses countdown and shows drag affordance; leaving resumes cleanly.
		const motion = new Gtk.EventControllerMotion();

		motion.connect('enter', () => {
			hovered = true;
			dragHint.visible = !dragging;
		});
		motion.connect('leave', () => {
			hovered = false;
			dragHint.visible = false;
		});
		win.add_controller(motion);

		// Escape dismisses if focused.
		const keyCtrl = new Gtk.EventControllerKey();

		keyCtrl.connect('key-pressed', (_ctrl, keyval) => {
			if (keyval === Gdk.KEY_Escape) {
				closeApp();
				return true;
			}

			return false;
		});
		win.add_controller(keyCtrl);

		win.connect('close-request', () => {
			stopTimers();
			return false;
		});

		// Countdown tick (only active during the 5s window lifetime).
		timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TICK_MS, () => {
			if (closed) {
				timerId = 0;
				return GLib.SOURCE_REMOVE;
			}

			if (hovered || dragging) {
				return GLib.SOURCE_CONTINUE;
			}

			remainingMs = Math.max(0, remainingMs - TICK_MS);
			progress.fraction = remainingMs / durationMs;

			if (remainingMs <= 0) {
				timerId = 0;
				closeApp();
				return GLib.SOURCE_REMOVE;
			}

			return GLib.SOURCE_CONTINUE;
		});

		win.present();
	});

	app.connect('shutdown', stopTimers);
	return app.run([]);
}

main(ARGV);
