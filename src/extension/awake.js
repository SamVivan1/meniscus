// Keep Awake: a button in Quick Settings that stops the screen from turning off by itself.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import { InhibitFlags } from 'resource:///org/gnome/shell/misc/gnomeSession.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { QuickToggle, SystemIndicator } from 'resource:///org/gnome/shell/ui/quickSettings.js';

const SESSION = 'org.gnome.SessionManager';

// Outlives the button, which is made anew after the lock screen and whenever a setting changes.
let wanted = false;

function ask(method, parameters, done) {
	Gio.DBus.session.call(SESSION, '/org/gnome/SessionManager', SESSION, method, parameters, null,
		Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
			try {
				done(bus.call_finish(result).deepUnpack());
			} catch (error) {
				console.warn(`glass-surfaces: Keep Awake: ${method} failed: ${error.message}`);
				done(null);
			}
		});
}

const Indicator = GObject.registerClass(
	class GlassSurfacesAwakeIndicator extends SystemIndicator {
		_init(gicon) {
			super._init();

			const icon = this._addIndicator();

			icon.gicon = gicon;
			this.toggle = new QuickToggle({ title: 'Keep Awake', gicon, toggleMode: true });
			this.toggle.bind_property('checked', icon, 'visible', GObject.BindingFlags.SYNC_CREATE);
			this.quickSettingsItems.push(this.toggle);
		}
	}
);

export class KeepAwake {
	constructor(_settings, path) {
		this._indicator = new Indicator(Gio.FileIcon.new(Gio.File.new_for_path(`${path}/icons/cup-symbolic.svg`)));
		this._toggle = this._indicator.toggle;
		this._toggle.checked = wanted;
		this._toggle.connect('notify::checked', () => {
			wanted = this._toggle.checked;
			this._sync();
		});
		Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);
		this._sync();
	}

	destroy() {
		this._gone = true;
		this._sync();
		this._toggle.destroy();
		this._indicator.destroy();
	}

	// One question at a time: its answer looks again at what is wanted by then.
	_sync() {
		const active = wanted && !this._gone;

		if (this._asking || active === Boolean(this._cookie)) {
			return;
		}

		if (!active) {
			ask('Uninhibit', new GLib.Variant('(u)', [this._cookie]), () => {});
			this._cookie = 0;
			return;
		}

		this._asking = true;
		ask('Inhibit', new GLib.Variant('(susu)', ['glass-surfaces', 0, 'Keep Awake is on', InhibitFlags.IDLE]), reply => {
			this._asking = false;

			if (reply) {
				[this._cookie] = reply;
				this._sync();
			} else if (!this._gone) {
				this._toggle.checked = false;
			}
		});
	}
}
