// Per-App Volume Mixer merged directly into GNOME's built-in Sound Output drill-down menu.
// Zero extra Quick Settings tiles, zero polling, zero idle allocations:
// stream sliders are created only while Sound Output menu is open and torn down on close/destroy.
import Clutter from 'gi://Clutter';
import Gvc from 'gi://Gvc';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { Slider } from 'resource:///org/gnome/shell/ui/slider.js';
import { getMixerControl } from 'resource:///org/gnome/shell/ui/status/volume.js';

import {
	normalizeStreamVolume,
	shouldIncludeStream,
	sortStreams,
	streamDisplayName,
} from './mixerData.js';

const UNMUTE_DEFAULT = 0.25;

export class AppMixer {
	constructor() {
		this._control = getMixerControl();
		this._trackedStreams = new Set();
		this._rebuildQueued = false;
		this._injections = new InjectionManager();
		this._output = Main.panel.statusArea.quickSettings?._volumeOutput?._output ?? null;

		if (!this._output) {
			return;
		}

		// Always allow opening Sound Output drill-down even when only 1 output device exists.
		const output = this._output;
		const proto = Object.getPrototypeOf(output);

		this._injections.overrideMethod(proto, '_sync', original => function () {
			original.call(this);

			if (this === output) {
				this.menuEnabled = Boolean(this._stream);
			}
		});
		output.menuEnabled = Boolean(output._stream);

		// Give GNOME's built-in device list a clear rounded card + section header.
		this._deviceSection = output._deviceSection ?? null;
		this._deviceSection?.actor?.add_style_class_name('glass-qs-section-card');

		this._outputHeader = new St.Label({
			text: 'OUTPUT DEVICES',
			style_class: 'glass-qs-section-label',
			x_expand: true,
			x_align: Clutter.ActorAlign.START,
		});
		this._outputHeader.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

		this._appsHeader = new St.Label({
			text: 'APPLICATIONS',
			style_class: 'glass-qs-section-label',
			x_expand: true,
			x_align: Clutter.ActorAlign.START,
		});
		this._appsHeader.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

		this._mixerSection = new PopupMenu.PopupMenuSection();
		this._mixerSection.actor.add_style_class_name('glass-qs-section-card');
		this._mixerSection.actor.add_style_class_name('glass-mixer-section');

		this._mountSections();

		output.menu.connectObject('open-state-changed', (_menu, open) => {
			if (open) {
				this._mountSections();
				this._rebuild();
			} else {
				this._clearStreams();
			}
		}, this);

		this._control.connectObject(
			'state-changed', () => this._scheduleRebuild(),
			'stream-added', () => this._scheduleRebuild(),
			'stream-removed', () => this._scheduleRebuild(),
			'stream-changed', () => this._scheduleRebuild(),
			this
		);

		if (output.menu.isOpen) {
			this._rebuild();
		}
	}

	_mountSections() {
		const deviceActor = this._deviceSection?.actor;
		const parent = deviceActor?.get_parent();

		if (!parent) {
			return;
		}

		// Re-parent cleanly whether quick.js already wrapped menu.box into .glass-qs-scroll-box or not.
		if (this._outputHeader.get_parent() !== parent) {
			this._outputHeader.get_parent()?.remove_child(this._outputHeader);
			parent.insert_child_below(this._outputHeader, deviceActor);
		}

		if (this._appsHeader.get_parent() !== parent) {
			this._appsHeader.get_parent()?.remove_child(this._appsHeader);
			parent.insert_child_above(this._appsHeader, deviceActor);
		}

		if (this._mixerSection.actor.get_parent() !== parent) {
			this._mixerSection.actor.get_parent()?.remove_child(this._mixerSection.actor);
			parent.insert_child_above(this._mixerSection.actor, this._appsHeader);
		}
	}

	_scheduleRebuild() {
		if (!this._output?.menu?.isOpen || this._rebuildQueued) {
			return;
		}

		this._rebuildQueued = true;
		queueMicrotask(() => {
			this._rebuildQueued = false;

			if (this._output?.menu?.isOpen) {
				this._rebuild();
			}
		});
	}

	_clearStreams() {
		for (const stream of this._trackedStreams) {
			stream.disconnectObject(this);
		}

		this._trackedStreams.clear();
		this._mixerSection?.removeAll();
	}

	_rebuild() {
		this._clearStreams();

		const hasDevices = Boolean(this._deviceSection?.actor?.get_children?.().length);

		this._outputHeader.visible = hasDevices;

		if (this._deviceSection?.actor) {
			this._deviceSection.actor.visible = hasDevices;
		}

		if (this._control.get_state() !== Gvc.MixerControlState.READY) {
			this._mixerSection.addMenuItem(new PopupMenu.PopupMenuItem('Audio service unavailable', {
				reactive: false,
				can_focus: false,
				style_class: 'glass-mixer-empty',
			}));
			return;
		}

		const maxNorm = this._control.get_vol_max_norm() || 65536;
		const rawInputs = this._control.get_sink_inputs?.() ?? [];
		const filtered = [];

		for (const stream of rawInputs) {
			const appId = stream.get_application_id?.() ?? '';
			const name = stream.get_name?.() ?? '';
			const description = stream.get_description?.() ?? '';
			const isEvent = Boolean(stream.is_event_stream);

			if (!shouldIncludeStream({ appId, name, description, isEvent })) {
				continue;
			}

			filtered.push({
				stream,
				label: streamDisplayName({ name, description, appId }),
				muted: Boolean(stream.is_muted),
				iconName: stream.get_icon_name?.() || 'audio-x-generic-symbolic',
			});
		}

		const entries = sortStreams(filtered);

		if (entries.length === 0) {
			this._mixerSection.addMenuItem(new PopupMenu.PopupMenuItem('No apps playing audio', {
				reactive: false,
				can_focus: false,
				style_class: 'glass-mixer-empty',
			}));
			return;
		}

		for (const entry of entries) {
			this._mixerSection.addMenuItem(this._createStreamItem(entry, maxNorm));
		}
	}

	_createStreamItem(entry, maxNorm) {
		const { stream, label, iconName } = entry;
		const item = new PopupMenu.PopupBaseMenuItem({
			reactive: false,
			can_focus: false,
			style_class: 'glass-mixer-item',
		});

		const col = new St.BoxLayout({
			style_class: 'glass-mixer-row',
			orientation: Clutter.Orientation.VERTICAL,
			x_expand: true,
		});

		const head = new St.BoxLayout({
			style_class: 'glass-mixer-head',
			y_align: Clutter.ActorAlign.CENTER,
			x_expand: true,
		});

		const muteBtn = new St.Button({
			style_class: 'icon-button flat glass-mini',
			icon_name: stream.is_muted ? 'audio-volume-muted-symbolic' : iconName,
			accessible_name: stream.is_muted ? `Unmute ${label}` : `Mute ${label}`,
			can_focus: true,
			y_align: Clutter.ActorAlign.CENTER,
		});

		const nameLabel = new St.Label({
			text: label,
			style_class: 'glass-mixer-name',
			x_expand: true,
			y_align: Clutter.ActorAlign.CENTER,
		});

		nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

		const pctLabel = new St.Label({
			style_class: 'glass-mixer-pct',
			y_align: Clutter.ActorAlign.CENTER,
		});

		head.add_child(muteBtn);
		head.add_child(nameLabel);
		head.add_child(pctLabel);

		const slider = new Slider(0);

		slider.add_style_class_name('glass-mixer-slider');
		slider.x_expand = true;
		slider.accessible_name = `${label} volume`;

		let syncing = false;
		const syncUi = () => {
			syncing = true;
			const muted = Boolean(stream.is_muted);
			const ratio = muted ? 0 : normalizeStreamVolume(stream.volume, maxNorm);

			slider.value = ratio;
			pctLabel.text = muted ? 'Mute' : `${Math.round(ratio * 100)}%`;
			muteBtn.icon_name = muted ? 'audio-volume-muted-symbolic' : iconName;
			muteBtn.accessible_name = muted ? `Unmute ${label}` : `Mute ${label}`;
			syncing = false;
		};

		syncUi();

		muteBtn.connect('clicked', () => {
			if (stream.is_muted && stream.volume === 0) {
				stream.set_volume(Math.round(UNMUTE_DEFAULT * maxNorm));
				stream.push_volume();
			}

			stream.change_is_muted(!stream.is_muted);
		});

		slider.connect('notify::value', () => {
			if (syncing) {
				return;
			}

			const value = Math.clamp(slider.value, 0, 1);
			const target = Math.round(value * maxNorm);

			stream.set_volume(target);
			stream.push_volume();

			if (target < 1 && !stream.is_muted) {
				stream.change_is_muted(true);
			} else if (target >= 1 && stream.is_muted) {
				stream.change_is_muted(false);
			}

			pctLabel.text = target < 1 ? 'Mute' : `${Math.round(value * 100)}%`;
		});

		this._trackedStreams.add(stream);
		stream.connectObject(
			'notify::volume', syncUi,
			'notify::is-muted', syncUi,
			this
		);

		col.add_child(head);
		col.add_child(slider);
		item.add_child(col);
		return item;
	}

	destroy() {
		this._clearStreams();
		this._control?.disconnectObject(this);
		this._control = null;

		this._output?.menu?.disconnectObject(this);
		this._outputHeader?.destroy();
		this._outputHeader = null;
		this._appsHeader?.destroy();
		this._appsHeader = null;
		this._mixerSection?.destroy();
		this._mixerSection = null;
		this._deviceSection?.actor?.remove_style_class_name('glass-qs-section-card');
		this._deviceSection = null;

		this._injections?.clear();
		this._injections = null;
		this._output?._sync?.();
		this._output = null;
	}
}
